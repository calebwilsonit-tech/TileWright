import { DIRT3D, makeDirt3D, type Dirt3D, type EntityData } from '@tilewright/runtime';
import { CheckField, NumberField, hexToNumber, numberToHex } from './fields';

/** The Inspector's "Dirt" part: how dirty the object is now, and what makes it dirtier or cleaner (see docs/dirt.md). */
export function Dirt3DSection({ entity, edit }: { entity: EntityData; edit: (label: string, fn: (x: EntityData) => void) => void }) {
  const stored = entity.components[DIRT3D] as Partial<Dirt3D> | undefined;
  if (!stored) return null;
  const d = { ...makeDirt3D(), ...stored };
  const set = (label: string, change: Partial<Dirt3D>): void => edit(label, (x) => Object.assign(x.components[DIRT3D] as Dirt3D, change));
  return (
    <fieldset data-testid="insp-dirt3d">
      <legend>Dirt</legend>
      <NumberField testId="insp-dirt-amount" label="How dirty (0 clean, 1 caked)" step={0.1} min={0} max={1} value={Math.round(d.amount * 1000) / 1000} onCommit={(v) => set('Set dirt', { amount: v })} />
      <p className="muted" style={{ margin: 0 }}>Shows on models that have a dirt mask, and on the models of objects inside this one.</p>
      <CheckField testId="insp-dirt-collects" label="Gets dirty on sand, dirt and mud" value={d.collects} onChange={(v) => set('Toggle dirt collecting', { collects: v })} />
      <CheckField testId="insp-dirt-washes" label="Washes off in water and rain" value={d.washes} onChange={(v) => set('Toggle washing', { washes: v })} />
      <NumberField testId="insp-dirt-full" label="Metres of driving to get filthy" step={50} min={1} value={d.fullAfter} onCommit={(v) => set('Dirt distance', { fullAfter: v })} />
      <NumberField testId="insp-dirt-seed" label="Splash pattern (0: as modelled)" step={1} min={0} value={d.seed} onCommit={(v) => set('Dirt pattern', { seed: Math.max(0, Math.round(v)) })} />
      {(['dustColor', 'mudColor'] as const).map((key) => (
        <label className="field" key={key}>
          <span>{key === 'dustColor' ? 'Dust colour' : 'Mud colour'}</span>
          <input type="color" value={numberToHex(d[key])} onChange={(e) => set('Dirt colour', { [key]: hexToNumber(e.target.value) })} />
        </label>
      ))}
    </fieldset>
  );
}
