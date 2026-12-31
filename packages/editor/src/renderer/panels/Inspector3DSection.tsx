import { ShaderEditor } from './ShaderEditor';
import { useEffect, useState } from 'react';
import {
  AVATAR_PRESETS,
  C3D,
  OPTIMIZATION_PRESETS,
  SPRITE_RIG_3D_TIPS,
  DEFAULT_WIND_3D,
  defaultEnvironment3D,
  defaultOptimization3D,
  defaultPostProcess3D,
  defaultTerrain3D,
  defaultWater3D,
  makeAudioSource3D,
  makeBody3D,
  makeBoneSocket3D,
  makeCamera3D,
  makeCollider3D,
  makeCreatureAppearance,
  type CreatureArchetype,
  VEHICLE_PRESETS_3D,
  vehiclePreset3D,
  type Vehicle3D,
  type VehiclePreset3D,
  type VehicleWheel3D,
  makeHumanoidAppearance,
  makeIK3D,
  makeLight3D,
  makeMaterial3D,
  makeMesh3D,
  makeMeshLod,
  makeParticles3D,
  DIRT3D,
  makeDirt3D,
  makeScatter3D,
  makeSprite3D,
  makeSpriteRig3D,
  makeTransform3D,
  realisticEnvironment3D,
  resolveAmbientOcclusion3D,
  resolveRain3D,
  resolveVolumetricFog3D,
  type AudioSource3D,
  type Body3D,
  type BoneSocket3D,
  type Camera3D,
  type Camera3DFollowMode,
  type Collider3D,
  type Collider3DShape,
  type EntityData,
  type HairStyle3D,
  type IK3D,
  type Light3D,
  type Light3DKind,
  type Mesh3D,
  type Mesh3DShape,
  type Optimization3D,
  type OptimizationPreset,
  type Particles3D,
  type Scatter3D,
  type Scatter3DKind,
  type Shader3DPreset,
  type Sprite3D,
  type Sprite3DMode,
  type SpriteRig3DConfig,
  type SpriteRig3DStyle,
  type Material3D,
  type Surface3DKind,
  type ToneMapping3D,
  type Transform3D,
} from '@tilewright/runtime';
import { AssetRecipeSection } from './AssetRecipeSection';
import { FaceExpressionsSection } from './FaceExpressionsSection';
import { OutfitSection } from './OutfitSection';
import { store, useApp } from '../app/store';
import { studio, useStudio } from '../studio/store';
import { CheckField, NumberField, SelectField, TextField, hexToNumber, numberToHex } from './fields';
import { Dirt3DSection } from './Dirt3DSection';
import { api } from '../project/api';
import { PBR_TEXTURE_SLOTS, normalizeRelativeAssetPath, type MaterialTextureSlotKey } from '../project/textures';

function TexturePreviewThumb({ relPath, size = 26 }: { relPath: string; size?: number }) {
  const projectDir = useApp((s) => s.project?.dir);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    if (!projectDir || !relPath.trim()) {
      setUrl(null);
      return;
    }
    void api()
      .project?.readViewportAsset(projectDir, relPath.trim())
      .then((bytes) => {
        if (!alive || !bytes) {
          if (alive) setUrl(null);
          return;
        }
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const lower = relPath.toLowerCase();
        const mime =
          lower.endsWith('.jpg') || lower.endsWith('.jpeg')
            ? 'image/jpeg'
            : lower.endsWith('.webp')
              ? 'image/webp'
              : lower.endsWith('.bmp')
                ? 'image/bmp'
                : 'image/png';
        const blob = new Blob([copy], { type: mime });
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (alive) setUrl(null);
      });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectDir, relPath]);

  if (!url) return <span className="tex-thumb-empty" style={{ width: size, height: size }} aria-hidden="true" />;
  return <img className="tex-thumb-img" src={url} alt="" width={size} height={size} style={{ width: size, height: size }} />;
}

