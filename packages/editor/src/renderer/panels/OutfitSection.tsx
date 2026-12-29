import { useEffect, useState } from 'react';
import { GARMENT_KINDS, type GarmentKind } from '@tilewright/asset-tools/specs';
import { C3D, fitFor, wearing, without, type EntityData, type Mesh3D } from '@tilewright/runtime';
import { store, useApp } from '../app/store';
import { api } from '../project/api';
import type { ProjectGarment } from '../project/garments';
import { SelectField } from './fields';
import { glbInfo, type GlbInfo } from './glb-info';

const SLOTS: Record<string, string> = { top: 'Top', legs: 'Legs', outer: 'Over it', feet: 'Feet' };
const KINDS = Object.keys(GARMENT_KINDS) as GarmentKind[];
const nameOf = (path: string): string => path.split('/').pop()!.replace(/\.garment\.json$/i, '');

/** What a character with a skeleton wears: one garment for each slot, put on and taken off here, and made here too. */
export function OutfitSection({ entity, model, edit }: { entity: EntityData; model: string; edit: (label: string, fn: (x: EntityData) => void) => void }) {
  const garments = useApp((s) => s.garments);
  const [joints, setJoints] = useState<GlbInfo['joints']>({});
  const [busy, setBusy] = useState('');
  const [kind, setKind] = useState<GarmentKind>('t-shirt');
  const [colour, setColour] = useState('');
  const outfit = (entity.components[C3D.Mesh3D] as Mesh3D).outfit ?? [];

  useEffect(() => {
    let current = true;
    setJoints({});
    const dir = store.state.project?.dir;
    if (dir && /\.glb$/i.test(model)) {
      void api().fs.readBinary(`${dir}/${model}`).then((b) => current && setJoints(glbInfo(b).joints)).catch(() => undefined);
    }
    return () => {
      current = false;
    };
  }, [model]);

  // clothes hang on the joints of a person
  if (!joints.hips || !joints.leftUpperArm) return null;

  const fits = (g: ProjectGarment): boolean => fitFor(g.data, model, joints) !== undefined;
  const set = (label: string, list: string[]): void => edit(label, (x) => {
    const mesh = x.components[C3D.Mesh3D] as Mesh3D;
    if (list.length) mesh.outfit = list;
    else delete mesh.outfit;
  });

  /** Make something in Blender, and say what came of it. The garment's file, or null. */
  const work = async (tool: string, input: Record<string, unknown>): Promise<string | null> => {
    const dir = store.state.project?.dir;
    if (!dir) return null;
    setBusy('Starting Blender…');
    const stop = api().assets.onProgress((line) => setBusy(line.slice(0, 80)));
    try {
      const made = await api().assets.run(dir, tool, input);
      if (store.state.project?.dir !== dir) return null;
      await store.loadMocapAssets();
      store.notify('info', made.text);
      return made.files.find((f) => f.endsWith('.garment.json')) ?? null;
    } catch (e) {
      store.notify('error', (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
      return null;
    } finally {
      stop();
      setBusy('');
    }
  };

  const make = async (): Promise<void> => {
    const taken = new Set(garments.map((g) => nameOf(g.path)));
    let name: string = kind;
    for (let i = 2; taken.has(name); i++) name = `${kind}-${i}`;
    const doc = store.doc;
    const file = await work('make_garment', { name, kind, bodies: [model], ...(colour ? { colour } : {}) });
    // the scene may have been closed, or the object deleted, while it was sewn
    if (!file || !doc || store.doc !== doc || !doc.getEntity(entity.id)) return;
    doc.updateEntities([entity.id], 'Put on clothes', (x) => {
      const mesh = x.components[C3D.Mesh3D] as Mesh3D | undefined;
      if (mesh) mesh.outfit = wearing(mesh.outfit, file);
    });
  };

  const slots = [...new Set([...Object.keys(SLOTS), ...garments.map((g) => g.data.slot)])].filter((s) => garments.some((g) => g.data.slot === s));
  const lost = outfit.filter((p) => !garments.some((g) => g.path === p));
  const tight = garments.filter((g) => outfit.includes(g.path) && !fits(g));

  return (
    <details open data-testid="outfit">
      <summary>Clothes</summary>
      {slots.map((slot) => {
        const here = garments.filter((g) => g.data.slot === slot);
        return (
          <SelectField<string>
            key={slot}
            label={SLOTS[slot] ?? slot}
            testId={`outfit-${slot}`}
            value={outfit.filter((p) => here.some((g) => g.path === p)).pop() ?? ''}
            options={[{ value: '', label: '(nothing)' }, ...here.map((g) => ({ value: g.path, label: fits(g) ? nameOf(g.path) : `${nameOf(g.path)} (not made for this body)` }))]}
            onChange={(v) => set(v ? 'Put on clothes' : 'Take off clothes', v ? wearing(outfit, v) : without(outfit, slot))}
          />
        );
      })}
      {tight.map((g) => (
        <button key={g.path} data-testid={`outfit-fit-${nameOf(g.path)}`} disabled={!!busy} onClick={() => void work('fit_garment', { garment: g.path, bodies: [model] })}>
          Make {nameOf(g.path)} fit this body
        </button>
      ))}
      {lost.map((p) => (
        <div key={p} className="row" style={{ gap: 4 }}>
          <span className="muted">{nameOf(p)} is not in the project</span>
          <button onClick={() => set('Take off clothes', outfit.filter((x) => x !== p))}>Remove</button>
        </div>
      ))}
      <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
        <select data-testid="garment-kind" aria-label="Kind of garment" value={kind} onChange={(e) => setKind(e.target.value as GarmentKind)}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <input data-testid="garment-colour" aria-label="Colour" type="color" value={colour || '#808080'} onChange={(e) => setColour(e.target.value)} title="Its colour; as this kind of garment has it until you choose one" />
        <button data-testid="garment-make" disabled={!!busy} onClick={() => void make()} title="Cut to this body and sewn in Blender. Takes about a minute.">
          {busy || 'Make and put on'}
        </button>
        {busy && <button onClick={() => void api().assets.cancel()}>Stop</button>}
      </div>
    </details>
  );
}
