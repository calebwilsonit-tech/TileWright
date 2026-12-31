import { C3D, FACING_NAMES, GRAVITY_DIRS, GRAVITY_NAMES, type Animator, type EntityData, type GravityDir, type RegionData } from '@tilewright/runtime';
import { Icon } from '../components/Icons';
import { behaviorList } from '@tilewright/behaviors';
import { CollisionLayerFields } from './CollisionLayers';
import { MissingPluginData } from './MissingPluginData';
import { applySprite, setLocomotionClips, setPlainClip } from '../studio/apply';
import { BehaviorsSection } from './BehaviorsSection';
import { PluginComponentsSection } from './PluginComponents';
import { QuickActionsSection } from './LogicEditors';
import { AttachSection } from './AttachSection';
import { SoundField } from './SoundField';
import { PrefabBanner, WiresSection } from './LogicSections';
import { Inspector3DSection, SceneEnvironment3DSection } from './Inspector3DSection';
import { studio, useStudio } from '../studio/store';
import { useApp, store } from '../app/store';
import { copySelection, deleteSelection, pasteClipboard, rotateSelection } from '../app/commands';
import { CheckField, NumberField, SelectField, TextField, hexToNumber, numberToHex } from './fields';

type Rec = Record<string, unknown>;

const FACING_OPTIONS = FACING_NAMES.map((n, i) => ({ value: i, label: n }));
const SHAPES = [
  { value: 'box', label: 'Box' },
  { value: 'diamond', label: 'Flat diamond' },
];
const KNOWN = new Set(['transform', 'sprite', 'collider', 'playerController', 'body', 'animator', 'meta', 'signals', 'transform3d', 'mesh3d', 'face3d', 'light3d', 'camera3d', 'particles3d', 'body3d', 'vehicle3d', 'dirt3d']);
const isHidden = (k: string): boolean => KNOWN.has(k) || k.startsWith('state:') || behaviorList().some((b) => b.id === k);

function comp<T extends Rec>(e: EntityData, name: string): T | undefined {
  return e.components[name] as T | undefined;
}

