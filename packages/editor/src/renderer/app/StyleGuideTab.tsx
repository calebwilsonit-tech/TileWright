import { useEffect, useRef, useState } from 'react';
import { parseStyleGuide, STYLE_GUIDE_FILE, type StyleGuide } from '@tilewright/runtime';
import { api, joinPath } from '../project/api';
import type { OpenProject } from '../project/io';
import { queueStyleGuideWrite } from '../project/style-guide-writes';
import { store, useApp } from './store';

type Field = { key: string; label: string; kind?: 'long' | 'lines' | 'bpm'; options?: readonly string[] };
type Section = { key: keyof Omit<StyleGuide, 'version' | 'rules'>; label: string; fields: Field[] };
const sections: Section[] = [
  { key: 'overview', label: 'Art direction', fields: [
    { key: 'title', label: 'Title' }, { key: 'genre', label: 'Genre' }, { key: 'mood', label: 'Mood' },
    { key: 'artDirection', label: 'Art direction notes', kind: 'long' },
    { key: 'referenceKeywords', label: 'Reference keywords (one per line)', kind: 'lines' },
    { key: 'avoid', label: 'Things to avoid (one per line)', kind: 'lines' },
  ] },
  { key: 'palette', label: 'Palette', fields: [
    ...['primary', 'secondary', 'accent', 'background', 'surface', 'text', 'danger'].map((key) => ({
      key, label: key[0]!.toUpperCase() + key.slice(1) + ' colour',
    })),
    { key: 'notes', label: 'Palette notes', kind: 'long' },
  ] },
  { key: 'models', label: 'Models and animation', fields: [
    { key: 'style', label: 'Model style', options: ['realistic', 'stylized', 'low-poly', 'pixel', 'hand-painted', 'custom'] },
    { key: 'scaleConvention', label: 'Scale convention' },
    { key: 'materialRules', label: 'Material rules', kind: 'long' },
    { key: 'polyBudget', label: 'Polygon budget' },
    { key: 'lightingNotes', label: 'Lighting notes', kind: 'long' },
    { key: 'animationNotes', label: 'Animation notes', kind: 'long' },
  ] },
  { key: 'ui', label: 'Game interface', fields: [
    { key: 'theme', label: 'Theme', options: ['dark', 'light', 'custom'] },
    { key: 'fontFamily', label: 'Font family' },
    { key: 'cornerRadius', label: 'Corner radius' },
    { key: 'borderStyle', label: 'Border style' },
    { key: 'hudStyle', label: 'HUD style', kind: 'long' },
    { key: 'layoutNotes', label: 'Layout notes', kind: 'long' },
  ] },
  { key: 'audio', label: 'Audio', fields: [
    { key: 'musicMood', label: 'Music mood' }, { key: 'tempoBpm', label: 'Tempo (BPM)', kind: 'bpm' },
    { key: 'instrumentation', label: 'Instrumentation' },
    { key: 'sfxStyle', label: 'Sound effects', kind: 'long' },
    { key: 'mixingNotes', label: 'Mixing notes', kind: 'long' },
    { key: 'silenceRules', label: 'Silence rules' },
  ] },
];

type Draft = Record<string, string>;
function toDraft(guide: StyleGuide): Draft {
  const draft: Draft = {};
  for (const { key, fields } of sections) {
    const values = Object.entries(guide[key] ?? {});
    for (const { key: field } of fields) {
      const value = values.find(([name]) => name === field)?.[1];
      if (value !== undefined) draft[`${key}.${field}`] = Array.isArray(value) ? value.join('\n') : String(value);
    }
  }
  if (guide.rules) draft.rules = guide.rules.join('\n');
  return draft;
}

function lines(value: string, original?: string[]): string[] {
  if (original?.join('\n') === value) return original;
  return value.split('\n').map((line) => line.trim()).filter(Boolean);
}

function fromDraft(draft: Draft, original?: StyleGuide): ReturnType<typeof parseStyleGuide> {
  const value: Record<string, unknown> = { version: 1 };
  for (const { key, fields } of sections) {
    const section: Record<string, unknown> = {};
    for (const field of fields) {
      const raw = draft[`${key}.${field.key}`] ?? '';
      const text = raw.trim();
      if (field.kind === 'lines') {
        const saved = key === 'overview' && (field.key === 'referenceKeywords' || field.key === 'avoid')
          ? original?.overview?.[field.key] : undefined;
        if (text || saved?.join('\n') === raw) section[field.key] = lines(raw, saved);
      } else if (text) {
        section[field.key] = field.kind === 'bpm' ? Number(text) : text;
      }
    }
    if (Object.keys(section).length) value[key] = section;
  }
  const rules = draft.rules ?? '';
  if (rules.trim() || original?.rules?.join('\n') === rules) value.rules = lines(rules, original?.rules);
  return parseStyleGuide(value);
}