function TextureSlotField({
  slotKey,
  label,
  value,
  onChange,
}: {
  slotKey: MaterialTextureSlotKey;
  label: string;
  value: string;
  onChange: (next: string | undefined) => void;
}) {
  const textureAssets = useApp((s) => s.textureAssets);
  const missingAssets = useApp((s) => s.missingAssets);
  const [pickerOpen, setPickerOpen] = useState(false);
  const trimmed = value.trim();
  const norm = normalizeRelativeAssetPath(trimmed);
  const isMissing = Boolean(trimmed) && (!norm || missingAssets.includes(trimmed) || missingAssets.includes(norm));

  const importAndAssign = (): void => {
    void store.importTextureAsset().then((rel) => {
      if (rel) {
        onChange(rel);
        setPickerOpen(false);
      }
    });
  };

  return (
    <div className={`tex-slot${isMissing ? ' missing' : ''}`} data-testid={`tex-slot-${slotKey}`}>
      <div className="tex-slot-main">
        {trimmed && !isMissing && <TexturePreviewThumb relPath={trimmed} size={24} />}
        <div className="tex-slot-field">
          <TextField label={label} value={value} onCommit={(v) => onChange(v.trim() || undefined)} />
        </div>
      </div>
      <div className="tex-slot-actions">
        <button
          type="button"
          className="small"
          data-testid={`tex-pick-${slotKey}`}
          aria-expanded={pickerOpen}
          onClick={() => {
            if (!pickerOpen) void store.loadMocapAssets();
            setPickerOpen((v) => !v);
          }}
        >
          Pick…
        </button>
        <button type="button" className="small" data-testid={`tex-import-${slotKey}`} onClick={importAndAssign}>
          {isMissing ? 'Relink…' : 'Import…'}
        </button>
        {trimmed && (
          <button type="button" className="small" data-testid={`tex-clear-${slotKey}`} onClick={() => onChange(undefined)}>
            Clear
          </button>
        )}
      </div>
      {isMissing && (
        <div className="tex-slot-error" data-testid={`tex-error-${slotKey}`} role="alert">
          <span>Missing file: {trimmed}</span>
        </div>
      )}
      {pickerOpen && (
        <div className="tex-picker-list" data-testid={`tex-picker-${slotKey}`}>
          {textureAssets.length === 0 ? (
            <p className="hint" style={{ margin: 0 }}>
              No image textures in project yet. Use Import… to add one.
            </p>
          ) : (
            textureAssets.map((rel) => (
              <button
                key={rel}
                type="button"
                className={`tex-picker-item${rel === trimmed ? ' on' : ''}`}
                onClick={() => {
                  onChange(rel);
                  setPickerOpen(false);
                }}
              >
                <TexturePreviewThumb relPath={rel} size={24} />
                <span title={rel}>{rel.split('/').pop() ?? rel}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

const MESH_SHAPES: { value: Mesh3DShape; label: string }[] = [
  { value: 'humanoid', label: 'Articulated Humanoid (Mocap Ready)' },
  { value: 'creature', label: 'Non-Humanoid Creature Rig (Quadruped / Avian / Arachnid)' },
  { value: 'spriteRig', label: '2D Sprite → Rigged 3D Character' },
  { value: 'gltf', label: '3D Model (.glb / .gltf / .vrm / .fbx / .obj / .stl / .ply)' },
  { value: 'box', label: 'Box' },
  { value: 'sphere', label: 'Sphere' },
  { value: 'cylinder', label: 'Cylinder' },
  { value: 'capsule', label: 'Capsule' },
  { value: 'cone', label: 'Cone' },
  { value: 'plane', label: 'Plane' },
  { value: 'torus', label: 'Torus' },
  { value: 'empty', label: 'Empty Node (Group)' },
];

const LIGHT_KINDS: { value: Light3DKind; label: string }[] = [
  { value: 'point', label: 'Point Light' },
  { value: 'directional', label: 'Directional Light (Sun)' },
  { value: 'spot', label: 'Spot Light' },
  { value: 'hemisphere', label: 'Hemisphere Light' },
  { value: 'ambient', label: 'Ambient Light' },
];

const FOLLOW_MODES: { value: Camera3DFollowMode; label: string }[] = [
  { value: 'thirdPerson', label: '3D Third-Person Follow' },
  { value: 'firstPerson', label: '3D First-Person' },
  { value: 'topDown', label: 'Top-Down (Non-Isometric)' },
  { value: 'sideScroller', label: '2.5D Side-Scroller' },
  { value: 'hd2d', label: 'HD-2D Diorama (Octopath / Zelda)' },
  { value: 'isometric', label: '3D Isometric Follow' },
  { value: 'fixed', label: 'Fixed Camera' },
  { value: 'orbit', label: 'Orbit' },
];

const PLAYER_DRIVING = { throttle: 'move_up', brakeReverse: 'move_down', left: 'move_left', right: 'move_right', handbrake: 'jump', reset: 'interact' };
const WHEEL_TUNING: [keyof Pick<VehicleWheel3D, 'spring' | 'compressionDamping' | 'reboundDamping' | 'travel'>, string, number][] = [
  ['spring', 'Spring (N/m)', 1000], ['travel', 'Travel (m)', 0.02], ['compressionDamping', 'Bump damping', 100], ['reboundDamping', 'Rebound damping', 100],
];

export function Inspector3DSection({
  entity,
  edit,
}: {
  entity: EntityData;
  edit: (label: string, fn: (x: EntityData) => void) => void;
}) {
  const models3d = useApp((s) => s.models3d);
  const spriteNames = useStudio((s) => s.names);
  const [addCompOpen, setAddCompOpen] = useState(false);
  const t3 = entity.components[C3D.Transform3D] as Transform3D | undefined;
  const mesh = entity.components[C3D.Mesh3D] as Mesh3D | undefined;
  const sprite3d = entity.components[C3D.Sprite3D] as Sprite3D | undefined;
  const light = entity.components[C3D.Light3D] as Light3D | undefined;
  const cam = entity.components[C3D.Camera3D] as Camera3D | undefined;
  const particles = entity.components[C3D.Particles3D] as Particles3D | undefined;
  const body3d = entity.components[C3D.Body3D] as Body3D | undefined;
  const col3d = entity.components[C3D.Collider3D] as Collider3D | undefined;
  const vehicle = entity.components[C3D.Vehicle3D] as Vehicle3D | undefined;
  const socket3d = entity.components[C3D.BoneSocket3D] as BoneSocket3D | undefined;
  const audio3d = entity.components[C3D.AudioSource3D] as AudioSource3D | undefined;
  const scatter3d = entity.components[C3D.Scatter3D] as Scatter3D | undefined;
  const ik3d = entity.components[C3D.IK3D] as IK3D | undefined;

  const ensureT3 = (x: EntityData): Transform3D => {
    if (!x.components[C3D.Transform3D]) x.components[C3D.Transform3D] = makeTransform3D();
    return x.components[C3D.Transform3D] as Transform3D;
  };

  const ensureMesh = (x: EntityData): Mesh3D => {
    if (!x.components[C3D.Mesh3D]) x.components[C3D.Mesh3D] = makeMesh3D();
    return x.components[C3D.Mesh3D] as Mesh3D;
  };

  const editVehicle = (label: string, change: (v: Vehicle3D) => void): void => edit(label, (x) => change(x.components[C3D.Vehicle3D] as Vehicle3D));
  const applyPreset = (preset: VehiclePreset3D): void => edit(`Make ${preset} vehicle`, (x) => {
    ensureT3(x);
    const made = vehiclePreset3D(preset, { bindings: vehicle ? vehicle.bindings : PLAYER_DRIVING });
    // wheel models already chosen stay chosen
    made.vehicle.wheels.forEach((w, i) => (w.node = vehicle?.wheels[i]?.node));
    Object.assign(x.components, { [C3D.Body3D]: made.body, [C3D.Collider3D]: made.collider, [C3D.Vehicle3D]: made.vehicle });
    delete x.components.controller3d;
  });

  const importAndAssignModel = async (): Promise<void> => {
    const rel = await store.importModel3D();
    if (!rel) return;
    edit('Assign 3D model', (x) => {
      const m = ensureMesh(x);
      m.shape = 'gltf';
      m.modelAsset = rel;
    });
  };

  return (
    <>
      {/* 3D Transform */}
      <fieldset data-testid="insp-transform3d">
        <legend>Transform 3D</legend>
        {t3 ? (
          <>
            <div className="insp-grid axes">
              <NumberField label="X" step={0.25} value={t3.x} onCommit={(v) => edit('Move 3D X', (x) => (ensureT3(x).x = v))} />
              <NumberField label="Y" step={0.25} value={t3.y} onCommit={(v) => edit('Move 3D Y', (x) => (ensureT3(x).y = v))} />
              <NumberField label="Z" step={0.25} value={t3.z} onCommit={(v) => edit('Move 3D Z', (x) => (ensureT3(x).z = v))} />
            </div>
            <div className="insp-grid axes">
              <NumberField label="Rot X°" step={5} value={t3.rx} onCommit={(v) => edit('Rotate 3D X', (x) => (ensureT3(x).rx = v))} />
              <NumberField label="Rot Y°" step={5} value={t3.ry} onCommit={(v) => edit('Rotate 3D Y', (x) => (ensureT3(x).ry = v))} />
              <NumberField label="Rot Z°" step={5} value={t3.rz} onCommit={(v) => edit('Rotate 3D Z', (x) => (ensureT3(x).rz = v))} />
            </div>
            <div className="insp-grid axes">
              <NumberField label="Scale X" step={0.1} value={t3.sx} onCommit={(v) => edit('Scale 3D X', (x) => (ensureT3(x).sx = v || 0.05))} />
              <NumberField label="Scale Y" step={0.1} value={t3.sy} onCommit={(v) => edit('Scale 3D Y', (x) => (ensureT3(x).sy = v || 0.05))} />
              <NumberField label="Scale Z" step={0.1} value={t3.sz} onCommit={(v) => edit('Scale 3D Z', (x) => (ensureT3(x).sz = v || 0.05))} />
            </div>
          </>
        ) : (
          <button onClick={() => edit('Enable Transform 3D', (x) => (x.components[C3D.Transform3D] = makeTransform3D()))}>
            + Add 3D Transform
          </button>
        )}
      </fieldset>

      {/* 3D Mesh & PBR Material */}
      <fieldset data-testid="insp-mesh3d">
        <legend>Mesh & PBR Material 3D</legend>
        {mesh ? (
          <>
            <SelectField<Mesh3DShape>
              label="Mesh type"
              value={mesh.shape}
              options={MESH_SHAPES}
                onChange={(v) =>
                edit('Change 3D mesh shape', (x) => {
                  const m = ensureMesh(x);
                  m.shape = v;
                  if (v === 'humanoid' && !m.humanoid) m.humanoid = makeHumanoidAppearance();
                  if (v === 'spriteRig' && !m.spriteRig) m.spriteRig = makeSpriteRig3D();
                })
              }
            />
            <CheckField label="Visible" value={mesh.visible !== false} onChange={(v) => edit('Toggle 3D visible', (x) => (ensureMesh(x).visible = v))} />

            <SelectField<NonNullable<Mesh3D['windMode']>>
              label="Wind motion"
              value={mesh.windMode ?? 'auto'}
              options={[
                { value: 'auto', label: 'Automatic' }, { value: 'off', label: 'Off' },
                { value: 'foliage', label: 'Foliage' }, { value: 'hair', label: 'Hair' }, { value: 'cloth', label: 'Cloth' },
              ]}
              onChange={(v) => edit('Set wind motion', (x) => (ensureMesh(x).windMode = v))}
            />
            {mesh.windMode !== 'off' && <NumberField label="Wind scale" min={0} max={3} step={0.1} value={mesh.windScale ?? 1}
              onCommit={(v) => edit('Set wind scale', (x) => (ensureMesh(x).windScale = v))} />}

            {mesh.shape === 'spriteRig' && (() => {
              const rig = makeSpriteRig3D(mesh.spriteRig);
              const patchRig = (patch: Partial<SpriteRig3DConfig>, label = 'Edit 2D→3D Sprite Rig'): void =>
                edit(label, (x) => {
                  const m = ensureMesh(x);
                  m.spriteRig = { ...makeSpriteRig3D(m.spriteRig), ...patch };
                });
              return (
                <div data-testid="insp-sprite-rig" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                  <SelectField<string>
                    label="2D Character Sprite (Sprite Studio)"
                    value={rig.spriteAsset}
                    options={[
                      { value: '', label: '(Built-in Demo Pixel Hero — draw in Sprite Studio!)' },
                      ...spriteNames.map((n) => ({ value: n, label: n })),
                      ...(rig.spriteAsset && !spriteNames.includes(rig.spriteAsset)
                        ? [{ value: rig.spriteAsset, label: rig.spriteAsset.split('/').pop() ?? rig.spriteAsset }]
                        : []),
                    ]}
                    onChange={(v) => patchRig({ spriteAsset: v }, 'Pick 2D sprite for 3D rig')}
                  />
                  <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                    <button
                      className="small"
                      onClick={() =>
                        void store.importPngForSpriteRig().then((rel) => {
                          if (rel) patchRig({ spriteAsset: rel }, 'Import PNG for 2D→3D rig');
                        })
                      }
                    >
                      Import Transparent .PNG…
                    </button>
                    <button
                      className="small primary"
                      onClick={() => void store.exportSpriteRigToGlb(entity.id)}
                      title="Export this auto-rigged 2D→3D character as a standard .glb file in assets/models/"
                    >
                      Export .GLB
                    </button>
                  </div>
                  <SelectField<string>
                    label="Optional Back View Sprite"
                    value={rig.backSpriteAsset ?? ''}
                    options={[
                      { value: '', label: '(Mirror front automatically)' },
                      ...spriteNames.map((n) => ({ value: n, label: n })),
                    ]}
                    onChange={(v) => patchRig({ backSpriteAsset: v || undefined }, 'Set back sprite')}
                  />
                  <SelectField<SpriteRig3DStyle>
                    label="3D Inflation Style"
                    value={rig.style}
                    options={[
                      { value: 'inflated', label: 'Smooth Inflated 3D (Monster Mash / Plushie)' },
                      { value: 'voxel', label: 'Chunky Voxel 3D Extrude (Retro Pixel Art)' },
                    ]}
                    onChange={(v) => patchRig({ style: v }, 'Set 2D→3D style')}
                  />
                  <label className="field">
                    <span>
                      Puffiness / 3D Depth: <strong>{Math.round(rig.puffiness * 100)}%</strong>
                    </span>
                    <input
                      type="range"
                      min={0.1}
                      max={1.2}
                      step={0.05}
                      value={rig.puffiness}
                      onChange={(ev) => patchRig({ puffiness: Number(ev.target.value) }, 'Set 3D puffiness')}
                    />
                  </label>
                  <div className="insp-grid pair">
                    <NumberField label="Resolution" step={4} min={20} max={64} value={rig.resolution} onCommit={(v) => patchRig({ resolution: Math.round(v) })} />
                    <NumberField label="Height (m)" step={0.1} min={0.4} max={6} value={rig.height} onCommit={(v) => patchRig({ height: v })} />
                  </div>
                  <CheckField label="Auto-Rig 17-Bone Skeleton (AI Mocap & 3D Animator)" value={rig.autoRig} onChange={(v) => patchRig({ autoRig: v })} />
                  <CheckField label="Chibi Proportions (larger head / shorter legs)" value={rig.chibiMode} onChange={(v) => patchRig({ chibiMode: v })} />
                  <CheckField label="Crisp Pixel Art Texture" value={rig.pixelArt} onChange={(v) => patchRig({ pixelArt: v })} />
                  <details open style={{ padding: '6px 8px', borderRadius: 6, background: 'var(--panel-2)', border: '1px solid var(--line)', fontSize: 11.5 }}>
                    <summary style={{ fontWeight: 600, cursor: 'pointer', color: 'var(--accent-text)' }}>Tips for Best 2D → 3D Auto-Rig Results</summary>
                    <ul style={{ margin: '6px 0 2px 16px', padding: 0, display: 'flex', flexDirection: 'column', gap: 4, lineHeight: 1.35 }}>
                      {SPRITE_RIG_3D_TIPS.map((tip, i) => (
                        <li key={i}>{tip}</li>
                      ))}
                    </ul>
                  </details>
                </div>
              );
            })()}

            {mesh.shape === 'gltf' && (
              <>
                <SelectField<string>
                  label="3D Model (.glb/.vrm)"
                  value={mesh.modelAsset ?? ''}
                  options={[{ value: '', label: '(none — import below)' }, ...models3d.map((m) => ({ value: m, label: m.split('/').pop() || m }))]}
                  onChange={(v) => edit('Select 3D model', (x) => (ensureMesh(x).modelAsset = v))}
                />
                {mesh.modelAsset && <AssetRecipeSection entity={entity} model={mesh.modelAsset} clip={mesh.modelClip ?? ''} edit={edit} />}
                {mesh.modelAsset && <OutfitSection entity={entity} model={mesh.modelAsset} edit={edit} />}
                <label className="field check" title="For buildings and scenery: use the model exactly as it was made. Off: a very large or small model is scaled to a person, centred and stood on the ground.">
                  <input type="checkbox" checked={mesh.modelOwnSize === true} onChange={(e) => edit('Change model size', (x) => (ensureMesh(x).modelOwnSize = e.target.checked || undefined))} />
                  <span>Keep the model's own size and origin</span>
                </label>
                <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                  <button onClick={() => void importAndAssignModel()}>Import File (.GLB/.VRM)…</button>
                  <button className="primary" onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}>Online / AI Model…</button>
                </div>
              </>
            )}

            {mesh.shape === 'humanoid' && (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
                  {Object.entries(AVATAR_PRESETS).map(([k, p]) => (
                    <button
                      key={k}
                      className="small"
                      onClick={() =>
                        edit(`Use ${p.label} preset`, (x) => {
                          ensureMesh(x).humanoid = { ...p.appearance };
                        })
                      }
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <SelectField<HairStyle3D>
                  label="Hair / Headgear"
                  value={makeHumanoidAppearance(mesh.humanoid).hairStyle ?? 'swept'}
                  options={[
                    { value: 'swept', label: 'Stylized Swept' },
                    { value: 'short', label: 'Short' },
                    { value: 'bob', label: 'Bob Cut' },
                    { value: 'spiky', label: 'Spiky Hero' },
                    { value: 'hoodie', label: 'Streetwear Hoodie' },
                    { value: 'visor', label: 'Sci-Fi Visor Helmet' },
                  ]}
                  onChange={(v) =>
                    edit('Change hair style', (x) => {
                      const m = ensureMesh(x);
                      m.humanoid = { ...makeHumanoidAppearance(m.humanoid), hairStyle: v };
                    })
                  }
                />
                <div className="insp-grid pair">
                  {(['skinColor', 'shirtColor', 'pantsColor', 'hairColor', 'accentColor'] as const).map((k) => {
                    const hum = makeHumanoidAppearance(mesh.humanoid);
                    return (
                      <label key={k} className="field">
                        <span>{k.replace('Color', '')}</span>
                        <input
                          type="color"
                          value={numberToHex(hum[k])}
                          onChange={(ev) =>
                            edit('Style humanoid', (x) => {
                              const m = ensureMesh(x);
                              m.humanoid = { ...makeHumanoidAppearance(m.humanoid), [k]: hexToNumber(ev.target.value) };
                            })
                          }
                        />
                      </label>
                    );
                  })}
                </div>
                <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 4 }}>
                  <button className="primary" onClick={() => store.set({ workspace: 'mocap' })}>
                    Put Myself / Mocap Studio
                  </button>
                  <button onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}>
                    Online / AI Model…
                  </button>
                </div>
                <FaceExpressionsSection entity={entity} showBlinkToggle edit={edit} />
              </>
            )}

            {mesh.shape === 'creature' && (() => {
              const cr = makeCreatureAppearance(mesh.creature);
              const setCr = (patch: Partial<typeof cr>) =>
                edit('Style creature', (x) => {
                  const m = ensureMesh(x);
                  m.creature = makeCreatureAppearance({ ...m.creature, ...patch });
                });
              const clipOptions = cr.archetype === 'avian'
                ? [{ value: 'idle', label: 'Idle' }, { value: 'walk', label: 'Walk' }, { value: 'run', label: 'Run' }, { value: 'fly', label: 'Fly' }]
                : [{ value: 'idle', label: 'Idle' }, { value: 'walk', label: 'Walk' }, { value: 'run', label: 'Run' }];
              return (
                <>
                  <SelectField<CreatureArchetype>
                    testId="insp-creature-archetype"
                    label="Archetype"
                    value={cr.archetype}
                    options={[
                      { value: 'quadruped', label: 'Quadruped (wolf / horse / beast)' },
                      { value: 'avian', label: 'Avian / Winged (bird / dragon)' },
                      { value: 'arachnid', label: 'Arachnid / Multi-limb (spider / crawler)' },
                    ]}
                    onChange={(archetype) => setCr({ archetype })}
                  />
                  <SelectField<string>
                    testId="insp-creature-clip"
                    label="Animation Clip"
                    value={mesh.modelClip || 'idle'}
                    options={clipOptions}
                    onChange={(v) => edit('Change creature clip', (x) => (ensureMesh(x).modelClip = v))}
                  />
                  <div className="insp-grid pair">
                    <NumberField label="Scale" step={0.1} min={0.25} max={4} value={cr.scale} onCommit={(scale) => setCr({ scale })} />
                    <NumberField label="Leg length" step={0.1} min={0.5} max={2} value={cr.legLength} onCommit={(legLength) => setCr({ legLength })} />
                    {cr.archetype === 'quadruped' && <NumberField label="Tail length" step={0.1} min={0.25} max={2.5} value={cr.tailLength} onCommit={(tailLength) => setCr({ tailLength })} />}
                    {cr.archetype === 'avian' && <NumberField label="Wing span" step={0.1} min={0.5} max={2.5} value={cr.wingSpan} onCommit={(wingSpan) => setCr({ wingSpan })} />}
                  </div>
                  <div className="insp-grid pair">
                    {(['bodyColor', 'accentColor', 'eyeColor'] as const).map((k) => (
                      <label key={k} className="field">
                        <span>{k.replace('Color', '')}</span>
                        <input type="color" value={numberToHex(cr[k])} onChange={(ev) => setCr({ [k]: hexToNumber(ev.target.value) })} />
                      </label>
                    ))}
                  </div>
                </>
              );
            })()}

            {mesh.shape !== 'humanoid' && mesh.shape !== 'creature' && mesh.shape !== 'gltf' && mesh.shape !== 'empty' && (
              <>
                <div className="insp-grid axes">
                  <NumberField label="Width" step={0.2} min={0.05} value={mesh.w} onCommit={(v) => edit('Resize 3D W', (x) => (ensureMesh(x).w = v))} />
                  <NumberField label="Height" step={0.2} min={0.05} value={mesh.h} onCommit={(v) => edit('Resize 3D H', (x) => (ensureMesh(x).h = v))} />
                  <NumberField label="Depth" step={0.2} min={0.2} value={mesh.d} onCommit={(v) => edit('Resize 3D D', (x) => (ensureMesh(x).d = v))} />
                </div>
                {(mesh.shape === 'sphere' || mesh.shape === 'cylinder' || mesh.shape === 'capsule' || mesh.shape === 'cone' || mesh.shape === 'torus') && (
                  <NumberField label="Radius" step={0.1} min={0.05} value={mesh.radius} onCommit={(v) => edit('Resize 3D radius', (x) => (ensureMesh(x).radius = v))} />
                )}
                <div className="insp-grid pair">
                  <label className="field">
                    <span>Albedo</span>
                    <input
                      type="color"
                      value={numberToHex(makeMaterial3D(mesh.material).color)}
                      onChange={(ev) => edit('Change 3D colour', (x) => (ensureMesh(x).material.color = hexToNumber(ev.target.value)))}
                    />
                  </label>
                  <label className="field">
                    <span>Emissive glow</span>
                    <input
                      type="color"
                      value={numberToHex(makeMaterial3D(mesh.material).emissive)}
                      onChange={(ev) => edit('Change 3D emissive', (x) => (ensureMesh(x).material.emissive = hexToNumber(ev.target.value)))}
                    />
                  </label>
                </div>
                <NumberField label="Emissive strength" step={0.1} min={0} max={5} value={mesh.material.emissiveIntensity} onCommit={(v) => edit('Set emissive', (x) => (ensureMesh(x).material.emissiveIntensity = v))} />
                <NumberField label="Roughness (0 mirror - 1 matte)" step={0.05} min={0} max={1} value={mesh.material.roughness} onCommit={(v) => edit('Set roughness', (x) => (ensureMesh(x).material.roughness = v))} />
                <NumberField label="Metalness" step={0.05} min={0} max={1} value={mesh.material.metalness} onCommit={(v) => edit('Set metalness', (x) => (ensureMesh(x).material.metalness = v))} />
                <NumberField label="Opacity" step={0.05} min={0.05} max={1} value={mesh.material.opacity} onCommit={(v) => edit('Set opacity', (x) => { const m = ensureMesh(x); m.material.opacity = v; m.material.transparent = v < 1; })} />
                <NumberField label="Environment intensity" step={0.1} min={0} max={5} value={mesh.material.envMapIntensity ?? 1} onCommit={(v) => edit('Set environment intensity', (x) => (ensureMesh(x).material.envMapIntensity = v))} />
                <NumberField label="Normal strength" step={0.1} min={0} max={4} value={mesh.material.normalScale ?? 1} onCommit={(v) => edit('Set normal strength', (x) => (ensureMesh(x).material.normalScale = v))} />
                <CheckField label="Flat shading" value={Boolean(mesh.material.flatShading)} onChange={(v) => edit('Toggle flat shading', (x) => (ensureMesh(x).material.flatShading = v))} />
                <CheckField label="Wireframe" value={mesh.material.wireframe} onChange={(v) => edit('Toggle wireframe', (x) => (ensureMesh(x).material.wireframe = v))} />
                <CheckField label="Cast shadow" value={mesh.material.castShadow} onChange={(v) => edit('Toggle cast shadow', (x) => (ensureMesh(x).material.castShadow = v))} />
                <SelectField<Shader3DPreset>
                  label="Shader Preset"
                  value={mesh.material.shaderPreset ?? 'standard'}
                  options={[
                    { value: 'standard', label: 'Standard PBR' },
                    { value: 'toon', label: 'Toon / Cel-Shaded' },
                    { value: 'hologram', label: 'Sci-Fi Hologram' },
                    { value: 'water', label: 'Animated Water' },
                    { value: 'fresnelGlow', label: 'Fresnel Rim Glow' },
                    { value: 'custom', label: 'Custom GLSL Shader' },
                  ]}
                  onChange={(v) => edit('Set 3D shader preset', (x) => (ensureMesh(x).material.shaderPreset = v))}
                />
                {mesh.material.shaderPreset === 'custom' && (
                  <ShaderEditor key={entity.id} material={mesh.material} apply={(sources) => edit('Apply GLSL', (x) => Object.assign(ensureMesh(x).material, sources))} />
                )}
                <details style={{ marginTop: 4 }}>
                  <summary>Advanced · PBR Texture Maps &amp; UV Tiling</summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                    {PBR_TEXTURE_SLOTS.map((slot) => (
                      <TextureSlotField
                        key={slot.key}
                        slotKey={slot.key}
                        label={slot.label}
                        value={mesh.material[slot.key] ?? ''}
                        onChange={(next) => edit(slot.action, (x) => (ensureMesh(x).material[slot.key] = next))}
                      />
                    ))}
                    <div className="insp-grid pair">
                      <NumberField label="UV Repeat X" step={0.5} min={0.1} max={32} value={mesh.material.uvRepeatX ?? 1} onCommit={(v) => edit('Set UV X', (x) => (ensureMesh(x).material.uvRepeatX = v))} />
                      <NumberField label="UV Repeat Y" step={0.5} min={0.1} max={32} value={mesh.material.uvRepeatY ?? 1} onCommit={(v) => edit('Set UV Y', (x) => (ensureMesh(x).material.uvRepeatY = v))} />
                      <NumberField label="UV Offset X" step={0.05} value={mesh.material.uvOffsetX ?? 0} onCommit={(v) => edit('Offset UV X', (x) => (ensureMesh(x).material.uvOffsetX = v))} />
                      <NumberField label="UV Offset Y" step={0.05} value={mesh.material.uvOffsetY ?? 0} onCommit={(v) => edit('Offset UV Y', (x) => (ensureMesh(x).material.uvOffsetY = v))} />
                    </div>
                  </div>
                </details>
              </>
            )}

            {mesh.shape !== 'empty' && mesh.shape !== 'humanoid' && mesh.shape !== 'spriteRig' && (mesh.material.shaderPreset ?? 'standard') === 'standard' && (
              <MaterialRealismCard
                material={mesh.material}
                patch={(p, label) => edit(label, (x) => Object.assign(ensureMesh(x).material, p))}
              />
            )}

            {/* Intuitive Face Count Reduction + Per-Object LOD & Culling (collapsed by default for a clean Inspector) */}
            {mesh.shape !== 'empty' && (
              <details className="tw-subcard" data-testid="insp-mesh-optimize" style={{ marginTop: 8 }}>
                <summary>
                  <span>Face Reduction &amp; Distance LOD</span>
                  <span className="tw-chip">{Math.round((mesh.meshQuality ?? 1) * 100)}%</span>
                </summary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                  <label className="field">
                    <span>
                      Face Count / Mesh Quality: <strong>{Math.round((mesh.meshQuality ?? 1) * 100)}%</strong>
                    </span>
                    <input
                      data-testid="insp-mesh-quality"
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={mesh.meshQuality ?? 1}
                      onChange={(ev) =>
                        edit('Adjust face reduction', (x) => {
                          ensureMesh(x).meshQuality = Number(ev.target.value);
                        })
                      }
                    />
                  </label>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {[
                      { label: 'Full 100%', v: 1 },
                      { label: 'High 70%', v: 0.7 },
                      { label: 'Med 45%', v: 0.45 },
                      { label: 'Low 20%', v: 0.2 },
                    ].map((p) => (
                      <button
                        key={p.label}
                        className="small"
                        onClick={() => edit(`Set mesh quality ${p.label}`, (x) => (ensureMesh(x).meshQuality = p.v))}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  <CheckField
                    label="Auto LOD (use fewer triangles when far away)"
                    value={mesh.lod?.enabled !== false}
                    onChange={(v) =>
                      edit('Toggle object LOD', (x) => {
                        const m = ensureMesh(x);
                        m.lod = { ...makeMeshLod(m.lod), enabled: v };
                      })
                    }
                  />

                  {mesh.lod?.enabled !== false && (
                    <>
                      <div className="insp-grid pair">
                        <NumberField
                          label="Med LOD dist (m)"
                          step={1}
                          min={2}
                          max={200}
                          value={mesh.lod?.mediumDistance ?? 14}
                          onCommit={(v) =>
                            edit('Set medium LOD distance', (x) => {
                              const m = ensureMesh(x);
                              m.lod = { ...makeMeshLod(m.lod), mediumDistance: v };
                            })
                          }
                        />
                        <NumberField
                          label="Low LOD dist (m)"
                          step={1}
                          min={4}
                          max={400}
                          value={mesh.lod?.lowDistance ?? 30}
                          onCommit={(v) =>
                            edit('Set low LOD distance', (x) => {
                              const m = ensureMesh(x);
                              m.lod = { ...makeMeshLod(m.lod), lowDistance: v };
                            })
                          }
                        />
                      </div>
                      <div className="insp-grid pair">
                        <NumberField
                          label="Med faces (0.1-0.9)"
                          step={0.05}
                          min={0.1}
                          max={0.95}
                          value={mesh.lod?.mediumQuality ?? 0.45}
                          onCommit={(v) =>
                            edit('Set medium LOD quality', (x) => {
                              const m = ensureMesh(x);
                              m.lod = { ...makeMeshLod(m.lod), mediumQuality: v };
                            })
                          }
                        />
                        <NumberField
                          label="Low faces (0.08-0.6)"
                          step={0.05}
                          min={0.08}
                          max={0.6}
                          value={mesh.lod?.lowQuality ?? 0.18}
                          onCommit={(v) =>
                            edit('Set low LOD quality', (x) => {
                              const m = ensureMesh(x);
                              m.lod = { ...makeMeshLod(m.lod), lowQuality: v };
                            })
                          }
                        />
                      </div>
                    </>
                  )}

                  <NumberField
                    label="Hide beyond (m, 0 = use scene max)"
                    step={5}
                    min={0}
                    max={500}
                    value={mesh.lod?.cullDistance ?? 0}
                    onCommit={(v) =>
                      edit('Set object draw distance', (x) => {
                        const m = ensureMesh(x);
                        m.lod = { ...makeMeshLod(m.lod), cullDistance: v > 0 ? v : undefined };
                      })
                    }
                  />

                  <CheckField
                    label="Frustum cull (don't render when off-screen)"
                    value={mesh.lod?.frustumCull !== false}
                    onChange={(v) =>
                      edit('Toggle frustum culling', (x) => {
                        const m = ensureMesh(x);
                        m.lod = { ...makeMeshLod(m.lod), frustumCull: v };
                      })
                    }
                  />
                  <CheckField
                    label="Solid occluder (hides objects behind this wall)"
                    value={mesh.lod?.isOccluder === true}
                    onChange={(v) =>
                      edit('Toggle solid occluder', (x) => {
                        const m = ensureMesh(x);
                        m.lod = { ...makeMeshLod(m.lod), isOccluder: v };
                      })
                    }
                  />
                </div>
              </details>
            )}
          </>
        ) : (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button onClick={() => edit('Add 3D Mesh', (x) => (x.components[C3D.Mesh3D] = makeMesh3D({ shape: 'box' })))}>+ 3D Mesh</button>
            <button onClick={() => edit('Make Mocap Humanoid', (x) => (x.components[C3D.Mesh3D] = makeMesh3D({ shape: 'humanoid' })))}>+ Mocap Humanoid</button>
          </div>
        )}
      </fieldset>

      {/* Light 3D */}
      {light && (
        <fieldset data-testid="insp-light3d">
          <legend>Light 3D</legend>
          <CheckField label="Enabled" value={light.enabled} onChange={(v) => edit('Toggle light', (x) => ((x.components[C3D.Light3D] as Light3D).enabled = v))} />
          <SelectField<Light3DKind> label="Light type" value={light.kind} options={LIGHT_KINDS} onChange={(v) => edit('Change light type', (x) => ((x.components[C3D.Light3D] as Light3D).kind = v))} />
          <label className="field">
            <span>Colour</span>
            <input type="color" value={numberToHex(light.color)} onChange={(ev) => edit('Light colour', (x) => ((x.components[C3D.Light3D] as Light3D).color = hexToNumber(ev.target.value)))} />
          </label>
          <NumberField label="Intensity" step={0.25} min={0} max={25} value={light.intensity} onCommit={(v) => edit('Light intensity', (x) => ((x.components[C3D.Light3D] as Light3D).intensity = v))} />
          <NumberField label="Range (distance)" step={1} min={0} max={100} value={light.distance} onCommit={(v) => edit('Light distance', (x) => ((x.components[C3D.Light3D] as Light3D).distance = v))} />
          {light.kind === 'spot' && (
            <>
              <NumberField label="Cone angle (degrees)" step={1} min={2} max={85} value={light.angle} onCommit={(v) => edit('Light cone angle', (x) => ((x.components[C3D.Light3D] as Light3D).angle = v))} />
              <NumberField label="Visible beam (needs volumetric fog)" step={0.1} min={0} max={5} value={light.beam ?? 0} onCommit={(v) => edit('Light beam', (x) => ((x.components[C3D.Light3D] as Light3D).beam = v))} />
              <p className="hint">A spot light shines down its own -Y: turn the object to aim it (X rotation 90 points it along -Z).</p>
            </>
          )}
          <CheckField label="Cast shadow" value={light.castShadow} onChange={(v) => edit('Light shadow', (x) => ((x.components[C3D.Light3D] as Light3D).castShadow = v))} />
        </fieldset>
      )}

      {/* Camera 3D */}
      {cam && (
        <fieldset data-testid="insp-camera3d">
          <legend>Camera 3D</legend>
          <CheckField label="Active Play camera" value={cam.active} onChange={(v) => edit('Toggle camera active', (x) => ((x.components[C3D.Camera3D] as Camera3D).active = v))} />
          <SelectField<Camera3DFollowMode> label="Follow mode" value={cam.followMode} options={FOLLOW_MODES} onChange={(v) => edit('Camera follow', (x) => ((x.components[C3D.Camera3D] as Camera3D).followMode = v))} />
          <SelectField<'perspective' | 'orthographic'>
            label="Projection"
            value={cam.projection}
            options={[
              { value: 'perspective', label: 'Perspective (3D depth)' },
              { value: 'orthographic', label: 'Orthographic (Flat 2D/2.5D)' },
            ]}
            onChange={(v) => edit('Camera projection', (x) => ((x.components[C3D.Camera3D] as Camera3D).projection = v))}
          />
          {cam.projection === 'orthographic' && (
            <NumberField label="Ortho View Height (m)" step={1} min={2} max={40} value={cam.orthoSize ?? 9} onCommit={(v) => edit('Ortho size', (x) => ((x.components[C3D.Camera3D] as Camera3D).orthoSize = v))} />
          )}
          <TextField label="Target tag" value={cam.targetTag} onCommit={(v) => edit('Camera target', (x) => ((x.components[C3D.Camera3D] as Camera3D).targetTag = v.trim()))} />
          <NumberField label="FOV (deg)" step={2} min={20} max={110} value={cam.fov} onCommit={(v) => edit('Camera FOV', (x) => ((x.components[C3D.Camera3D] as Camera3D).fov = v))} />
          <div className="insp-grid axes">
            <NumberField label="Off X" step={0.5} value={cam.offsetX} onCommit={(v) => edit('Cam off X', (x) => ((x.components[C3D.Camera3D] as Camera3D).offsetX = v))} />
            <NumberField label="Off Y" step={0.5} value={cam.offsetY} onCommit={(v) => edit('Cam off Y', (x) => ((x.components[C3D.Camera3D] as Camera3D).offsetY = v))} />
            <NumberField label="Off Z" step={0.5} value={cam.offsetZ} onCommit={(v) => edit('Cam off Z', (x) => ((x.components[C3D.Camera3D] as Camera3D).offsetZ = v))} />
          </div>
          <NumberField label="Smoothing" step={1} min={1} max={30} value={cam.smoothing} onCommit={(v) => edit('Cam smooth', (x) => ((x.components[C3D.Camera3D] as Camera3D).smoothing = v))} />
          <CheckField label="Mouse Look (Pointer Lock FPS/TPS)" value={Boolean(cam.mouseLook)} onChange={(v) => edit('Toggle mouse look', (x) => ((x.components[C3D.Camera3D] as Camera3D).mouseLook = v))} />
          <details>
            <summary>Advanced camera settings</summary>
            {cam.followMode === 'thirdPerson' && !cam.mouseLook && (
              <>
                <CheckField label="Stay behind the target (chase)" value={Boolean(cam.followHeading)} onChange={(v) => edit('Toggle chase', (x) => ((x.components[C3D.Camera3D] as Camera3D).followHeading = v))} />
                <div className="insp-grid axes">
                  <NumberField label="Turn damping" step={0.5} min={0.5} max={30} value={cam.headingDamping ?? 3} onCommit={(v) => edit('Cam turn damping', (x) => ((x.components[C3D.Camera3D] as Camera3D).headingDamping = v))} />
                  <NumberField label="Speed FOV" step={1} min={0} max={40} value={cam.speedFov ?? 0} onCommit={(v) => edit('Cam speed FOV', (x) => ((x.components[C3D.Camera3D] as Camera3D).speedFov = v))} />
                  <NumberField label="Look ahead" step={0.5} min={0} max={20} value={cam.lookAhead ?? 0} onCommit={(v) => edit('Cam look ahead', (x) => ((x.components[C3D.Camera3D] as Camera3D).lookAhead = v))} />
                </div>
              </>
            )}
            <CheckField label="Spring-Arm Wall Collision" value={cam.springArmCollision !== false} onChange={(v) => edit('Toggle spring arm', (x) => ((x.components[C3D.Camera3D] as Camera3D).springArmCollision = v))} />
            {cam.springArmCollision !== false && (
              <NumberField label="Spring-arm radius (m)" min={0.05} step={0.01} value={cam.springArmRadius ?? 0.3} onCommit={(v) => edit('Set spring-arm radius', (x) => ((x.components[C3D.Camera3D] as Camera3D).springArmRadius = v))} />
            )}
            {cam.mouseLook && (
              <NumberField label="Mouse sensitivity" step={0.02} min={0.02} max={1.5} value={cam.mouseSensitivity ?? 0.18} onCommit={(v) => edit('Cam sensitivity', (x) => ((x.components[C3D.Camera3D] as Camera3D).mouseSensitivity = v))} />
            )}
          </details>
        </fieldset>
      )}

      {/* Physics Body 3D */}
      {body3d && (
        <fieldset data-testid="insp-body3d">
          <legend>Physics Body 3D</legend>
          <SelectField<'static' | 'dynamic' | 'kinematic'>
            label="Mode"
            value={body3d.mode}
            options={[
              { value: 'dynamic', label: 'Dynamic (Gravity & Forces)' },
              { value: 'static', label: 'Static (Immovable Wall/Floor)' },
              { value: 'kinematic', label: 'Kinematic (Script/Controller)' },
            ]}
            onChange={(v) => edit('Set Body3D mode', (x) => ((x.components[C3D.Body3D] as Body3D).mode = v))}
          />
          <div className="insp-grid pair">
            <NumberField label="Mass" step={0.2} min={0.05} max={500} value={body3d.mass} onCommit={(v) => edit('Set mass', (x) => ((x.components[C3D.Body3D] as Body3D).mass = v))} />
            <NumberField label="Gravity scale" step={0.1} min={-5} max={5} value={body3d.gravityScale} onCommit={(v) => edit('Set gravity', (x) => ((x.components[C3D.Body3D] as Body3D).gravityScale = v))} />
            <NumberField label="Bounciness" step={0.05} min={0} max={0.95} value={body3d.bounciness} onCommit={(v) => edit('Set bounce', (x) => ((x.components[C3D.Body3D] as Body3D).bounciness = v))} />
            <NumberField label="Friction" step={0.05} min={0} max={1} value={body3d.friction ?? 0.5} onCommit={(v) => edit('Set friction', (x) => ((x.components[C3D.Body3D] as Body3D).friction = v))} />
          </div>
        </fieldset>
      )}

      {/* Collider 3D */}
      {col3d && (
        <fieldset data-testid="insp-collider3d">
          <legend>Collider 3D</legend>
          <SelectField<Collider3DShape>
            label="Shape"
            value={col3d.shape}
            options={[
              { value: 'box', label: 'Box' },
              { value: 'sphere', label: 'Sphere' },
              { value: 'capsule', label: 'Capsule (Character)' },
              { value: 'cylinder', label: 'Cylinder' },
            ]}
            onChange={(v) => edit('Set Collider3D shape', (x) => ((x.components[C3D.Collider3D] as Collider3D).shape = v))}
          />
          <CheckField label="Trigger Volume (no physical block)" value={col3d.isTrigger} onChange={(v) => edit('Toggle trigger', (x) => ((x.components[C3D.Collider3D] as Collider3D).isTrigger = v))} />
          {col3d.shape === 'box' ? (
            <div className="insp-grid axes">
              <NumberField label="W" step={0.1} min={0.1} value={col3d.w} onCommit={(v) => edit('Col W', (x) => ((x.components[C3D.Collider3D] as Collider3D).w = v))} />
              <NumberField label="H" step={0.1} min={0.1} value={col3d.h} onCommit={(v) => edit('Col H', (x) => ((x.components[C3D.Collider3D] as Collider3D).h = v))} />
              <NumberField label="D" step={0.1} min={0.1} value={col3d.d} onCommit={(v) => edit('Col D', (x) => ((x.components[C3D.Collider3D] as Collider3D).d = v))} />
            </div>
          ) : (
            <div className="insp-grid pair">
              <NumberField label="Radius" step={0.05} min={0.05} value={col3d.radius} onCommit={(v) => edit('Col R', (x) => ((x.components[C3D.Collider3D] as Collider3D).radius = v))} />
              {col3d.shape !== 'sphere' && (
                <NumberField label="Height" step={0.1} min={0.2} value={col3d.height} onCommit={(v) => edit('Col H', (x) => ((x.components[C3D.Collider3D] as Collider3D).height = v))} />
              )}
            </div>
          )}
          <NumberField label="Center Offset Y" step={0.1} value={col3d.offsetY} onCommit={(v) => edit('Col OffY', (x) => ((x.components[C3D.Collider3D] as Collider3D).offsetY = v))} />
        </fieldset>
      )}

      {/* Vehicle 3D */}
      {vehicle && (
        <fieldset data-testid="insp-vehicle3d">
          <legend>Vehicle 3D</legend>
          <SelectField<string>
            label="Apply a preset"
            value=""
            options={[{ value: '', label: 'Keep this tuning' }, ...VEHICLE_PRESETS_3D.map((v) => ({ value: v, label: v }))]}
            onChange={(v) => v && applyPreset(v as VehiclePreset3D)}
          />
          <CheckField label="Driven by the player" value={Boolean(vehicle.bindings)} onChange={(on) => editVehicle('Toggle player driving', (v) => (v.bindings = on ? { ...PLAYER_DRIVING } : undefined))} />
          <div className="insp-grid pair">
            <NumberField label="Steering (deg)" step={1} min={5} max={60} value={vehicle.maxSteer} onCommit={(n) => editVehicle('Steering angle', (v) => (v.maxSteer = n))} />
            <NumberField label="Calmer above (m/s)" step={1} min={1} max={100} value={vehicle.highSpeedSteer} onCommit={(n) => editVehicle('High speed steering', (v) => (v.highSpeedSteer = n))} />
            <NumberField label="Brake torque" step={100} min={0} value={vehicle.brakeTorque} onCommit={(n) => editVehicle('Brakes', (v) => (v.brakeTorque = n))} />
            <NumberField label="Handbrake grip" step={0.05} min={0} max={1} value={vehicle.handbrakeGrip} onCommit={(n) => editVehicle('Handbrake grip', (v) => (v.handbrakeGrip = n))} />
            <NumberField label="Anti-roll" step={500} min={0} value={vehicle.antiRoll} onCommit={(n) => editVehicle('Anti-roll', (v) => (v.antiRoll = n))} />
            <NumberField label="Downforce" step={0.05} min={0} value={vehicle.downforce} onCommit={(n) => editVehicle('Downforce', (v) => (v.downforce = n))} />
            <NumberField label="Final drive" step={0.1} min={0.5} max={12} value={vehicle.engine.finalDrive} onCommit={(n) => editVehicle('Final drive', (v) => (v.engine.finalDrive = n))} />
            <NumberField label="Redline (rpm)" step={100} min={1000} max={20000} value={vehicle.engine.redlineRpm} onCommit={(n) => editVehicle('Redline', (v) => (v.engine.redlineRpm = n))} />
            {WHEEL_TUNING.map(([key, label, step]) => (
              <NumberField key={key} label={label} step={step} min={0} value={vehicle.wheels[0]?.[key] ?? 0} onCommit={(n) => editVehicle(label, (v) => v.wheels.forEach((w) => (w[key] = n)))} />
            ))}
          </div>
          {vehicle.wheels.map((wheel, i) => (
            <TextField key={i} label={`Wheel ${i + 1} node (object ID)`} value={String(wheel.node ?? '')} onCommit={(t) => editVehicle('Wheel node', (v) => (v.wheels[i]!.node = t.trim() || undefined))} />
          ))}
        </fieldset>
      )}

      {/* Runtime Bone Socket 3D */}
      {socket3d && (
        <fieldset data-testid="insp-bonesocket3d">
          <legend>Bone Socket 3D (Attach to Hand/Head)</legend>
          <CheckField label="Enabled" value={socket3d.enabled} onChange={(v) => edit('Toggle socket', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).enabled = v))} />
          <TextField label="Character ID or tag" value={socket3d.targetEntity} onCommit={(v) => edit('Socket target', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).targetEntity = v.trim()))} />
          <SelectField<string>
            label="Bone"
            value={socket3d.bone}
            options={[
              { value: 'rightHand', label: 'Right Hand' },
              { value: 'leftHand', label: 'Left Hand' },
              { value: 'head', label: 'Head' },
              { value: 'chest', label: 'Chest / Back' },
              { value: 'hips', label: 'Hips / Belt' },
              { value: 'rightFoot', label: 'Right Foot' },
              { value: 'leftFoot', label: 'Left Foot' },
            ]}
            onChange={(v) => edit('Socket bone', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).bone = v))}
          />
          <div className="insp-grid axes">
            <NumberField label="Off X" step={0.02} value={socket3d.offsetX} onCommit={(v) => edit('Sock X', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).offsetX = v))} />
            <NumberField label="Off Y" step={0.02} value={socket3d.offsetY} onCommit={(v) => edit('Sock Y', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).offsetY = v))} />
            <NumberField label="Off Z" step={0.02} value={socket3d.offsetZ} onCommit={(v) => edit('Sock Z', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).offsetZ = v))} />
          </div>
          <div className="insp-grid axes">
            <NumberField label="Rot X°" step={5} value={socket3d.rotX} onCommit={(v) => edit('Sock RX', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).rotX = v))} />
            <NumberField label="Rot Y°" step={5} value={socket3d.rotY} onCommit={(v) => edit('Sock RY', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).rotY = v))} />
            <NumberField label="Rot Z°" step={5} value={socket3d.rotZ} onCommit={(v) => edit('Sock RZ', (x) => ((x.components[C3D.BoneSocket3D] as BoneSocket3D).rotZ = v))} />
          </div>
        </fieldset>
      )}

      {/* 3D Spatial Audio Source */}
      {audio3d && (
        <fieldset data-testid="insp-audio3d">
          <legend>3D Spatial Audio</legend>
          <TextField label="Audio clip path" value={audio3d.clip} onCommit={(v) => edit('Audio3D clip', (x) => ((x.components[C3D.AudioSource3D] as AudioSource3D).clip = v.trim()))} />
          <CheckField label="3D Spatial HRTF" value={audio3d.spatial} onChange={(v) => edit('Audio3D spatial', (x) => ((x.components[C3D.AudioSource3D] as AudioSource3D).spatial = v))} />
          <CheckField label="Loop" value={audio3d.loop} onChange={(v) => edit('Audio3D loop', (x) => ((x.components[C3D.AudioSource3D] as AudioSource3D).loop = v))} />
          <div className="insp-grid pair">
            <NumberField label="Volume" step={0.1} min={0} max={2} value={audio3d.volume} onCommit={(v) => edit('Audio3D vol', (x) => ((x.components[C3D.AudioSource3D] as AudioSource3D).volume = v))} />
            <NumberField label="Max dist (m)" step={2} min={2} max={200} value={audio3d.maxDistance} onCommit={(v) => edit('Audio3D dist', (x) => ((x.components[C3D.AudioSource3D] as AudioSource3D).maxDistance = v))} />
          </div>
        </fieldset>
      )}

      {/* GPU Instanced Scatter 3D */}
      {scatter3d && (
        <fieldset data-testid="insp-scatter3d">
          <legend>GPU Instanced Scatter (1 Draw Call)</legend>
          <CheckField label="Enabled" value={scatter3d.enabled} onChange={(v) => edit('Toggle scatter', (x) => ((x.components[C3D.Scatter3D] as Scatter3D).enabled = v))} />
          <SelectField<Scatter3DKind>
            label="Foliage / Prop"
            value={scatter3d.kind}
            options={[
              { value: 'grass', label: 'Grass Blades' },
              { value: 'trees', label: 'Stylized Pine Trees' },
              { value: 'rocks', label: 'Faceted Rocks' },
              { value: 'crystals', label: 'Glowing Crystals' },
            ]}
            onChange={(v) => edit('Scatter kind', (x) => ((x.components[C3D.Scatter3D] as Scatter3D).kind = v))}
          />
          <div className="insp-grid pair">
            <NumberField label="Instance Count" step={50} min={10} max={5000} value={scatter3d.count} onCommit={(v) => edit('Scatter count', (x) => ((x.components[C3D.Scatter3D] as Scatter3D).count = Math.round(v)))} />
            <NumberField label="Seed" step={1} min={1} max={99999} value={scatter3d.seed} onCommit={(v) => edit('Scatter seed', (x) => ((x.components[C3D.Scatter3D] as Scatter3D).seed = Math.round(v)))} />
            <NumberField label="Area W (m)" step={2} min={2} max={200} value={scatter3d.areaW} onCommit={(v) => edit('Scatter W', (x) => ((x.components[C3D.Scatter3D] as Scatter3D).areaW = v))} />
            <NumberField label="Area D (m)" step={2} min={2} max={200} value={scatter3d.areaD} onCommit={(v) => edit('Scatter D', (x) => ((x.components[C3D.Scatter3D] as Scatter3D).areaD = v))} />
          </div>
          <CheckField label="Snap to Ground / Terrain" value={scatter3d.snapToGround} onChange={(v) => edit('Scatter ground', (x) => ((x.components[C3D.Scatter3D] as Scatter3D).snapToGround = v))} />
        </fieldset>
      )}

      {/* Inverse Kinematics 3D */}
      {ik3d && (
        <fieldset data-testid="insp-ik3d">
          <legend>Inverse Kinematics (IK) 3D</legend>
          <CheckField label="Foot-Planting IK on Slopes" value={ik3d.footIK} onChange={(v) => edit('IK foot', (x) => ((x.components[C3D.IK3D] as IK3D).footIK = v))} />
          <CheckField label="Head Look-At IK" value={ik3d.lookAtEnabled} onChange={(v) => edit('IK lookAt', (x) => ((x.components[C3D.IK3D] as IK3D).lookAtEnabled = v))} />
          <TextField label="Look-At Target Tag" value={ik3d.lookAtTag} onCommit={(v) => edit('IK tag', (x) => ((x.components[C3D.IK3D] as IK3D).lookAtTag = v.trim()))} />
          <TextField label="Right Hand Reach Tag (optional)" value={ik3d.rightHandTargetTag ?? ''} onCommit={(v) => edit('IK hand', (x) => ((x.components[C3D.IK3D] as IK3D).rightHandTargetTag = v.trim()))} />
        </fieldset>
      )}

      {/* Particles 3D */}
      {particles && (
        <fieldset data-testid="insp-particles3d">
          <legend>Particles 3D</legend>
          <CheckField label="Emitting" value={particles.enabled} onChange={(v) => edit('Toggle particles', (x) => ((x.components[C3D.Particles3D] as Particles3D).enabled = v))} />
          <NumberField label="Rate (/sec)" step={2} min={1} max={200} value={particles.rate} onCommit={(v) => edit('Particle rate', (x) => ((x.components[C3D.Particles3D] as Particles3D).rate = v))} />
          <NumberField label="Speed" step={0.2} min={0} max={20} value={particles.speed} onCommit={(v) => edit('Particle speed', (x) => ((x.components[C3D.Particles3D] as Particles3D).speed = v))} />
          <NumberField label="Gravity" step={0.5} min={-20} max={20} value={particles.gravity} onCommit={(v) => edit('Particle gravity', (x) => ((x.components[C3D.Particles3D] as Particles3D).gravity = v))} />
        </fieldset>
      )}

      <Dirt3DSection entity={entity} edit={edit} />

      {/* 2D Sprite Studio Sprite in 3D (HD-2D / Top-Down / Side-Scroller) */}
      {sprite3d && (
        <fieldset data-testid="insp-sprite3d">
          <legend>2D Sprite in 3D (HD-2D / 2.5D)</legend>
          <SelectField<string>
            label="Sprite Studio Asset"
            value={sprite3d.spriteAsset}
            options={[
              { value: '', label: '(Built-in placeholder — draw in Sprite Studio!)' },
              ...spriteNames.map((n) => ({ value: n, label: n })),
            ]}
            onChange={(v) => edit('Pick Sprite3D asset', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).spriteAsset = v))}
          />
          {(() => {
            const spData = sprite3d.spriteAsset ? studio.assets.get(sprite3d.spriteAsset) : undefined;
            const clips = spData?.clips.map((c) => c.name) ?? [];
            return clips.length > 0 ? (
              <SelectField<string>
                label="Animation Clip"
                value={sprite3d.clip}
                options={[{ value: '', label: '(default)' }, ...clips.map((c) => ({ value: c, label: c }))]}
                onChange={(v) => edit('Set Sprite3D clip', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).clip = v))}
              />
            ) : (
              <TextField label="Animation Clip" value={sprite3d.clip} onCommit={(v) => edit('Set Sprite3D clip', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).clip = v.trim()))} />
            );
          })()}
          <SelectField<Sprite3DMode>
            label="3D Orientation Mode"
            value={sprite3d.mode}
            options={[
              { value: 'billboardY', label: 'HD-2D Upright Billboard (Faces Camera)' },
              { value: 'card', label: '2.5D Flat Card (Side-Scroller / Sign)' },
              { value: 'billboard', label: 'Full Spherical Billboard' },
              { value: 'groundDecal', label: 'Ground Decal (Flat on Floor)' },
            ]}
            onChange={(v) => edit('Set Sprite3D mode', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).mode = v))}
          />
          <div className="insp-grid pair">
            <NumberField label="Height (m)" step={0.1} min={0.1} max={30} value={sprite3d.height} onCommit={(v) => edit('Sprite3D H', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).height = v))} />
            <NumberField label="Width (0=auto)" step={0.1} min={0} max={30} value={sprite3d.width} onCommit={(v) => edit('Sprite3D W', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).width = v))} />
          </div>
          <div className="insp-grid pair">
            <CheckField label="Crisp Pixel Art" value={sprite3d.pixelArt !== false} onChange={(v) => edit('Sprite3D pixelArt', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).pixelArt = v))} />
            <CheckField label="Receive 3D Lights" value={sprite3d.lit !== false} onChange={(v) => edit('Sprite3D lit', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).lit = v))} />
            <CheckField label="Cast 3D Shadow" value={sprite3d.castShadow !== false} onChange={(v) => edit('Sprite3D shadow', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).castShadow = v))} />
            <CheckField label="Flip X" value={Boolean(sprite3d.flipX)} onChange={(v) => edit('Sprite3D flipX', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).flipX = v))} />
          </div>
          <label className="field">
            <span>Tint</span>
            <input type="color" value={numberToHex(sprite3d.tint ?? 0xffffff)} onChange={(ev) => edit('Sprite3D tint', (x) => ((x.components[C3D.Sprite3D] as Sprite3D).tint = hexToNumber(ev.target.value)))} />
          </label>
        </fieldset>
      )}

      {/* Clean Categorized "+ Add 3D Component" Drawer */}
      {(() => {
        const available = [
          !sprite3d && { group: 'Visuals & 2D-in-3D', label: '2D Sprite in 3D (HD-2D / 2.5D)', add: () => edit('Add 2D Sprite in 3D', (x) => (x.components[C3D.Sprite3D] = makeSprite3D())) },
          !scatter3d && { group: 'Visuals & 2D-in-3D', label: 'GPU Instanced Grass / Trees / Rocks', add: () => edit('Add GPU Scatter 3D', (x) => (x.components[C3D.Scatter3D] = makeScatter3D())) },
          !particles && { group: 'Visuals & 2D-in-3D', label: '3D Particle Emitter', add: () => edit('Add Particles 3D', (x) => (x.components[C3D.Particles3D] = makeParticles3D())) },
          !entity.components[DIRT3D] && { group: 'Visuals & 2D-in-3D', label: 'Dirt (gets dusty and muddy)', add: () => edit('Add Dirt', (x) => (x.components[DIRT3D] = makeDirt3D())) },
          !body3d && { group: 'Physics & Collision', label: 'Physics Rigidbody 3D', add: () => edit('Add Physics Body 3D', (x) => (x.components[C3D.Body3D] = makeBody3D())) },
          !vehicle && { group: 'Physics & Collision', label: 'Vehicle (suspension, tyres, engine)', add: () => applyPreset('rally') },
          !col3d && { group: 'Physics & Collision', label: '3D Collider / Trigger Volume', add: () => edit('Add Collider 3D', (x) => (x.components[C3D.Collider3D] = makeCollider3D())) },
          !socket3d && { group: 'Character & Rigging', label: 'Bone Socket (Attach to Hand / Head)', add: () => edit('Add Bone Socket 3D', (x) => (x.components[C3D.BoneSocket3D] = makeBoneSocket3D())) },
          !ik3d && { group: 'Character & Rigging', label: 'Inverse Kinematics (Foot / Look-At IK)', add: () => edit('Add IK 3D', (x) => (x.components[C3D.IK3D] = makeIK3D())) },
          !light && { group: 'Light, Camera & Audio', label: '3D Light (Point / Spot / Sun)', add: () => edit('Add Light 3D', (x) => (x.components[C3D.Light3D] = makeLight3D())) },
          !cam && { group: 'Light, Camera & Audio', label: '3D Camera (TPS / FPS / Top-Down / 2.5D)', add: () => edit('Add Camera 3D', (x) => (x.components[C3D.Camera3D] = makeCamera3D())) },
          !audio3d && { group: 'Light, Camera & Audio', label: '3D Spatial Audio Emitter', add: () => edit('Add Spatial Audio 3D', (x) => (x.components[C3D.AudioSource3D] = makeAudioSource3D())) },
        ].filter(Boolean) as Array<{ group: string; label: string; add: () => void }>;

        if (available.length === 0) return null;
        const groups = [...new Set(available.map((a) => a.group))];
        return (
          <div style={{ marginTop: 6 }}>
            <button
              className={addCompOpen ? 'primary' : ''}
              style={{ width: '100%' }}
              onClick={() => setAddCompOpen((v) => !v)}
            >
              {addCompOpen ? '✕ Close Component Menu' : '+ Add 3D Component'}
            </button>
            {addCompOpen && (
              <div className="tw-inline-menu">
                {groups.map((grp) => (
                  <div key={grp}>
                    <div className="tw-pop-label">{grp}</div>
                    {available
                      .filter((a) => a.group === grp)
                      .map((item) => (
                        <button
                          key={item.label}
                          className="tw-pop-item"
                          onClick={() => {
                            item.add();
                            setAddCompOpen(false);
                          }}
                        >
                          {item.label}
                        </button>
                      ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}
    </>
  );
}

const SURFACES: { value: Surface3DKind; label: string }[] = [
  { value: 'none', label: 'None (flat colour)' },
  { value: 'sand', label: 'Sand (ripples and grain)' },
  { value: 'rock', label: 'Rock (layers and cracks)' },
  { value: 'rust', label: 'Rusted paint' },
  { value: 'dirt', label: 'Dirt (clods and pebbles)' },
];

/** Procedural surface, light through thin things, and rim light: the per-object half of docs/realism.md. */
function MaterialRealismCard({ material, patch }: { material: Material3D; patch: (p: Partial<Material3D>, label: string) => void }) {
  const surface = material.surface ?? 'none';
  const on = [surface !== 'none' && surface, (material.subsurface ?? 0) > 0 && 'light-through', (material.rimStrength ?? 0) > 0 && 'rim'].filter(Boolean).join(' + ');
  return (
    <details className="tw-card" data-testid="insp-realism-material" style={{ marginTop: 6 }}>
      <summary>
        <span>Realism</span>
        <span className={`tw-chip${on ? ' on' : ''}`}>{on || 'Off'}</span>
      </summary>
      <div className="tw-card-body">
        <SelectField<Surface3DKind> label="Procedural surface" value={surface} options={SURFACES} onChange={(v) => patch({ surface: v }, 'Set procedural surface')} />
        {surface !== 'none' && (
          <div className="insp-grid pair">
            <NumberField label="Pattern scale" step={0.1} min={0.05} max={10} value={material.surfaceScale ?? 1} onCommit={(v) => patch({ surfaceScale: v }, 'Set surface scale')} />
            <NumberField label="Colour noise" step={0.05} min={0} max={1} value={material.surfaceColor ?? 0.6} onCommit={(v) => patch({ surfaceColor: v }, 'Set colour noise')} />
            <NumberField label="Relief (normals)" step={0.05} min={0} max={2} value={material.surfaceBump ?? 0.6} onCommit={(v) => patch({ surfaceBump: v }, 'Set surface relief')} />
            <NumberField label="Roughness noise" step={0.05} min={0} max={1} value={material.surfaceRoughness ?? 0.5} onCommit={(v) => patch({ surfaceRoughness: v }, 'Set roughness noise')} />
            {surface === 'rust' && (
              <NumberField label="Rust amount" step={0.05} min={0} max={1} value={material.surfaceWear ?? 0.4} onCommit={(v) => patch({ surfaceWear: v }, 'Set rust amount')} />
            )}
          </div>
        )}
        <div className="insp-grid pair">
          <NumberField label="Light through (SSS)" step={0.1} min={0} max={3} value={material.subsurface ?? 0} onCommit={(v) => patch({ subsurface: v }, 'Set subsurface light')} />
          <label className="field">
            <span>Through colour</span>
            <input type="color" value={numberToHex(material.subsurfaceColor ?? material.color)} onChange={(ev) => patch({ subsurfaceColor: hexToNumber(ev.target.value) }, 'Set subsurface colour')} />
          </label>
          <NumberField label="Rim light" step={0.1} min={0} max={3} value={material.rimStrength ?? 0} onCommit={(v) => patch({ rimStrength: v }, 'Set rim light')} />
          <label className="field">
            <span>Rim colour</span>
            <input type="color" value={numberToHex(material.rimColor ?? 0xffe2b8)} onChange={(ev) => patch({ rimColor: hexToNumber(ev.target.value) }, 'Set rim colour')} />
          </label>
        </div>
      </div>
    </details>
  );
}

export function SceneEnvironment3DSection() {
  const terrainBrush = useApp((s) => s.terrainBrush);
  const doc = store.doc;
  if (!doc) return null;
  const env = defaultEnvironment3D(doc.env3d);
  const opt = defaultOptimization3D(env.optimization);

  const patchOpt = (patch: Partial<Optimization3D>, label = 'Edit 3D optimization'): void => {
    doc.setEnv3D(
      {
        optimization: {
          ...opt,
          preset: 'custom',
          ...patch,
        },
      },
      label,
    );
  };

  const applyPreset = (preset: Exclude<OptimizationPreset, 'custom'>): void => {
    doc.setEnv3D({ optimization: { ...OPTIMIZATION_PRESETS[preset] } }, `Use ${preset} 3D optimization preset`);
  };

  return (
    <>
      <fieldset data-testid="insp-env3d">
        <legend>3D World Environment</legend>
        <div className="insp-grid axes">
          <label className="field">
            <span>Sky</span>
            <input type="color" value={numberToHex(env.skyColor)} onChange={(e) => doc.setEnv3D({ skyColor: hexToNumber(e.target.value) })} />
          </label>
          <label className="field">
            <span>Horizon</span>
            <input type="color" value={numberToHex(env.horizonColor)} onChange={(e) => doc.setEnv3D({ horizonColor: hexToNumber(e.target.value) })} />
          </label>
          <label className="field">
            <span>Fog</span>
            <input type="color" value={numberToHex(env.fogColor)} onChange={(e) => doc.setEnv3D({ fogColor: hexToNumber(e.target.value) })} />
          </label>
        </div>
        <CheckField label="Atmospheric Fog" value={env.fogEnabled} onChange={(v) => doc.setEnv3D({ fogEnabled: v })} />
        <CheckField label="Real-time Shadows" value={env.shadows} onChange={(v) => doc.setEnv3D({ shadows: v })} />
        <NumberField label="Wind strength" testId="wind-strength" step={0.05} min={0} max={2} value={env.windStrength ?? DEFAULT_WIND_3D.windStrength} onCommit={(v) => doc.setEnv3D({ windStrength: v }, 'Set wind strength')} />
        <NumberField label="Wind direction (°)" step={5} min={0} max={360} value={env.windDirection ?? DEFAULT_WIND_3D.windDirection} onCommit={(v) => doc.setEnv3D({ windDirection: v }, 'Set wind direction')} />
        <NumberField label="Wind turbulence" step={0.05} min={0} max={1} value={env.windTurbulence ?? DEFAULT_WIND_3D.windTurbulence} onCommit={(v) => doc.setEnv3D({ windTurbulence: v }, 'Set wind turbulence')} />
        <NumberField label="Sun Intensity" step={0.1} min={0} max={5} value={env.sunIntensity} onCommit={(v) => doc.setEnv3D({ sunIntensity: v })} />
        <NumberField label="Ambient Light" step={0.05} min={0} max={3} value={env.ambientIntensity} onCommit={(v) => doc.setEnv3D({ ambientIntensity: v })} />
        <NumberField label="Exposure" step={0.05} min={0.2} max={3} value={env.exposure} onCommit={(v) => doc.setEnv3D({ exposure: v })} />
        <SelectField<'none' | 'studio' | 'sky' | 'sunset' | 'night' | 'hdri'>
          label="IBL Reflections"
          value={env.iblPreset ?? 'sky'}
          options={[
            { value: 'sky', label: 'Procedural Sky Reflections' },
            { value: 'studio', label: 'Studio Softbox IBL' },
            { value: 'sunset', label: 'Golden Sunset IBL' },
            { value: 'night', label: 'Night Sky IBL' },
            { value: 'hdri', label: 'Custom .HDR File' },
            { value: 'none', label: 'Off' },
          ]}
          onChange={(v) => doc.setEnv3D({ iblPreset: v }, 'Change IBL reflections')}
        />
        {env.iblPreset === 'hdri' && (
          <TextField label=".HDR asset path" value={env.hdriAsset ?? ''} onCommit={(v) => doc.setEnv3D({ hdriAsset: v.trim() || undefined })} />
        )}
        <NumberField label="Reflection Intensity" step={0.1} min={0} max={3} value={env.iblIntensity ?? 0.85} onCommit={(v) => doc.setEnv3D({ iblIntensity: v })} />
      </fieldset>

      {/* Realism: the scene-wide half of docs/realism.md */}
      {(() => {
        const ao = resolveAmbientOcclusion3D(env.ambientOcclusion);
        const fog = resolveVolumetricFog3D(env.volumetricFog);
        const patchAo = (p: Partial<typeof ao>) => doc.setEnv3D({ ambientOcclusion: { ...ao, ...p } }, 'Edit ambient occlusion');
        const patchFog = (p: Partial<typeof fog>) => doc.setEnv3D({ volumetricFog: { ...fog, ...p } }, 'Edit volumetric fog');
        const rain = resolveRain3D(env.rain);
        const patchRain = (p: Partial<typeof rain>) => doc.setEnv3D({ rain: { ...rain, ...p } }, 'Edit rain');
        const on = ao.enabled || fog.enabled || rain.enabled;
        return (
          <details className="tw-card" data-testid="insp-realism3d" open={on}>
            <summary>
              <span>Realism</span>
              <span className={`tw-chip${on ? ' on' : ''}`}>{on ? 'ON' : 'Off'}</span>
            </summary>
            <div className="tw-card-body">
              <button
                className="primary small"
                data-testid="btn-realistic"
                title="Turn on soft shadows, ambient occlusion, volumetric fog, bloom and ACES (and reflections and caustics, if the scene has water). One undo step."
                onClick={() => doc.setEnv3D(realisticEnvironment3D(env), 'Make the scene realistic')}
              >
                Make it realistic
              </button>
              <SelectField<ToneMapping3D>
                label="Tone mapping"
                value={env.toneMapping ?? 'aces'}
                options={[
                  { value: 'aces', label: 'ACES Filmic' },
                  { value: 'agx', label: 'AgX (softer highlights)' },
                  { value: 'neutral', label: 'Neutral (true colours)' },
                  { value: 'none', label: 'Off (clips)' },
                ]}
                onChange={(v) => doc.setEnv3D({ toneMapping: v }, 'Change tone mapping')}
              />
              <NumberField label="Shadow softness (1 crisp - 5 soft)" step={0.5} min={0} max={12} value={env.shadowSoftness ?? 1} onCommit={(v) => doc.setEnv3D({ shadowSoftness: v }, 'Set shadow softness')} />
              <CheckField label="Ambient occlusion (darken gaps)" value={ao.enabled} onChange={(v) => patchAo({ enabled: v })} />
              {ao.enabled && (
                <div className="insp-grid pair">
                  <NumberField label="AO strength" step={0.1} min={0} max={2} value={ao.intensity} onCommit={(v) => patchAo({ intensity: v })} />
                  <NumberField label="AO radius (m)" step={0.1} min={0.05} max={5} value={ao.radius} onCommit={(v) => patchAo({ radius: v })} />
                </div>
              )}
              <CheckField label="Volumetric fog (sun shafts)" value={fog.enabled} onChange={(v) => patchFog({ enabled: v })} />
              {fog.enabled && (
                <div className="insp-grid pair">
                  <NumberField label="Density" step={0.005} min={0} max={1} value={fog.density} onCommit={(v) => patchFog({ density: v })} />
                  <NumberField label="Thins with height" step={0.02} min={0} max={2} value={fog.heightFalloff} onCommit={(v) => patchFog({ heightFalloff: v })} />
                  <NumberField label="Sun glow" step={0.1} min={0} max={4} value={fog.sunScatter} onCommit={(v) => patchFog({ sunScatter: v })} />
                  <NumberField label="Drifting clumps" step={0.05} min={0} max={1} value={fog.noise} onCommit={(v) => patchFog({ noise: v })} />
                </div>
              )}
              <CheckField label="Rain" value={rain.enabled} onChange={(v) => patchRain({ enabled: v })} />
              {rain.enabled && (
                <div className="insp-grid pair">
                  <NumberField label="Drops" step={500} min={50} max={12000} value={rain.drops} onCommit={(v) => patchRain({ drops: Math.round(v) })} />
                  <NumberField label="Speed (m/s)" step={1} min={2} max={60} value={rain.speed} onCommit={(v) => patchRain({ speed: v })} />
                  <NumberField label="Wind (m/s)" step={1} min={-30} max={30} value={rain.wind} onCommit={(v) => patchRain({ wind: v })} />
                  <NumberField label="Dry around the camera (m)" step={0.2} min={0} max={20} value={rain.nearest} onCommit={(v) => patchRain({ nearest: v })} />
                </div>
              )}
            </div>
          </details>
        );
      })()}

      {/* Post-Processing Pipeline (Collapsible Card) */}
      {(() => {
        const pp = defaultPostProcess3D(env.postProcess);
        const patchPP = (p: Partial<typeof pp>) => doc.setEnv3D({ postProcess: { ...pp, ...p } }, 'Edit post-processing');
        return (
          <details className="tw-card" data-testid="insp-postfx3d" open={pp.enabled}>
            <summary>
              <span>Post-Processing &amp; Bloom</span>
              <span className={`tw-chip${pp.enabled ? ' on' : ''}`}>{pp.enabled ? 'ON' : 'Off'}</span>
            </summary>
            <div className="tw-card-body">
              <CheckField label="Enable Post-Processing" value={pp.enabled} onChange={(v) => patchPP({ enabled: v })} />
              {pp.enabled && (
                <>
                  <CheckField label="Unreal Bloom Glow" value={pp.bloomEnabled} onChange={(v) => patchPP({ bloomEnabled: v })} />
                  <div className="insp-grid pair">
                    <NumberField label="Bloom Strength" step={0.05} min={0} max={3} value={pp.bloomStrength} onCommit={(v) => patchPP({ bloomStrength: v })} />
                    <NumberField label="Bloom Threshold" step={0.05} min={0} max={2} value={pp.bloomThreshold} onCommit={(v) => patchPP({ bloomThreshold: v })} />
                    <NumberField label="Vignette" step={0.05} min={0} max={1} value={pp.vignette} onCommit={(v) => patchPP({ vignette: v })} />
                    <NumberField label="Saturation" step={0.05} min={0} max={2} value={pp.saturation} onCommit={(v) => patchPP({ saturation: v })} />
                    <NumberField label="Contrast" step={0.05} min={0.5} max={2} value={pp.contrast} onCommit={(v) => patchPP({ contrast: v })} />
                    <NumberField label="Chromatic" step={0.001} min={0} max={0.02} value={pp.chromaticAberration} onCommit={(v) => patchPP({ chromaticAberration: v })} />
                  </div>
                </>
              )}
            </div>
          </details>
        );
      })()}

      {/* Smooth 3D Sculptable Terrain & Animated Water (Collapsible Card) */}
      {(() => {
        const ter = defaultTerrain3D(env.terrain);
        const wat = defaultWater3D(env.water);
        const patchTer = (p: Partial<typeof ter>) => doc.setEnv3D({ terrain: { ...ter, ...p } }, 'Edit 3D terrain');
        const patchWat = (p: Partial<typeof wat>) => doc.setEnv3D({ water: { ...wat, ...p } }, 'Edit 3D water');
        const activeLabel = [ter.enabled && 'Terrain', wat.enabled && 'Water'].filter(Boolean).join(' + ') || 'Off';
        return (
          <details className="tw-card" data-testid="insp-terrain3d" open={ter.enabled || wat.enabled}>
            <summary>
              <span>3D Terrain &amp; Water</span>
              <span className={`tw-chip${ter.enabled || wat.enabled ? ' on' : ''}`}>{activeLabel}</span>
            </summary>
            <div className="tw-card-body">
              <CheckField label="Enable Smooth 3D Terrain (use Terrain tool in toolbar)" value={ter.enabled} onChange={(v) => patchTer({ enabled: v })} />
              {ter.enabled && (
                <>
                  <div className="insp-grid pair">
                    <NumberField label="Width (m)" step={4} min={8} max={256} value={ter.width} onCommit={(v) => patchTer({ width: v })} />
                    <NumberField label="Depth (m)" step={4} min={8} max={256} value={ter.depth} onCommit={(v) => patchTer({ depth: v })} />
                    <NumberField label="Resolution" step={8} min={8} max={128} value={ter.segments} onCommit={(v) => patchTer({ segments: Math.round(v), heights: undefined })} />
                    <NumberField label="Height Scale" step={1} min={1} max={40} value={ter.heightScale} onCommit={(v) => patchTer({ heightScale: v })} />
                    <SelectField<Surface3DKind> label="Ground surface" value={ter.surface ?? 'none'} options={SURFACES} onChange={(v) => patchTer({ surface: v })} />
                    <NumberField label="Surface relief" step={0.05} min={0} max={2} value={ter.surfaceBump ?? 0.6} onCommit={(v) => patchTer({ surfaceBump: v })} />
                  </div>
                  <div data-testid="insp-terrain-brush" className="face3d-sliders">
                    <label className="face3d-row">
                      <span>Brush size (m)</span>
                      <output>{terrainBrush.radius.toFixed(1)}m</output>
                      <input
                        data-testid="insp-terrain-brush-radius"
                        type="range"
                        min={0.5}
                        max={20}
                        step={0.5}
                        value={terrainBrush.radius}
                        onChange={(ev) => store.setTerrainBrush({ radius: Number(ev.target.value) })}
                      />
                    </label>
                    <label className="face3d-row">
                      <span>Brush strength</span>
                      <output>{terrainBrush.strength.toFixed(2)}</output>
                      <input
                        data-testid="insp-terrain-brush-strength"
                        type="range"
                        min={0.05}
                        max={2}
                        step={0.05}
                        value={terrainBrush.strength}
                        onChange={(ev) => store.setTerrainBrush({ strength: Number(ev.target.value) })}
                      />
                    </label>
                  </div>
                </>
              )}
              <CheckField label="Enable Animated 3D Water Plane" value={wat.enabled} onChange={(v) => patchWat({ enabled: v })} />
              {wat.enabled && (
                <div className="insp-grid pair">
                  <NumberField label="Water Level Y" step={0.1} min={-20} max={40} value={wat.levelY} onCommit={(v) => patchWat({ levelY: v })} />
                  <NumberField label="Wave Height" step={0.05} min={0} max={1.5} value={wat.waveHeight} onCommit={(v) => patchWat({ waveHeight: v })} />
                  <CheckField label="Reflections (draws the scene twice)" value={wat.reflections ?? false} onChange={(v) => patchWat({ reflections: v })} />
                  <CheckField label="Caustics (rippling light below)" value={wat.caustics ?? false} onChange={(v) => patchWat({ caustics: v })} />
                </div>
              )}
            </div>
          </details>
        );
      })()}

      {/* 3D Performance & Optimization (Collapsible Card) */}
      <details className="tw-card" data-testid="insp-opt3d">
        <summary>
          <span>Performance &amp; LOD Optimization</span>
          <span className="tw-chip on">{opt.preset.charAt(0).toUpperCase() + opt.preset.slice(1)}</span>
        </summary>
        <div className="tw-card-body">
          <div className="insp-preset-grid" style={{ marginBottom: 6 }}>
            {(['ultra', 'balanced', 'performance', 'potato'] as const).map((p) => (
              <button
                key={p}
                className={opt.preset === p ? 'primary small' : 'small'}
                onClick={() => applyPreset(p)}
                title={`Apply ${p} 3D performance preset`}
              >
                {p.charAt(0).toUpperCase() + p.slice(1)}
              </button>
            ))}
          </div>

          <label className="field">
            <span>
              Global Face Count Quality: <strong>{Math.round(opt.globalMeshQuality * 100)}%</strong>
            </span>
            <input
              data-testid="opt-global-quality"
              type="range"
              min={0.15}
              max={1}
              step={0.05}
              value={opt.globalMeshQuality}
              onChange={(e) => patchOpt({ globalMeshQuality: Number(e.target.value) }, 'Set global face quality')}
            />
          </label>

          <CheckField
            label="Frustum Culling (skip off-screen objects)"
            value={opt.frustumCulling}
            onChange={(v) => patchOpt({ frustumCulling: v }, 'Toggle frustum culling')}
          />
          <CheckField
            label="Occlusion Culling (skip hidden behind walls)"
            value={opt.occlusionCulling}
            onChange={(v) => patchOpt({ occlusionCulling: v }, 'Toggle occlusion culling')}
          />
          <CheckField
            label="Distance LOD (fewer triangles far away)"
            value={opt.lodEnabled}
            onChange={(v) => patchOpt({ lodEnabled: v }, 'Toggle distance LOD')}
          />

          {opt.lodEnabled && (
            <>
              <div className="insp-grid pair">
                <NumberField
                  label="Medium LOD (m)"
                  step={2}
                  min={2}
                  max={200}
                  value={opt.lodMediumDistance}
                  onCommit={(v) => patchOpt({ lodMediumDistance: v }, 'Set medium LOD distance')}
                />
                <NumberField
                  label="Low LOD (m)"
                  step={2}
                  min={4}
                  max={400}
                  value={opt.lodLowDistance}
                  onCommit={(v) => patchOpt({ lodLowDistance: v }, 'Set low LOD distance')}
                />
              </div>
              <NumberField
                label="LOD Detail Bias"
                step={0.1}
                min={0.2}
                max={4}
                value={opt.lodBias}
                onCommit={(v) => patchOpt({ lodBias: v }, 'Set LOD bias')}
              />
            </>
          )}

          <NumberField
            label="Max Draw Distance (m, 0 = unlimited)"
            step={5}
            min={0}
            max={500}
            value={opt.maxDrawDistance}
            onCommit={(v) => patchOpt({ maxDrawDistance: v }, 'Set max draw distance')}
          />
          <div className="insp-grid pair">
            <NumberField
              label="World Chunk Size"
              step={2}
              min={4}
              max={32}
              value={opt.chunkSize}
              onCommit={(v) => patchOpt({ chunkSize: Math.round(v) }, 'Set chunk size')}
            />
            <NumberField
              label="Pixel Ratio Cap"
              step={0.25}
              min={0.5}
              max={2}
              value={opt.pixelRatioCap}
              onCommit={(v) => patchOpt({ pixelRatioCap: v }, 'Set pixel ratio cap')}
            />
          </div>
          <SelectField<number>
            label="Shadow Map Resolution"
            value={opt.shadowMapSize}
            options={[
              { value: 512, label: '512 (Fastest)' },
              { value: 1024, label: '1024 (Balanced)' },
              { value: 2048, label: '2048 (Sharp)' },
            ]}
            onChange={(v) => patchOpt({ shadowMapSize: Number(v) }, 'Set shadow resolution')}
          />
        </div>
      </details>
    </>
  );
}