/** Pick a drawn sprite for the object and the animations it uses. */
function SpriteAssetFields({ e, edit }: { e: EntityData; edit: (label: string, fn: (x: EntityData) => void) => void }) {
  const names = useStudio((s) => s.names);
  useStudio((s) => s.assetsVersion);
  const sprite = e.components.sprite as { asset?: string; byGravity?: Record<string, string> } | undefined;
  const byGravity = sprite?.byGravity;
  const asset = sprite?.asset ?? '';
  const data = asset ? studio.assets.get(asset) : undefined;
  const anim = e.components.animator as Animator | undefined;
  const clipNames = data?.clips.map((c) => c.name) ?? [];
  const clipOptions = (withNone: boolean): { value: string; label: string }[] => [
    ...(withNone ? [{ value: '', label: '(none)' }] : []),
    ...clipNames.map((n) => ({ value: n, label: n })),
  ];
  const states = anim?.controller?.states;
  return (
    <details className="tw-card" open data-testid="insp-sprite">
      <summary>
        <span>Drawn sprite</span>
        {asset && !data ? <span className="warn-text" style={{ marginLeft: 'auto', fontSize: 11 }}>Missing</span> : asset ? <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted)' }}>{asset}</span> : null}
      </summary>
      <div className="tw-card-body" role="group" aria-label="Drawn sprite">
      <SelectField<string>
        testId="insp-sprite-asset"
        label="Sprite"
        value={asset}
        options={[{ value: '', label: '(none: simple shape)' }, ...names.map((n) => ({ value: n, label: n }))]}
        onChange={(v) => edit(v ? 'Use sprite' : 'Clear sprite', (x) => applySprite(x, v ? studio.assets.get(v) : undefined))}
      />
      {asset && !data && <p className="warn-text">This sprite is not in the project any more. Pick another.</p>}
      {data && clipNames.length === 0 && <p className="hint">This sprite has no animations yet; it shows its first frame. Add animations in the Sprite studio.</p>}
      {data && clipNames.length > 0 && states && (
        <>
          <SelectField<string> testId="insp-clip-idle" label="Standing" value={states.idle?.clip ?? ''} options={clipOptions(false)} onChange={(v) => edit('Change animation', (x) => setLocomotionClips(x, data, { idle: v, walk: states.walk?.clip ?? v, air: states.air?.clip ?? '' }))} />
          <SelectField<string> testId="insp-clip-walk" label="Walking" value={states.walk?.clip ?? ''} options={clipOptions(false)} onChange={(v) => edit('Change animation', (x) => setLocomotionClips(x, data, { idle: states.idle?.clip ?? v, walk: v, air: states.air?.clip ?? '' }))} />
          <SelectField<string> testId="insp-clip-air" label="In the air" value={states.air?.clip ?? ''} options={clipOptions(true)} onChange={(v) => edit('Change animation', (x) => setLocomotionClips(x, data, { idle: states.idle?.clip ?? '', walk: states.walk?.clip ?? '', air: v }))} />
          <p className="hint">Switches by itself: walking while moving, the air animation while jumping or falling.</p>
        </>
      )}
      {data && clipNames.length > 0 && !states && (
        <SelectField<string> testId="insp-clip" label="Plays" value={anim?.clip ?? ''} options={clipOptions(false)} onChange={(v) => edit('Change animation', (x) => setPlainClip(x, data, v))} />
      )}
      {sprite && (
        <details data-testid="insp-by-gravity">
          <summary>A picture for each way gravity pulls</summary>
          <p className="hint">Without one, the sprite above is turned so its head points up whichever way gravity pulls this object. Choose a drawing of its own for a direction (a character that is drawn clinging to the wall, say) and that one is used, upright.</p>
          {GRAVITY_DIRS.filter((d) => d !== '-z').map((d) => (
            <SelectField<string>
              key={d}
              testId={`insp-gravity-sprite-${d}`}
              label={GRAVITY_NAMES[d]}
              value={byGravity?.[d] ?? ''}
              options={[{ value: '', label: '(turn the sprite above)' }, ...names.map((n) => ({ value: n, label: n }))]}
              onChange={(v) =>
                edit('Choose a picture for a gravity', (x) => {
                  const s = x.components.sprite as { byGravity?: Record<string, string> };
                  const next = { ...(s.byGravity ?? {}) };
                  if (v) next[d] = v;
                  else delete next[d];
                  if (Object.keys(next).length > 0) s.byGravity = next;
                  else delete s.byGravity;
                })
              }
            />
          ))}
        </details>
      )}
      <div className="row">
        <button
          onClick={() => {
            store.set({ workspace: 'sprites' });
            if (data) studio.openSprite(data.name);
          }}
        >
          {data ? 'Edit in Sprite studio' : 'Open Sprite studio'}
        </button>
      </div>
      </div>
    </details>
  );
}
function EntityInspector({ ids }: { ids: string[] }) {
  const is3D = useApp((s) => s.renderMode === '3d');
  const doc = store.doc!;
  const ents = ids.map((id) => doc.getEntity(id)).filter((e): e is EntityData => !!e);
  if (ents.length === 0) return <p className="hint">Nothing selected.</p>;

  if (ents.length > 1) {
    return (
      <div data-testid="inspector-multi">
        <h3>{ents.length} objects selected</h3>
        <div className="row">
          <button onClick={rotateSelection}>Rotate</button>
          <button onClick={() => { copySelection(); pasteClipboard(); }}>Duplicate</button>
          <button onClick={deleteSelection}>Delete</button>
        </div>
        <ul className="plain">
          {ents.map((e) => (
            <li key={e.id} title={e.name} tabIndex={0} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</li>
          ))}
        </ul>
      </div>
    );
  }

  const e = ents[0]!;
  const t = comp<{ x: number; y: number; h: number; facing: number }>(e, 'transform');
  const s = comp<{ shape: string; color: number; w: number; d: number; height: number; visible: boolean }>(e, 'sprite');
  const c = comp<{ w: number; d: number; height: number; solid: boolean; trigger: boolean; layer?: number; mask?: number }>(e, 'collider');
  const pc = comp<{ speed: number; runMultiplier: number; jumpSpeed: number }>(e, 'playerController');
  const edit = (label: string, fn: (x: EntityData) => void): void => doc.updateEntities([e.id], label, fn);
  const setC = (name: string, key: string, value: unknown, label: string): void =>
    edit(label, (x) => {
      (x.components[name] as Rec)[key] = value;
    });

  const hasTransform3D = Boolean(e.components[C3D.Transform3D]);
  const show2DPosition = Boolean(t) && (!is3D || !hasTransform3D);

  return (
    <div data-testid="inspector-entity">
      <h3 className="tw-btn-icon" title={e.name} tabIndex={0} style={{ textTransform: 'none', letterSpacing: 0, fontSize: 14, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        <Icon name={e.tags.includes('player') || e.components.mocapAvatar ? 'person' : 'cube'} size={15} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{e.name}</span>
      </h3>
      <PrefabBanner entity={e} />
      <TextField testId="insp-name" label="Name" value={e.name} onCommit={(v) => edit('Rename object', (x) => (x.name = v.trim() || x.name))} />
      <TextField label="Tags (comma separated)" value={e.tags.join(', ')} onCommit={(v) => edit('Change tags', (x) => (x.tags = v.split(',').map((q) => q.trim()).filter(Boolean)))} />
      {show2DPosition && t && (
        <details className="tw-card" open data-testid="insp-position-2d">
          <summary><span>Position</span></summary>
          <div className="tw-card-body" role="group" aria-label="Position">
            <NumberField testId="insp-x" label="X" step={0.5} value={t.x} onCommit={(v) => setC('transform', 'x', v, 'Move object')} />
            <NumberField testId="insp-y" label="Y" step={0.5} value={t.y} onCommit={(v) => setC('transform', 'y', v, 'Move object')} />
            <NumberField testId="insp-h" label="Height" step={0.5} value={t.h} onCommit={(v) => setC('transform', 'h', v, 'Change height')} />
            <SelectField label="Facing" value={t.facing} options={FACING_OPTIONS} onChange={(v) => setC('transform', 'facing', v, 'Turn object')} />
          </div>
        </details>
      )}
      {s && (
        <details className="tw-card" open data-testid="insp-look-2d">
          <summary><span>Look</span></summary>
          <div className="tw-card-body" role="group" aria-label="Look">
            <SelectField label="Shape" value={s.shape} options={SHAPES} onChange={(v) => setC('sprite', 'shape', v, 'Change shape')} />
            <label className="field">
              <span>Colour</span>
              <input type="color" data-testid="insp-color" value={numberToHex(s.color)} onChange={(ev) => setC('sprite', 'color', hexToNumber(ev.target.value), 'Change colour')} />
            </label>
            <NumberField label="Width" step={0.1} min={0.1} value={s.w} onCommit={(v) => setC('sprite', 'w', v, 'Resize object')} />
            <NumberField label="Depth" step={0.1} min={0.1} value={s.d} onCommit={(v) => setC('sprite', 'd', v, 'Resize object')} />
            <NumberField label="Height" step={0.1} min={0.05} value={s.height} onCommit={(v) => setC('sprite', 'height', v, 'Resize object')} />
            <CheckField label="Visible" value={s.visible} onChange={(v) => setC('sprite', 'visible', v, 'Toggle visible')} />
          </div>
        </details>
      )}
      {s && <SpriteAssetFields e={e} edit={edit} />}
      {c && (
        <details className="tw-card" open data-testid="insp-collision-2d">
          <summary><span>Collision</span></summary>
          <div className="tw-card-body" role="group" aria-label="Collision">
            <CheckField label="Solid (blocks walking)" value={c.solid} onChange={(v) => setC('collider', 'solid', v, 'Toggle solid')} />
            <CheckField label="Trigger area" value={c.trigger} onChange={(v) => setC('collider', 'trigger', v, 'Toggle trigger')} />
            <NumberField label="Width" step={0.1} min={0.1} value={c.w} onCommit={(v) => setC('collider', 'w', v, 'Resize collider')} />
            <NumberField label="Depth" step={0.1} min={0.1} value={c.d} onCommit={(v) => setC('collider', 'd', v, 'Resize collider')} />
            <NumberField label="Height" step={0.1} min={0.1} value={c.height} onCommit={(v) => setC('collider', 'height', v, 'Resize collider')} />
            <CollisionLayerFields layer={c.layer ?? 1} mask={c.mask ?? 65535} onLayer={(v) => setC('collider', 'layer', v, 'Change collision layer')} onMask={(v) => setC('collider', 'mask', v, 'Change what it meets')} />
          </div>
        </details>
      )}
      {pc && (
        <details className="tw-card" open data-testid="insp-player-2d">
          <summary><span>Player controller</span></summary>
          <div className="tw-card-body" role="group" aria-label="Player controller">
            <NumberField testId="insp-speed" label="Walk speed" step={0.5} min={0.5} max={20} value={pc.speed} onCommit={(v) => setC('playerController', 'speed', v, 'Change speed')} />
            <NumberField label="Run multiplier" step={0.1} min={1} max={4} value={pc.runMultiplier} onCommit={(v) => setC('playerController', 'runMultiplier', v, 'Change run speed')} />
            <NumberField label="Jump speed (0 = no jump)" step={0.5} min={0} max={30} value={pc.jumpSpeed} onCommit={(v) => setC('playerController', 'jumpSpeed', v, 'Change jump')} />
          </div>
        </details>
      )}
      {is3D && <Inspector3DSection entity={e} edit={edit} />}
      <BehaviorsSection entity={e} edit={edit} />
      <PluginComponentsSection entity={e} edit={edit} />
      <AttachSection entity={e} />
      <QuickActionsSection entity={e} />
      <WiresSection entityId={e.id} />
      <MissingPluginData entity={e} hidden={isHidden} />
      <div className="row">
        <button onClick={rotateSelection}>Rotate</button>
        <button onClick={() => { copySelection(); pasteClipboard(); }}>Duplicate</button>
        <button data-testid="insp-delete" onClick={deleteSelection}>Delete</button>
      </div>
    </div>
  );
}

function RegionInspector({ id }: { id: string }) {
  const doc = store.doc!;
  const r = doc.regions.find((x) => x.id === id);
  if (!r) return <p className="hint">Region not found.</p>;
  const edit = (label: string, fn: (x: RegionData) => void): void => doc.updateRegion(id, label, fn);
  return (
    <div data-testid="inspector-region">
      <h3 title={r.name} tabIndex={0}>Region: {r.name}</h3>
      <TextField label="Name" value={r.name} onCommit={(v) => edit('Rename region', (x) => (x.name = v.trim() || x.name))} />
      <details className="tw-card" open>
        <summary><span>Area (cells)</span></summary>
        <div className="tw-card-body" role="group" aria-label="Area (cells)">
          <NumberField label="X" value={r.x} onCommit={(v) => edit('Move region', (x) => (x.x = Math.round(v)))} />
          <NumberField label="Y" value={r.y} onCommit={(v) => edit('Move region', (x) => (x.y = Math.round(v)))} />
          <NumberField label="Width" min={1} value={r.w} onCommit={(v) => edit('Resize region', (x) => (x.w = Math.max(1, Math.round(v))))} />
          <NumberField label="Height" min={1} value={r.h} onCommit={(v) => edit('Resize region', (x) => (x.h = Math.max(1, Math.round(v))))} />
        </div>
      </details>
      <CheckField testId="reg-camera" label="Keep the camera inside this room" value={r.cameraBounds} onChange={(v) => edit('Toggle camera bounds', (x) => (x.cameraBounds = v))} />
      <SoundField label="Music (a file in Assets -> Sounds, optional)" testId="region-music" value={r.music} onCommit={(v) => edit('Set music', (x) => (x.music = v.trim()))} />
      <label className="field">
        <span>Darkness {Math.round(r.darkness * 100)}%</span>
        <input data-testid="insp-darkness" type="range" min={0} max={1} step={0.05} value={r.darkness} onChange={(e) => edit('Set darkness', (x) => (x.darkness = Number(e.target.value)))} />
      </label>
      <CheckField label="Bosses here only act while the player is inside" value={r.bossActive} onChange={(v) => edit('Toggle boss area', (x) => (x.bossActive = v))} />
      <div className="row">
        <button onClick={deleteSelection}>Delete region</button>
      </div>
    </div>
  );
}

function SceneInspector() {
  const is3D = useApp((s) => s.renderMode === '3d');
  const doc = store.doc!;
  const project = store.state.project;
  const resize = (w: number, h: number): void => {
    if (w !== doc.map.width || h !== doc.map.height) doc.resizeMap(w, h);
  };
  const mapControls2D = (
    <>
      <details className="tw-card" open data-testid="scene-map-size-2d">
        <summary><span>Map size (cells)</span></summary>
        <div className="tw-card-body" role="group" aria-label="Map size (cells)">
          <NumberField testId="scene-w" label="Width" min={4} max={256} value={doc.map.width} onCommit={(v) => resize(Math.round(v), doc.map.height)} />
          <NumberField testId="scene-h" label="Height" min={4} max={256} value={doc.map.height} onCommit={(v) => resize(doc.map.width, Math.round(v))} />
          <p className="hint">Growing the map adds grass; shrinking keeps the top-left part. Undo brings it back.</p>
        </div>
      </details>
      <SelectField<GravityDir>
        testId="scene-gravity"
        label="Gravity pulls"
        value={doc.gravity}
        options={GRAVITY_DIRS.map((d) => ({ value: d, label: GRAVITY_NAMES[d] }))}
        onChange={(v) => doc.setGravity(v)}
      />
      {project?.project.compat?.blockPhysics && (
        <NumberField
          testId="scene-gravity-turn"
          label={project.project.compat.timedGravity ? 'Gravity takes this long to turn (seconds, 0 = at once)' : 'Gravity takes this long to turn (seconds; this project turns it at once unless you set a time)'}
          min={0}
          max={5}
          step={0.05}
          value={doc.gravityTurn ?? (project.project.compat.timedGravity ? 0.25 : 0)}
          onCommit={(v) => doc.setGravityTurn(v)}
        />
      )}
      <p className="hint">{project?.project.compat?.blockPhysics ? 'Any object can have its own gravity (its Body settings). A switch or a rule can turn it while the game runs.' : 'Gravity in any direction needs "Bodies collide with every block" in Project settings -> Compatibility; this project plays with the older physics, where it always points down.'}</p>
      <details className="tw-card" open data-testid="scene-blocks-rules">
        <summary><span>Blocks while playing</span></summary>
        <div className="tw-card-body" role="group" aria-label="Blocks while playing">
          <CheckField testId="scene-blocks-runtime" label="The game may place and break blocks (a builder, a digging game)" value={doc.blockRules.runtime} onChange={(v) => doc.setBlockRules({ ...doc.blockRules, runtime: v })} />
          {doc.blockRules.runtime && <NumberField testId="scene-blocks-limit" label="Most edits one run may make" min={1} max={100000} value={doc.blockRules.limit} onCommit={(v) => doc.setBlockRules({ ...doc.blockRules, limit: Math.round(v) })} />}
          <p className="hint">Off, nothing changes the blocks while the game runs. On, Quick Actions "Place a block" and "Break a block" and the scripts' setBlock and breakBlock work, up to the limit; what they did is saved with the game.</p>
        </div>
      </details>
    </>
  );
  return (
    <div data-testid="inspector-scene">
      <h3>Scene</h3>
      <TextField label="Scene name" value={doc.name} onCommit={(v) => doc.rename(v.trim() || doc.name)} />
      {is3D ? (
        <SceneEnvironment3DSection />
      ) : (
        mapControls2D
      )}
      <p className="hint">
        {doc.entities.length} object{doc.entities.length === 1 ? '' : 's'}, {doc.regions.length} region{doc.regions.length === 1 ? '' : 's'}. Project: {project?.project.name}
      </p>
      <button className="small" data-testid="btn-project-settings" onClick={() => document.dispatchEvent(new CustomEvent('tw:project-settings'))} title="The game's name, title screen and controls">
        Project settings…
      </button>
    </div>
  );
}

export function InspectorPanel() {
  const selection = useApp((s) => s.selection);
  const region = useApp((s) => s.selectedRegion);
  useApp((s) => s.docVersion);
  if (!store.doc) return null;
  return (
    <div className="panel inspector" data-testid="inspector">
      {selection.length > 0 ? <EntityInspector ids={selection} /> : region ? <RegionInspector id={region} /> : <SceneInspector />}
    </div>
  );
}
