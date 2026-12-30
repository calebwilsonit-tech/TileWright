import { C3D, FEATURED_BLENDSHAPES, type EntityData, type Face3D } from '@tilewright/runtime';
import { CheckField } from './fields';

function formatShapeLabel(name: string): string {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
}

/**
 * Collapsible Face3D expression sliders wired directly to the entity's `face3d` component
 * (supported by both built-in `ProceduralHumanoidAvatar` and imported `.glb`/`.vrm` morph targets).
 */
export function FaceExpressionsSection({
  entity,
  shapes,
  showBlinkToggle = false,
  edit,
}: {
  entity: EntityData;
  shapes?: readonly string[];
  showBlinkToggle?: boolean;
  edit: (label: string, fn: (x: EntityData) => void) => void;
}) {
  const face = entity.components[C3D.Face3D] as Face3D | undefined;
  const weights = face?.weights ?? {};

  const orderedShapes: string[] = shapes
    ? [
        ...FEATURED_BLENDSHAPES.filter((s) => shapes.includes(s)),
        ...shapes.filter((s) => !(FEATURED_BLENDSHAPES as readonly string[]).includes(s)),
      ]
    : [...FEATURED_BLENDSHAPES];

  if (orderedShapes.length === 0) return null;

  const activeCount = Object.values(weights).filter((v) => typeof v === 'number' && v > 0).length;
  const chipText = activeCount > 0 ? `${activeCount} active` : face?.autoBlink ? 'Auto-blink' : 'Neutral';

  const setWeight = (name: string, value: number): void => {
    const clamped = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
    edit(`Set face ${name}`, (x) => {
      const prev = x.components[C3D.Face3D] as Face3D | undefined;
      const nextWeights = { ...(prev?.weights ?? {}) };
      if (clamped <= 0) delete nextWeights[name];
      else nextWeights[name] = clamped;
      x.components[C3D.Face3D] = {
        ...prev,
        weights: nextWeights,
      };
    });
  };

  const resetWeights = (): void => {
    edit('Reset face expressions', (x) => {
      const prev = x.components[C3D.Face3D] as Face3D | undefined;
      if (!prev) return;
      x.components[C3D.Face3D] = { ...prev, weights: {} };
    });
  };

  return (
    <details className="tw-subcard" data-testid="insp-face3d" style={{ marginTop: 6 }}>
      <summary>
        <span>Face Expressions</span>
        <span className={`tw-chip${activeCount > 0 || face?.autoBlink ? ' on' : ''}`}>{chipText}</span>
      </summary>
      <div className="face3d-sliders">
        {showBlinkToggle && (
          <CheckField
            label="Blink by itself"
            testId="face3d-autoblink"
            value={face?.autoBlink === true}
            onChange={(v) =>
              edit('Change blinking', (x) => {
                const prev = x.components[C3D.Face3D] as Face3D | undefined;
                x.components[C3D.Face3D] = { weights: {}, ...prev, autoBlink: v };
              })
            }
          />
        )}
        {orderedShapes.map((name) => {
          const val = weights[name] ?? 0;
          return (
            <label key={name} className="face3d-row">
              <span>{formatShapeLabel(name)}</span>
              <output>{Math.round(val * 100)}%</output>
              <input
                data-testid={`face3d-${name}`}
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={val}
                onChange={(ev) => setWeight(name, Number(ev.target.value))}
              />
            </label>
          );
        })}
        {activeCount > 0 && (
          <button className="small" data-testid="face3d-reset" onClick={resetWeights}>
            Reset expressions
          </button>
        )}
      </div>
    </details>
  );
}
