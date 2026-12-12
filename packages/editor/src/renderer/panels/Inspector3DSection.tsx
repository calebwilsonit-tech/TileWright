import {
  AVATAR_PRESETS,
  C3D,
  OPTIMIZATION_PRESETS,
  defaultEnvironment3D,
  defaultOptimization3D,
  makeCamera3D,
  makeHumanoidAppearance,
  makeLight3D,
  makeMaterial3D,
  makeMesh3D,
  makeMeshLod,
  makeParticles3D,
  makeTransform3D,
  type Camera3D,
  type Camera3DFollowMode,
  type EntityData,
  type HairStyle3D,
  type Light3D,
  type Light3DKind,
  type Mesh3D,
  type Mesh3DShape,
  type Optimization3D,
  type OptimizationPreset,
  type Particles3D,
  type Transform3D,
} from '@tilewright/runtime';
import { store, useApp } from '../app/store';
import { CheckField, NumberField, SelectField, TextField, hexToNumber, numberToHex } from './fields';

const MESH_SHAPES: { value: Mesh3DShape; label: string }[] = [
  { value: 'humanoid', label: 'Articulated Humanoid (Mocap Ready)' },
  { value: 'gltf', label: '3D Model (.glb / .gltf / .vrm)' },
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
  { value: 'thirdPerson', label: 'Third-Person Follow' },
  { value: 'firstPerson', label: 'First-Person' },
  { value: 'isometric', label: '3D Isometric Follow' },
  { value: 'fixed', label: 'Fixed Camera' },
  { value: 'orbit', label: 'Orbit' },
];

export function Inspector3DSection({
  entity,
  edit,
}: {
  entity: EntityData;
  edit: (label: string, fn: (x: EntityData) => void) => void;
}) {
  const models3d = useApp((s) => s.models3d);
  const t3 = entity.components[C3D.Transform3D] as Transform3D | undefined;
  const mesh = entity.components[C3D.Mesh3D] as Mesh3D | undefined;
  const light = entity.components[C3D.Light3D] as Light3D | undefined;
  const cam = entity.components[C3D.Camera3D] as Camera3D | undefined;
  const particles = entity.components[C3D.Particles3D] as Particles3D | undefined;

  const ensureT3 = (x: EntityData): Transform3D => {
    if (!x.components[C3D.Transform3D]) x.components[C3D.Transform3D] = makeTransform3D();
    return x.components[C3D.Transform3D] as Transform3D;
  };

  const ensureMesh = (x: EntityData): Mesh3D => {
    if (!x.components[C3D.Mesh3D]) x.components[C3D.Mesh3D] = makeMesh3D();
    return x.components[C3D.Mesh3D] as Mesh3D;
  };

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
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
              <NumberField label="X" step={0.25} value={t3.x} onCommit={(v) => edit('Move 3D X', (x) => (ensureT3(x).x = v))} />
              <NumberField label="Y" step={0.25} value={t3.y} onCommit={(v) => edit('Move 3D Y', (x) => (ensureT3(x).y = v))} />
              <NumberField label="Z" step={0.25} value={t3.z} onCommit={(v) => edit('Move 3D Z', (x) => (ensureT3(x).z = v))} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
              <NumberField label="Rot X°" step={5} value={t3.rx} onCommit={(v) => edit('Rotate 3D X', (x) => (ensureT3(x).rx = v))} />
              <NumberField label="Rot Y°" step={5} value={t3.ry} onCommit={(v) => edit('Rotate 3D Y', (x) => (ensureT3(x).ry = v))} />
              <NumberField label="Rot Z°" step={5} value={t3.rz} onCommit={(v) => edit('Rotate 3D Z', (x) => (ensureT3(x).rz = v))} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
              <NumberField label="Scale X" step={0.1} min={0.05} value={t3.sx} onCommit={(v) => edit('Scale 3D X', (x) => (ensureT3(x).sx = v))} />
              <NumberField label="Scale Y" step={0.1} min={0.05} value={t3.sy} onCommit={(v) => edit('Scale 3D Y', (x) => (ensureT3(x).sy = v))} />
              <NumberField label="Scale Z" step={0.1} min={0.05} value={t3.sz} onCommit={(v) => edit('Scale 3D Z', (x) => (ensureT3(x).sz = v))} />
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
                })
              }
            />
            <CheckField label="Visible" value={mesh.visible !== false} onChange={(v) => edit('Toggle 3D visible', (x) => (ensureMesh(x).visible = v))} />

            {mesh.shape === 'gltf' && (
              <>
                <SelectField<string>
                  label="3D Model (.glb/.vrm)"
                  value={mesh.modelAsset ?? ''}
                  options={[{ value: '', label: '(none — import below)' }, ...models3d.map((m) => ({ value: m, label: m.split('/').pop() || m }))]}
                  onChange={(v) => edit('Select 3D model', (x) => (ensureMesh(x).modelAsset = v))}
                />
                <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                  <button onClick={() => void importAndAssignModel()}>Import File (.GLB/.VRM)…</button>
                  <button className="primary" onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}>🌐 Online / AI Model…</button>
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
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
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
                    📸 Put Myself / Mocap Studio
                  </button>
                  <button onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}>
                    🌐 Online / AI Model…
                  </button>
                </div>
              </>
            )}

            {mesh.shape !== 'humanoid' && mesh.shape !== 'gltf' && mesh.shape !== 'empty' && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
                  <NumberField label="Width" step={0.2} min={0.05} value={mesh.w} onCommit={(v) => edit('Resize 3D W', (x) => (ensureMesh(x).w = v))} />
                  <NumberField label="Height" step={0.2} min={0.05} value={mesh.h} onCommit={(v) => edit('Resize 3D H', (x) => (ensureMesh(x).h = v))} />
                  <NumberField label="Depth" step={0.2} min={0.2} value={mesh.d} onCommit={(v) => edit('Resize 3D D', (x) => (ensureMesh(x).d = v))} />
                </div>
                {(mesh.shape === 'sphere' || mesh.shape === 'cylinder' || mesh.shape === 'capsule' || mesh.shape === 'cone' || mesh.shape === 'torus') && (
                  <NumberField label="Radius" step={0.1} min={0.05} value={mesh.radius} onCommit={(v) => edit('Resize 3D radius', (x) => (ensureMesh(x).radius = v))} />
                )}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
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
                <CheckField label="Wireframe" value={mesh.material.wireframe} onChange={(v) => edit('Toggle wireframe', (x) => (ensureMesh(x).material.wireframe = v))} />
                <CheckField label="Cast shadow" value={mesh.material.castShadow} onChange={(v) => edit('Toggle cast shadow', (x) => (ensureMesh(x).material.castShadow = v))} />
              </>
            )}

            {/* Intuitive Face Count Reduction + Per-Object LOD & Culling */}
            {mesh.shape !== 'empty' && (
              <details open data-testid="insp-mesh-optimize" style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--line, #2a3240)' }}>
                <summary style={{ fontWeight: 600, fontSize: 12.5, cursor: 'pointer' }}>
                  ⚡ Face Reduction &amp; Distance LOD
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
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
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
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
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
          <CheckField label="Cast shadow" value={light.castShadow} onChange={(v) => edit('Light shadow', (x) => ((x.components[C3D.Light3D] as Light3D).castShadow = v))} />
        </fieldset>
      )}

      {/* Camera 3D */}
      {cam && (
        <fieldset data-testid="insp-camera3d">
          <legend>Camera 3D</legend>
          <CheckField label="Active Play camera" value={cam.active} onChange={(v) => edit('Toggle camera active', (x) => ((x.components[C3D.Camera3D] as Camera3D).active = v))} />
          <SelectField<Camera3DFollowMode> label="Follow mode" value={cam.followMode} options={FOLLOW_MODES} onChange={(v) => edit('Camera follow', (x) => ((x.components[C3D.Camera3D] as Camera3D).followMode = v))} />
          <TextField label="Target tag" value={cam.targetTag} onCommit={(v) => edit('Camera target', (x) => ((x.components[C3D.Camera3D] as Camera3D).targetTag = v.trim()))} />
          <NumberField label="FOV (deg)" step={2} min={20} max={110} value={cam.fov} onCommit={(v) => edit('Camera FOV', (x) => ((x.components[C3D.Camera3D] as Camera3D).fov = v))} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
            <NumberField label="Off X" step={0.5} value={cam.offsetX} onCommit={(v) => edit('Cam off X', (x) => ((x.components[C3D.Camera3D] as Camera3D).offsetX = v))} />
            <NumberField label="Off Y" step={0.5} value={cam.offsetY} onCommit={(v) => edit('Cam off Y', (x) => ((x.components[C3D.Camera3D] as Camera3D).offsetY = v))} />
            <NumberField label="Off Z" step={0.5} value={cam.offsetZ} onCommit={(v) => edit('Cam off Z', (x) => ((x.components[C3D.Camera3D] as Camera3D).offsetZ = v))} />
          </div>
          <NumberField label="Smoothing" step={1} min={1} max={30} value={cam.smoothing} onCommit={(v) => edit('Cam smooth', (x) => ((x.components[C3D.Camera3D] as Camera3D).smoothing = v))} />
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

      {/* Quick Add 3D Component buttons */}
      {(!light || !cam || !particles) && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
          {!light && <button className="small" onClick={() => edit('Add Light 3D', (x) => (x.components[C3D.Light3D] = makeLight3D()))}>+ Light 3D</button>}
          {!cam && <button className="small" onClick={() => edit('Add Camera 3D', (x) => (x.components[C3D.Camera3D] = makeCamera3D()))}>+ Camera 3D</button>}
          {!particles && <button className="small" onClick={() => edit('Add Particles 3D', (x) => (x.components[C3D.Particles3D] = makeParticles3D()))}>+ Particles 3D</button>}
        </div>
      )}
    </>
  );
}