function decode(raw: string | undefined): StyleGuide {
  const result = parseStyleGuide(raw?.trim() ? JSON.parse(raw) : {});
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function read(file: string): Promise<string | undefined> {
  try {
    return await api().fs.read(file);
  } catch (error) {
    if (error instanceof Error && /\bENOENT\b/.test(error.message)) return undefined;
    throw error;
  }
}

export function StyleGuideTab({ project }: { project: OpenProject }) {
  const mode = useApp((s) => s.mode);
  const file = joinPath(project.dir, STYLE_GUIDE_FILE);
  const [draft, setDraft] = useState<Draft>({});
  const [snapshot, setSnapshot] = useState<{ raw: string | undefined; guide: StyleGuide }>();
  const [undo, setUndo] = useState<{ raw: string | undefined }>();
  const [busy, setBusy] = useState(true);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const operation = useRef(false);

  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    setNotice('');
    setSnapshot(undefined);
    setUndo(undefined);
    void read(file).then((raw) => {
      if (!active) return;
      const guide = decode(raw);
      setSnapshot({ raw, guide });
      setDraft(toDraft(guide));
    }).catch((reason: unknown) => {
      if (active) setError(`Could not open the style guide. ${reason instanceof Error ? reason.message : ''}`);
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [file, project, reload]);

  const checked = fromDraft(draft, snapshot?.guide);
  const savedDraft = snapshot ? toDraft(snapshot.guide) : {};
  const dirty = !!snapshot && [...Object.keys(draft), ...Object.keys(savedDraft)].some((key) => draft[key] !== savedDraft[key]);
  function change(field: string, value: string): void {
    setDraft((previous) => {
      const next = { ...previous };
      if (value !== '') next[field] = value;
      else delete next[field];
      return next;
    });
    setNotice('');
  }

  async function update(action: 'save' | 'undo'): Promise<void> {
    if (operation.current || !snapshot || !checked.ok || (action === 'undo' && !undo)) return;
    operation.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const next = action === 'save' ? `${JSON.stringify(checked.value, null, 2)}\n` : undo?.raw;
    try {
      await queueStyleGuideWrite(project.dir, async () => {
        const isCurrent = () => store.state.project === project && store.state.mode === 'edit';
        if (!isCurrent()) throw new Error('The open project or editor mode changed.');
        const current = await read(file);
        if (!isCurrent()) throw new Error('The open project or editor mode changed.');
        if (current !== snapshot.raw) throw new Error('The file changed on disk. Reload to see the latest version.');
        if (next === undefined) await api().fs.remove(file);
        else await api().fs.write(file, next);
      });
      const guide = decode(next);
      setSnapshot({ raw: next, guide });
      setDraft(toDraft(guide));
      setUndo(action === 'save' ? { raw: snapshot.raw } : undefined);
      setNotice(action === 'save' ? 'Style guide saved.' : 'Style guide restored.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update the style guide.');
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  function field(name: string, spec: Field, placeholder?: string) {
    const props = { value: draft[name] ?? '', 'data-testid': `style-guide-${name}` };
    return (
      <label className="field" key={name}>
        <span>{spec.label}</span>
        {spec.options ? (
          <select {...props} onChange={(e) => change(name, e.target.value)}>
            <option value="">Not specified</option>
            {spec.options.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        ) : spec.kind === 'lines' || spec.kind === 'long' ? (
          <textarea {...props} rows={3} onChange={(e) => change(name, e.target.value)} />
        ) : (
          <input {...props} type={spec.kind === 'bpm' ? 'number' : 'text'} placeholder={placeholder} onChange={(e) => change(name, e.target.value)} />
        )}
      </label>
    );
  }

  return (
    <div data-testid="ps-style-guide">
      <p className="hint">Keep art, interface, and sound guidelines in one place. The assistant and MCP tools can read this guide.</p>
      {busy && !snapshot && <p role="status">Loading style guide…</p>}
      {snapshot && (
        <fieldset disabled={busy || mode !== 'edit'} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
          {sections.map((section) => (
            <details className="story-card" open={section.key === 'overview' ? true : undefined} key={section.key}>
              <summary>{section.label}</summary>
              {section.fields.map((spec) => field(`${section.key}.${spec.key}`, spec, section.key === 'palette' && spec.key !== 'notes' ? '#d9a05b' : undefined))}
            </details>
          ))}
          {field('rules', { key: 'rules', label: 'Project rules (one per line)', kind: 'lines' })}
        </fieldset>
      )}
      {(error || (dirty && !checked.ok)) && <p role="alert">{error || (!checked.ok && checked.error)}</p>}
      <div className="row end">
        <span role="status">{notice}</span>
        {(error || dirty) && <button disabled={busy} onClick={() => setReload((n) => n + 1)}>{dirty ? 'Discard and reload' : 'Reload'}</button>}
        {undo && <button disabled={busy || dirty || mode !== 'edit'} onClick={() => void update('undo')}>Undo save</button>}
        <button className="primary" disabled={busy || !dirty || !checked.ok || mode !== 'edit'} onClick={() => void update('save')}>Save style guide</button>
      </div>
    </div>
  );
}
