import { useEffect, useState } from 'react';
import { getValue, readRecipe, recipeFile, type Recipe, type RecipeField } from '@tilewright/asset-tools/recipe';
import { C3D, type Face3D } from '@tilewright/runtime';
import type { EntityData } from '@tilewright/runtime';
import { store } from '../app/store';
import { api } from '../project/api';
import { glbInfo, type GlbInfo } from './glb-info';
import { CheckField, SelectField } from './fields';
import { FaceExpressionsSection } from './FaceExpressionsSection';

/**
 * What an imported model offers, and, for a generated one, the settings it was made from. Changing settings and rebuilding
 * makes a new version of the model beside the old one and points every object in the scene at it, as one step that Undo
 * takes back. It reads only the recipe kept beside the model, so it works for whatever made it.
 */
export function AssetRecipeSection({ entity, model, clip, edit }: { entity: EntityData; model: string; clip: string; edit: (label: string, fn: (x: EntityData) => void) => void }) {
  const [info, setInfo] = useState<GlbInfo>({ clips: [], shapes: [], joints: {} });
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [changes, setChanges] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState('');
  const face = entity.components[C3D.Face3D] as Face3D | undefined;

  useEffect(() => {
    let current = true;
    setInfo({ clips: [], shapes: [], joints: {} });
    setRecipe(null);
    setChanges({});
    const dir = store.state.project?.dir;
    if (!dir || !model) return;
    void (async () => {
      try {
        const found = glbInfo(await api().fs.readBinary(`${dir}/${model}`));
        if (current) setInfo(found);
        if (!(await api().fs.exists(`${dir}/${recipeFile(model)}`))) return;
        const read = readRecipe(await api().fs.read(`${dir}/${recipeFile(model)}`));
        if (current) setRecipe(read);
      } catch {
        /* a model that is missing or not a GLB has nothing to offer here */
      }
    })();
    return () => {
      current = false;
    };
  }, [model]);

  const rebuild = async (): Promise<void> => {
    const dir = store.state.project?.dir;
    const doc = store.doc;
    if (!dir || !doc) return;
    setBusy('Building…');
    const stop = api().assets.onProgress((line) => setBusy(line.slice(0, 80)));
    try {
      const made = await api().assets.run(dir, 'edit_model', { model, changes });
      const next = made.files.find((f) => f.toLowerCase().endsWith('.glb'));
      if (!next) throw new Error('No model was made.');
      await store.loadMocapAssets();
      // the project may have been closed or another scene opened while Blender worked
      if (store.doc !== doc) {
        store.notify('info', `Made ${next}. The scene it was for is no longer open, so nothing was changed.`);
        return;
      }
      const users = doc.toScene().entities.filter((e) => (e.components[C3D.Mesh3D] as { modelAsset?: string } | undefined)?.modelAsset === model);
      doc.updateEntities(users.map((e) => e.id), 'Rebuild model', (x) => {
        (x.components[C3D.Mesh3D] as { modelAsset?: string }).modelAsset = next;
      });
      store.notify('info', made.text);
    } catch (e) {
      store.notify('error', (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    } finally {
      stop();
      setBusy('');
    }
  };

  const groups = new Map<string, RecipeField[]>();
  for (const field of recipe?.fields ?? []) groups.set(field.group, [...(groups.get(field.group) ?? []), field]);
  const count = Object.keys(changes).length;

  return (
    <div data-testid="asset-recipe">
      {info.clips.length > 0 && (
        <SelectField<string>
          label="Animation clip"
          testId="model-clip"
          value={clip}
          options={[{ value: '', label: '(stand still)' }, ...info.clips.map((c) => ({ value: c, label: c }))]}
          onChange={(v) =>
            edit('Choose animation clip', (x) => {
              const mesh = x.components[C3D.Mesh3D] as { modelClip?: string };
              mesh.modelClip = v || undefined;
            })
          }
        />
      )}
      {info.shapes.includes('eyeBlinkLeft') && (
        <CheckField
          label="Blink by itself"
          testId="model-blink"
          value={face?.autoBlink === true}
          onChange={(v) => edit('Change blinking', (x) => (x.components[C3D.Face3D] = { weights: {}, ...(x.components[C3D.Face3D] as Face3D | undefined), autoBlink: v }))}
        />
      )}
      {info.shapes.length > 0 && <FaceExpressionsSection entity={entity} shapes={info.shapes} edit={edit} />}
      {groups.size > 0 && (
        <details data-testid="recipe-settings">
          <summary>Change this generated model</summary>
          {[...groups].map(([group, fields]) => (
            <details key={group} data-testid={`recipe-group-${group}`}>
              <summary>{group}</summary>
              {fields.map((f) => (
                <Setting
                  key={f.key}
                  field={f}
                  value={f.key in changes ? changes[f.key] : (getValue(recipe!.input, f.key) ?? f.default)}
                  changed={f.key in changes}
                  onChange={(v) => setChanges((now) => ({ ...now, [f.key]: v }))}
                />
              ))}
            </details>
          ))}
          <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
            <button className="primary" data-testid="recipe-rebuild" disabled={!count || !!busy} onClick={() => void rebuild()}>
              {busy ? busy : count ? `Rebuild with ${count} change${count > 1 ? 's' : ''}` : 'Rebuild'}
            </button>
            {busy ? (
              <button onClick={() => void api().assets.cancel()}>Stop</button>
            ) : (
              <button disabled={!count} onClick={() => setChanges({})}>
                Discard changes
              </button>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

function Setting({ field, value, changed, onChange }: { field: RecipeField; value: unknown; changed: boolean; onChange(v: unknown): void }) {
  const id = `recipe-${field.key}`;
  const label = <span style={changed ? { fontWeight: 600 } : undefined}>{field.label}</span>;
  if (field.type === 'choice') {
    return (
      <label className="field">
        {label}
        <select data-testid={id} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}>
          {value === undefined && <option value="">(the style&apos;s)</option>}
          {field.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (field.type === 'boolean') {
    return (
      <label className="field check">
        <input data-testid={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
    );
  }
  if (field.type === 'color') {
    return (
      <label className="field">
        {label}
        <input data-testid={id} type="color" value={typeof value === 'string' ? value : '#808080'} onChange={(e) => onChange(e.target.value)} />
      </label>
    );
  }
  const number = typeof value === 'number' ? value : (field.min ?? 0);
  return (
    <label className="field">
      {label}
      <input type="range" min={field.min} max={field.max} step={field.step} value={number} onChange={(e) => onChange(Number(e.target.value))} />
      <input data-testid={id} type="number" min={field.min} max={field.max} step={field.step} value={number} style={{ width: 70 }} onChange={(e) => e.target.value !== '' && onChange(Number(e.target.value))} />
    </label>
  );
}