export function SceneEnvironment3DSection() {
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
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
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
        <NumberField label="Sun Intensity" step={0.1} min={0} max={5} value={env.sunIntensity} onCommit={(v) => doc.setEnv3D({ sunIntensity: v })} />
        <NumberField label="Ambient Light" step={0.05} min={0} max={3} value={env.ambientIntensity} onCommit={(v) => doc.setEnv3D({ ambientIntensity: v })} />
        <NumberField label="Exposure" step={0.05} min={0.2} max={3} value={env.exposure} onCommit={(v) => doc.setEnv3D({ exposure: v })} />
      </fieldset>

      <fieldset data-testid="insp-opt3d">
        <legend>⚡ 3D Performance &amp; Optimization</legend>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 4, marginBottom: 6 }}>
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
          label="Frustum Culling (skip objects outside camera view)"
          value={opt.frustumCulling}
          onChange={(v) => patchOpt({ frustumCulling: v }, 'Toggle frustum culling')}
        />
        <CheckField
          label="Occlusion Culling (skip objects hidden behind walls)"
          value={opt.occlusionCulling}
          onChange={(v) => patchOpt({ occlusionCulling: v }, 'Toggle occlusion culling')}
        />
        <CheckField
          label="Distance LOD (far objects use fewer triangles)"
          value={opt.lodEnabled}
          onChange={(v) => patchOpt({ lodEnabled: v }, 'Toggle distance LOD')}
        />

        {opt.lodEnabled && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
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
              label="LOD Detail Bias (higher = detail stays further)"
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
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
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
      </fieldset>
    </>
  );
}
