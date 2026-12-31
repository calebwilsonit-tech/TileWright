import { cleanEditablePath, fileKind, lineDiff } from '@tilewright/assistant';
import { STYLE_GUIDE_FILE } from '@tilewright/runtime';
import { store } from '../app/store';
import { assistantFiles } from '../project/assistant-files';
import { queueStyleGuideWrite } from '../project/style-guide-writes';
import { fail, requireEditing, type Proposal } from './tool-core';

function editablePath(raw: string): string {
  const clean = cleanEditablePath(raw);
  if (/^assets\/scripts(?:\/|$)/i.test(clean)) return fail('Use write_script to edit game behavior source.');
  if (clean.toLowerCase() === STYLE_GUIDE_FILE) return fail('Use write_style_guide to change the project style guide.');
  if (/^(?:project\.json$|project\.before-.*\.json$|scenes\/|assets\/(?:dialogues|cutscenes|prefabs|sprites|plugins|mocap|tiles|audio|screens)(?:\/|$))/i.test(clean)) {
    return fail('Use the corresponding Tilewright editor tool for engine-managed files.');
  }
  const kind = fileKind(clean);
  if (kind !== 'text' && !/\.(?:txt|md|json|yaml|yml|toml|csv|glsl|vert|frag|wgsl|ts|tsx|js|mjs|css|html|xml)$/i.test(clean)) {
    return fail('This tool edits text files.');
  }
  return clean;
}

export async function prepareProjectWrite(name: string, input: Record<string, unknown>): Promise<Proposal | null> {
  if (name !== 'write_project_file' && name !== 'delete_project_file') return null;
  const file = editablePath(String(input.path));
  const next = name === 'delete_project_file' ? undefined : String(input.text);
  return prepareFileEdit(file, () => next, false);
}

/** Prepare a style-guide change using the same bytes for its diff, merge, and conflict checks. */
export function prepareStyleGuideUpdate(update: (before: string | undefined) => string): Promise<Proposal> {
  return prepareFileEdit(STYLE_GUIDE_FILE, update, true);
}

async function prepareFileEdit(file: string, update: (before: string | undefined) => string | undefined, bindProject: boolean): Promise<Proposal> {
  requireEditing();
  const project = store.state.project;
  if (!project) return fail('No project is open.');
  const files = assistantFiles(project);
  const isCurrent = () => store.state.mode === 'edit' && (bindProject ? store.state.project === project : store.state.project?.dir === project.dir);
  const mutate = <T>(change: () => Promise<T>): Promise<T> =>
    bindProject ? queueStyleGuideWrite(project.dir, change) : change();
  const read = (): Promise<string | undefined> => files.read(file).then((text) => {
    if (text.length > 350_000 || text.includes('\u0000') || text.includes('\uFFFD')) return fail('The existing file is too large or is not UTF-8 text.');
    return text;
  }, (e: Error) => {
    if (/ENOENT/.test(e.message)) return undefined;
    throw e;
  });
  const before = await read();
  if (!isCurrent()) return fail('The project or editor changed. Request the edit again.');
  const next = update(before);
  const remove = next === undefined;
  if (next === before) return fail(remove ? 'The file does not exist.' : 'The file already has that content.');
  let applied = false;
  return {
    tool: remove ? 'delete_project_file' : 'write_project_file',
    title: `${remove ? 'Delete' : before === undefined ? 'Create' : 'Edit'} ${file}`,
    lines: [`${remove ? 'Remove' : 'Write'} ${file} in the open project.`],
    diff: { name: file, lines: lineDiff(before ?? '', next ?? '') },
    apply: () => mutate(async () => {
      if (!isCurrent() || await read() !== before || !isCurrent()) {
        return fail('The file or editor changed. Request the edit again.');
      }
      if (next === undefined) await files.remove(file);
      else await files.write(file, next);
      applied = true;
      return `${remove ? 'Deleted' : 'Saved'} ${file}.`;
    }),
    undo: () => mutate(async () => {
      if (!applied || !isCurrent() || await read() !== next || !isCurrent()) return false;
      if (before === undefined) await files.remove(file);
      else await files.write(file, before);
      applied = false;
      return true;
    }),
  };
}
