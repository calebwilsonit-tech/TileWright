import { exposeForTests } from '../project/api';
import { useEffect, useRef, useState } from 'react';
import { host, playerEntity } from '@tilewright/behaviors';
import { bindingLabel, defaultEnvironment3D, defaultTerrain3D, type RenderStats3D } from '@tilewright/runtime';
import { useApp, store, type ToolId } from '../app/store';
import { viewportRef } from '../app/commands';
import { ViewportController, getPlay } from '../viewport/controller';
import { Viewport3DController, viewport3DRef, type CameraPreset3D, type Viewport3DEditTool } from '../viewport/viewport3d';
import { Icon } from '../components/Icons';
import { prefabById } from '../tools/prefabs';
import { toolMeta } from '../tools/tools';

/** The keys of the buttons the plugins that are on added (", J attacks, Q dodges"). */
function pluginKeys(): string {
  return Object.values(host.inputActions())
    .map((a) => {
      const key = a.bindings.find((b) => b.startsWith('key:'));
      return key ? `, ${bindingLabel(key)} ${a.label.toLowerCase()}` : '';
    })
    .join('');
}

export function ViewportPanel() {
  const host2d = useRef<HTMLDivElement>(null);
  const host3d = useRef<HTMLDivElement>(null);
  const vp3dRef = useRef<Viewport3DController | null>(null);
  const mode = useApp((s) => s.mode);
  const paused = useApp((s) => s.paused);
  const logicHit = useApp((s) => s.logicHit);
  const renderMode = useApp((s) => s.renderMode);
  const gizmoMode = useApp((s) => s.gizmoMode);
  const gizmoSpace = useApp((s) => s.gizmoSpace);
  const terrainBrush = useApp((s) => s.terrainBrush);
  const tool = useApp((s) => s.tool);
  const view = useApp((s) => s.view);
  const selection = useApp((s) => s.selection);
  const projectDir = useApp((s) => s.project?.dir);
  const scenePath = useApp((s) => s.scenePath);
  useApp((s) => s.docVersion);
  const [wireframe, setWireframe] = useState(false);
  const [grid3d, setGrid3d] = useState(true);
  const [lodHeatmap, setLodHeatmap] = useState(false);
  const [freezeCull, setFreezeCull] = useState(false);
  const [showPerfHud, setShowPerfHud] = useState(false);
  const [snap3d, setSnap3d] = useState(false);
  const [showHelpers, setShowHelpers] = useState(false);
  const [showNavMesh, setShowNavMesh] = useState(false);
  const [editTool3d, setEditTool3d] = useState<Viewport3DEditTool>('gizmo');
  const [openMenu, setOpenMenu] = useState<'none' | 'view' | 'add' | 'more'>('none');
  const [perfStats, setPerfStats] = useState<RenderStats3D | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [emptyDismissed, setEmptyDismissed] = useState(false);
  const [objectiveStage, setObjectiveStage] = useState<string | null>(null);

  useEffect(() => {
    setEmptyDismissed(false);
  }, [projectDir, scenePath]);

  useEffect(() => {
    if (mode !== 'play') {
      setObjectiveStage(null);
      return;
    }
    const read = (): void => {
      const stage = getPlay()?.sim.runtime.vars.courtyard_stage;
      setObjectiveStage(typeof stage === 'string' && stage ? stage : null);
    };
    read();
    const id = window.setInterval(read, 120);
    return () => window.clearInterval(id);
  }, [mode]);

  useEffect(() => {
    if (renderMode !== '3d' || !showPerfHud) return;
    const id = window.setInterval(() => {
      if (vp3dRef.current) setPerfStats(vp3dRef.current.getStats());
    }, 250);
    return () => window.clearInterval(id);
  }, [renderMode, showPerfHud]);

  // Close floating popovers on Escape or outside click
  useEffect(() => {
    if (openMenu === 'none') return;
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('.vp3d-menu-anchor')) setOpenMenu('none');
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpenMenu('none');
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  // Mount classic 2D Iso ViewportController (also owns PlaySession so Play works identically in 2D & 3D!)
  useEffect(() => {
    const vp = new ViewportController();
    let cancelled = false;
    void vp.mount(host2d.current!).then(() => {
      if (cancelled) return;
      viewportRef.current = vp;
      exposeForTests('__viewport', vp);
      if (store.doc && vp.doc !== store.doc) vp.setDoc(store.doc);
    });
    return () => {
      cancelled = true;
      viewportRef.current = null;
      exposeForTests('__viewport', undefined);
      vp.dispose();
    };
  }, []);

  // Mount Three.js 3D ViewportController
  useEffect(() => {
    if (!host3d.current) return;
    const vp3d = new Viewport3DController();
    vp3d.mount(host3d.current);
    vp3dRef.current = vp3d;
    viewport3DRef.current = vp3d;
    exposeForTests('__viewport3d', vp3d);
    return () => {
      vp3dRef.current = null;
      if (viewport3DRef.current === vp3d) viewport3DRef.current = null;
      exposeForTests('__viewport3d', undefined);
      vp3d.dispose();
    };
  }, []);

  const setPreset = (p: CameraPreset3D): void => {
    vp3dRef.current?.setCameraPreset(p);
    setOpenMenu('none');
  };

  const quickAdd = (kind: Parameters<typeof store.add3DNode>[0]): void => {
    store.add3DNode(kind);
    setOpenMenu('none');
  };

  const quickAdd2D = (prefabId: string): void => {
    const d = store.doc;
    if (!d) return;
    const cx = Math.floor(d.map.width / 2) + 0.5;
    const cy = Math.floor(d.map.height / 2) + 0.5;
    const h = d.map.inBounds(Math.floor(cx), Math.floor(cy)) ? d.map.topHeight(Math.floor(cx), Math.floor(cy)) : 0;
    const prefab = prefabById(prefabId, store.prefabs);
    const added = d.addEntities([prefab.make(cx, cy, h)], `Add ${prefab.label}`);
    if (added[0]) {
      store.select([added[0].id]);
      viewportRef.current?.focusCell(cx, cy);
    }
    setOpenMenu('none');
  };

  const quickAdd2DRegion = (): void => {
    const d = store.doc;
    if (!d) return;
    const cx = Math.max(0, Math.floor(d.map.width / 2) - 3);
    const cy = Math.max(0, Math.floor(d.map.height / 2) - 3);
    const w = Math.min(6, Math.max(1, d.map.width - cx));
    const h = Math.min(6, Math.max(1, d.map.height - cy));
    const r = d.addRegion({ name: `Room ${d.regions.length + 1}`, x: cx, y: cy, w, h, cameraBounds: true, music: '', darkness: 0, bossActive: false });
    store.set({ selectedRegion: r.id, selection: [] });
    viewportRef.current?.focusCell(cx + w / 2, cy + h / 2);
    setOpenMenu('none');
  };

  const focusSelected2D = (): void => {
    const d = store.doc;
    if (!d) return;
    const ent = selection[0] ? d.getEntity(selection[0]) : undefined;
    const t = ent?.components.transform as { x: number; y: number } | undefined;
    if (t) viewportRef.current?.focusCell(t.x, t.y);
    else viewportRef.current?.frameMap();
    setOpenMenu('none');
  };

  const doc = store.doc;
  const showEmptyCta =
    mode === 'edit' &&
    Boolean(doc) &&
    doc!.entities.length === 0 &&
    !doc!.env3d?.terrain?.enabled &&
    !doc!.history.canUndo &&
    tool === 'select' &&
    !emptyDismissed;

  const handleEmptyAddGround = (): void => {
    if (!doc) return;
    if (renderMode === '3d') {
      doc.setEnv3D({
        ...defaultEnvironment3D(doc.env3d),
        enabled: true,
        terrain: { ...defaultTerrain3D(doc.env3d?.terrain), enabled: true },
      });
    } else {
      const cx = Math.floor(doc.map.width / 2);
      const cy = Math.floor(doc.map.height / 2);
      const edits: { x: number; y: number; patch: { tile: number; height: number } }[] = [];
      for (let y = Math.max(0, cy - 4); y <= Math.min(doc.map.height - 1, cy + 4); y++) {
        for (let x = Math.max(0, cx - 4); x <= Math.min(doc.map.width - 1, cx + 4); x++) {
          edits.push({ x, y, patch: { tile: 2, height: 0 } });
        }
      }
      doc.paint('Add ground', edits);
    }
    setEmptyDismissed(true);
  };

  const handleEmptyAddCharacter = (): void => {
    if (!doc) return;
    if (renderMode === '3d') {
      const created = store.add3DNode('humanoid', { name: 'Player', mocap: true });
      if (created) {
        doc.updateEntities([created.id], 'Tag player', (e) => {
          if (!e.tags.includes('player')) e.tags = [...e.tags, 'player'];
        });
      }
    } else {
      const cx = Math.floor(doc.map.width / 2) + 0.5;
      const cy = Math.floor(doc.map.height / 2) + 0.5;
      const p = playerEntity('e1', cx, cy);
      const { id: _ignored, ...rest } = p;
      void _ignored;
      const added = doc.addEntities([rest], 'Add character');
      if (added[0]) store.select([added[0].id]);
    }
    setEmptyDismissed(true);
  };

  const handleEmptyMakeWithAi = (): void => {
    setEmptyDismissed(true);
    document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: 'assistant' }));
  };

  return (
    <div
      className="viewport-wrap"
      style={{ position: 'relative' }}
      onDragOver={(e) => {
        if (renderMode === '3d' && mode === 'edit') {
          e.preventDefault();
          setDropActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDropActive(false);
      }}
      onDrop={(e) => {
        if (renderMode !== '3d' || mode !== 'edit') return;
        e.preventDefault();
        setDropActive(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void store.importDroppedModel3D(file, { spawnInScene: true, attachMocap: true });
      }}
    >
      {dropActive && (
        <div
          style={{
            position: 'absolute',
            inset: 14,
            zIndex: 40,
            border: '2px dashed var(--accent)',
            borderRadius: 14,
            background: 'rgba(15, 23, 42, 0.86)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#e0f2fe',
            pointerEvents: 'none',
            gap: 6,
          }}
        >
          <Icon name="box" size={28} />
          <strong>Drop a 3D Model (.GLB, .GLTF, .VRM, .FBX, .OBJ, .STL, .PLY)</strong>
          <span style={{ fontSize: 12, opacity: 0.78 }}>Auto-scaled, grounded, and ready for 3D physics &amp; AI Mocap.</span>
        </div>
      )}

      {/* Clean, Minimal Floating 3D Toolbar */}
      <div className="vp3d-bar" data-testid="viewport-3d-bar" style={mode === 'play' ? { display: 'none' } : undefined}>
        {/* 1. 3D / 2D Iso Mode Switch */}
        <div className="tw-pill-group">
          <button
            data-testid="btn-mode-3d"
            className={renderMode === '3d' ? 'primary' : ''}
            onClick={() => store.setRenderMode('3d')}
            title="True 3D WebGL viewport (Three.js)"
          >
            3D
          </button>
          <button
            data-testid="btn-mode-2d"
            className={renderMode === '2d' ? 'primary' : ''}
            onClick={() => store.setRenderMode('2d')}
            title="Classic 2D Isometric tile editor"
          >
            2D Iso
          </button>
        </div>

        {renderMode === '3d' && mode === 'edit' && (
          <>
            {/* 2. Core Transform & Brush Tool */}
            <div className="tw-pill-group vp3d-menu-anchor vp-tools">
              <button className="vp-more" data-testid="viewport-more" aria-expanded={openMenu === 'more'} onClick={() => setOpenMenu(openMenu === 'more' ? 'none' : 'more')}>More ▾</button>
              <div className="vp-tools-list">
              {(
                [
                  { id: 'select', label: 'Select', key: 'Q' },
                  { id: 'translate', label: 'Move', key: 'W' },
                  { id: 'rotate', label: 'Rotate', key: 'E' },
                  { id: 'scale', label: 'Scale', key: 'R' },
                ] as const
              ).map((gm) => (
                <button
                  key={gm.id}
                  className={editTool3d === 'gizmo' && gizmoMode === gm.id ? 'primary' : ''}
                  onClick={() => {
                    if (editTool3d !== 'gizmo') {
                      setEditTool3d('gizmo');
                      vp3dRef.current?.setEditTool3D('gizmo');
                    }
                    store.setGizmoMode(gm.id);
                    setOpenMenu('none');
                  }}
                  title={`${gm.label} (${gm.key})`}
                >
                  {gm.label}
                </button>
              ))}
              <span className="tw-pill-div" />
              <button
                data-testid="btn-snap-3d"
                className={snap3d ? 'primary' : ''}
                onClick={() => {
                  const next = !snap3d;
                  setSnap3d(next);
                  vp3dRef.current?.setSnapSettings({ enabled: next, translateStep: 0.5, rotateDeg: 15, scaleStep: 0.1 });
                }}
                title="Grid (0.5m) & Angle (15°) snapping"
              >
                Snap
              </button>
              <select
                data-testid="select-3d-tool"
                aria-label="3D viewport tool"
                className="tw-pill-select"
                value={editTool3d}
                onChange={(ev) => {
                  const t = ev.target.value as Viewport3DEditTool;
                  setEditTool3d(t);
                  setOpenMenu('none');
                  vp3dRef.current?.setEditTool3D(t);
                }}
                title="Switch between Object Gizmo, 3D Terrain Sculpting, and 3D Tile Painting"
              >
                <option value="gizmo">Gizmo</option>
                <option value="sculpt-raise">Terrain: Raise</option>
                <option value="sculpt-lower">Terrain: Lower</option>
                <option value="sculpt-smooth">Terrain: Smooth</option>
                <option value="sculpt-flatten">Terrain: Flatten</option>
                <option value="paint-tile">Tile: Paint</option>
                <option value="raise-tile">Tile: Raise</option>
                <option value="lower-tile">Tile: Lower</option>
              </select>
              </div>
            </div>

            {/* 3. Clean View & Debug Popover */}
            <div className="tw-pill-group vp3d-menu-anchor" style={{ position: 'relative' }}>
              <button
                className={openMenu === 'view' || lodHeatmap || freezeCull || showHelpers || showNavMesh ? 'primary' : ''}
                onClick={() => setOpenMenu((m) => (m === 'view' ? 'none' : 'view'))}
                title="Camera presets, snapping, helpers & performance overlays"
              >
                View ▾
              </button>

              {openMenu === 'view' && (
                <div className="tw-popover" style={{ right: 0, minWidth: 224 }}>
                  <div className="tw-pop-label">Camera View</div>
                  <div className="tw-pop-grid">
                    <button onClick={() => setPreset('perspective')}>Perspective</button>
                    <button onClick={() => setPreset('isometric')}>Isometric</button>
                    <button onClick={() => setPreset('top')}>Top-Down</button>
                    <button onClick={() => setPreset('front')}>Front / 2.5D</button>
                  </div>
                  <div className="tw-pop-grid" style={{ marginTop: 4 }}>
                    <button onClick={() => setPreset('frame')}>Focus Selected (F)</button>
                    <button
                      onClick={() => {
                        vp3dRef.current?.snapSelectionToSurface();
                        setOpenMenu('none');
                      }}
                    >
                      Drop to Floor
                    </button>
                  </div>

                  <div className="tw-pop-label" style={{ marginTop: 10 }}>Gizmo &amp; Overlays</div>
                  <label className="tw-pop-toggle">
                    <input
                      type="checkbox"
                      checked={gizmoSpace === 'local'}
                      onChange={() => store.setGizmoSpace(gizmoSpace === 'world' ? 'local' : 'world')}
                    />
                    <span>Local Gizmo Axes (X)</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input
                      type="checkbox"
                      checked={grid3d}
                      onChange={() => {
                        const next = !grid3d;
                        setGrid3d(next);
                        vp3dRef.current?.setGridVisible(next);
                      }}
                    />
                    <span>Ground Grid</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input
                      type="checkbox"
                      checked={wireframe}
                      onChange={() => {
                        const next = !wireframe;
                        setWireframe(next);
                        vp3dRef.current?.setWireframe(next);
                      }}
                    />
                    <span>World Wireframe</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input
                      type="checkbox"
                      checked={showHelpers}
                      onChange={() => {
                        const next = !showHelpers;
                        setShowHelpers(next);
                        vp3dRef.current?.setShowHelpers(next);
                      }}
                    />
                    <span>Colliders, Lights &amp; Cameras</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input
                      type="checkbox"
                      checked={showNavMesh}
                      onChange={() => {
                        const next = !showNavMesh;
                        setShowNavMesh(next);
                        vp3dRef.current?.setShowNavMesh(next);
                      }}
                    />
                    <span>3D NavMesh Overlay</span>
                  </label>

                  <div className="tw-pop-label" style={{ marginTop: 10 }}>Performance Debug</div>
                  <label className="tw-pop-toggle">
                    <input
                      data-testid="btn-perf-hud"
                      type="checkbox"
                      checked={showPerfHud}
                      onChange={() => setShowPerfHud((v) => !v)}
                    />
                    <span>FPS &amp; Triangle Stats HUD</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input
                      data-testid="btn-lod-heatmap"
                      type="checkbox"
                      checked={lodHeatmap}
                      onChange={() => {
                        const next = !lodHeatmap;
                        setLodHeatmap(next);
                        vp3dRef.current?.setLodHeatmap(next);
                      }}
                    />
                    <span>LOD Heatmap (Green/Amber/Red)</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input
                      data-testid="btn-freeze-cull"
                      type="checkbox"
                      checked={freezeCull}
                      onChange={() => {
                        const next = !freezeCull;
                        setFreezeCull(next);
                        vp3dRef.current?.setFreezeCulling(next);
                      }}
                    />
                    <span>Freeze Culling Frustum</span>
                  </label>
                </div>
              )}
            </div>

            {/* 4. Right-aligned Quick Add & Models */}
            <div className="tw-pill-group vp3d-menu-anchor" style={{ marginLeft: 'auto', position: 'relative' }}>
              <button
                className={openMenu === 'add' ? 'primary tw-btn-icon' : 'tw-btn-icon'}
                onClick={() => setOpenMenu((m) => (m === 'add' ? 'none' : 'add'))}
                title="Add a 3D character, 2D sprite, model, shape, light, or camera"
              >
                <Icon name="plus" size={13} />
                <span>Add</span>
              </button>
              <button
                data-testid="btn-open-model-hub"
                onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}
                title="Import .GLB / .FBX / .OBJ / .STL models or AI avatars"
              >
                Models…
              </button>

              {openMenu === 'add' && (
                <div className="tw-popover" style={{ right: 0, minWidth: 236 }}>
                  <div className="tw-pop-label">Characters &amp; 2D-in-3D</div>
                  <button className="tw-pop-item" onClick={() => quickAdd('humanoid')}>
                    <Icon name="person" size={14} /> 3D Mocap Avatar
                  </button>
                  <button className="tw-pop-item" onClick={() => quickAdd('spriteRig')}>
                    <Icon name="wand" size={14} /> 2D Sprite → Rigged 3D
                  </button>
                  <button className="tw-pop-item" onClick={() => quickAdd('sprite3d')}>
                    <Icon name="image" size={14} /> 2D Sprite (HD-2D / 2.5D)
                  </button>

                  <div className="tw-pop-label" style={{ marginTop: 8 }}>3D Shapes</div>
                  <div className="tw-pop-grid">
                    <button onClick={() => quickAdd('box')}>Box</button>
                    <button onClick={() => quickAdd('sphere')}>Sphere</button>
                    <button onClick={() => quickAdd('cylinder')}>Cylinder</button>
                    <button onClick={() => quickAdd('plane')}>Plane</button>
                  </div>

                  <div className="tw-pop-label" style={{ marginTop: 8 }}>Scene &amp; FX</div>
                  <div className="tw-pop-grid">
                    <button onClick={() => quickAdd('light')}>Light</button>
                    <button onClick={() => quickAdd('camera')}>Camera</button>
                    <button onClick={() => quickAdd('particles')}>Particles</button>
                    <button onClick={() => quickAdd('empty')}>Empty Group</button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {renderMode === '2d' && mode === 'edit' && (
          <>
            {/* 2. Core 2D Iso Tools */}
            <div className="tw-pill-group vp3d-menu-anchor vp-tools" data-testid="vp2d-tools">
              <button className="vp-more" data-testid="viewport-more-2d" aria-expanded={openMenu === 'more'} onClick={() => setOpenMenu(openMenu === 'more' ? 'none' : 'more')}>More ▾</button>
              <div className="vp-tools-list">
                {(
                  [
                    { id: 'select', label: 'Select' },
                    { id: 'paint', label: 'Paint' },
                    { id: 'raise', label: 'Raise' },
                    { id: 'lower', label: 'Lower' },
                    { id: 'place', label: 'Place' },
                    { id: 'region', label: 'Region' },
                  ] as const
                ).map((t2) => {
                  const meta2 = toolMeta(t2.id);
                  return (
                  <button
                    key={t2.id}
                    data-testid={`vp2d-tool-${t2.id}`}
                    className={tool === t2.id ? 'primary' : ''}
                    onClick={() => {
                      store.set({ tool: t2.id });
                      setOpenMenu('none');
                    }}
                    title={`${meta2.hint}${meta2.hotkey ? ` (${meta2.hotkey})` : ''}`}
                  >
                    {t2.label}
                  </button>
                  );
                })}
                <span className="tw-pill-div" />
                <select
                  data-testid="select-2d-tool"
                  aria-label="2D viewport tool"
                  className="tw-pill-select"
                  value={tool}
                  onChange={(ev) => {
                    store.set({ tool: ev.target.value as ToolId });
                    setOpenMenu('none');
                  }}
                  title="Pick any 2D isometric editing tool"
                >
                  <option value="select">Select</option>
                  <option value="paint">Paint tile</option>
                  <option value="eraser">Erase tile</option>
                  <option value="fill">Fill area</option>
                  <option value="raise">Raise ground</option>
                  <option value="lower">Lower ground</option>
                  <option value="stairs">Stairs</option>
                  <option value="ramp">Ramp</option>
                  <option value="blocks">Blocks</option>
                  <option value="block">Blocker</option>
                  <option value="bridge">Bridge</option>
                  <option value="pit">Pit</option>
                  <option value="water">Water</option>
                  <option value="place">Place object</option>
                  <option value="region">Camera region</option>
                  <option value="wire">Wire logic</option>
                </select>
              </div>
            </div>

            {/* 3. Clean 2D View & Overlay Popover */}
            <div className="tw-pill-group vp3d-menu-anchor" style={{ position: 'relative' }}>
              <button
                data-testid="btn-view-2d"
                className={openMenu === 'view' || view.collision || view.heightLabels || view.triggers || view.xray ? 'primary' : ''}
                onClick={() => setOpenMenu((m) => (m === 'view' ? 'none' : 'view'))}
                title="2D camera controls, grid & debug overlays"
              >
                View ▾
              </button>

              {openMenu === 'view' && (
                <div className="tw-popover" data-testid="popover-view-2d" style={{ right: 0, minWidth: 224 }}>
                  <div className="tw-pop-label">Camera View</div>
                  <div className="tw-pop-grid">
                    <button
                      data-testid="vp2d-frame-map"
                      onClick={() => {
                        viewportRef.current?.frameMap();
                        setOpenMenu('none');
                      }}
                    >
                      Frame Map
                    </button>
                    <button data-testid="vp2d-focus-sel" onClick={focusSelected2D}>
                      Focus Selected
                    </button>
                    <button onClick={() => viewportRef.current?.zoomBy(1.25)}>Zoom In (+)</button>
                    <button onClick={() => viewportRef.current?.zoomBy(0.8)}>Zoom Out (−)</button>
                  </div>

                  <div className="tw-pop-label" style={{ marginTop: 10 }}>2D Overlays</div>
                  <label className="tw-pop-toggle">
                    <input data-testid="vp2d-toggle-grid" type="checkbox" checked={view.grid} onChange={(e) => store.setView({ grid: e.target.checked })} />
                    <span>Tile Grid</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input data-testid="vp2d-toggle-collision" type="checkbox" checked={view.collision} onChange={(e) => store.setView({ collision: e.target.checked })} />
                    <span>Collision Colours</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input data-testid="vp2d-toggle-heights" type="checkbox" checked={view.heightLabels} onChange={(e) => store.setView({ heightLabels: e.target.checked })} />
                    <span>Height Numbers</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input data-testid="vp2d-toggle-triggers" type="checkbox" checked={view.triggers} onChange={(e) => store.setView({ triggers: e.target.checked })} />
                    <span>Triggers &amp; Solids</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input data-testid="vp2d-toggle-wires" type="checkbox" checked={view.wires} onChange={(e) => store.setView({ wires: e.target.checked })} />
                    <span>Logic Wires</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input data-testid="vp2d-toggle-xray" type="checkbox" checked={view.xray} onChange={(e) => store.setView({ xray: e.target.checked })} />
                    <span>See-Through X-Ray</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input type="checkbox" checked={view.lights} onChange={(e) => store.setView({ lights: e.target.checked })} />
                    <span>Light Reach</span>
                  </label>
                  <label className="tw-pop-toggle">
                    <input type="checkbox" checked={view.ai} onChange={(e) => store.setView({ ai: e.target.checked })} />
                    <span>Guard Routes</span>
                  </label>
                </div>
              )}
            </div>

            {/* 4. Right-aligned Quick Add 2D & Sprites */}
            <div className="tw-pill-group vp3d-menu-anchor" style={{ marginLeft: 'auto', position: 'relative' }}>
              <button
                data-testid="btn-add-2d"
                className={openMenu === 'add' ? 'primary tw-btn-icon' : 'tw-btn-icon'}
                onClick={() => setOpenMenu((m) => (m === 'add' ? 'none' : 'add'))}
                title="Quick-add a 2D player, prop, switch, gate, or camera region"
              >
                <Icon name="plus" size={13} />
                <span>Add</span>
              </button>
              <button
                data-testid="btn-open-sprites-2d"
                onClick={() => store.set({ workspace: 'sprites' })}
                title="Open Sprite & Tile Studio"
              >
                Sprites…
              </button>

              {openMenu === 'add' && (
                <div className="tw-popover" data-testid="popover-add-2d" style={{ right: 0, minWidth: 224 }}>
                  <div className="tw-pop-label">Basics</div>
                  <div className="tw-pop-grid">
                    <button data-testid="vp2d-add-player" onClick={() => quickAdd2D('player')}>Player Start</button>
                    <button data-testid="vp2d-add-crate" onClick={() => quickAdd2D('crate')}>Crate</button>
                    <button onClick={() => quickAdd2D('pillar')}>Pillar</button>
                    <button onClick={() => quickAdd2D('goal')}>Goal</button>
                  </div>

                  <div className="tw-pop-label" style={{ marginTop: 8 }}>Logic &amp; World</div>
                  <div className="tw-pop-grid">
                    <button onClick={() => quickAdd2D('plate')}>Pressure Plate</button>
                    <button onClick={() => quickAdd2D('gate')}>Gate</button>
                    <button onClick={() => quickAdd2D('lever')}>Lever</button>
                    <button onClick={() => quickAdd2D('zone')}>Trigger Zone</button>
                  </div>

                  <div className="tw-pop-label" style={{ marginTop: 8 }}>Decoration &amp; Rooms</div>
                  <div className="tw-pop-grid">
                    <button onClick={() => quickAdd2D('rock')}>Rock</button>
                    <button onClick={() => quickAdd2D('bush')}>Bush</button>
                    <button onClick={() => quickAdd2D('flowers')}>Flowers</button>
                    <button data-testid="vp2d-add-region" onClick={quickAdd2DRegion}>Camera Region</button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Terrain Sculpt Brush Controls (shown whenever a Terrain sculpt tool is active) */}
      {renderMode === '3d' && mode === 'edit' && editTool3d.startsWith('sculpt-') && (
        <div className="vp3d-brush-bar" data-testid="terrain-brush-bar" role="region" aria-label="Terrain brush settings">
          <strong style={{ fontSize: 12 }}>
            Terrain: {editTool3d.replace('sculpt-', '').replace(/^./, (c) => c.toUpperCase())}
          </strong>
          <label className="vp3d-brush-field">
            <span>Brush size</span>
            <input
              data-testid="terrain-brush-radius"
              type="range"
              min={0.5}
              max={20}
              step={0.5}
              value={terrainBrush.radius}
              onChange={(ev) => {
                const radius = Number(ev.target.value);
                store.setTerrainBrush({ radius });
                vp3dRef.current?.setBrushParams(radius, terrainBrush.strength);
              }}
            />
            <output>{terrainBrush.radius.toFixed(1)}m</output>
          </label>
          <label className="vp3d-brush-field">
            <span>Strength</span>
            <input
              data-testid="terrain-brush-strength"
              type="range"
              min={0.05}
              max={2}
              step={0.05}
              value={terrainBrush.strength}
              onChange={(ev) => {
                const strength = Number(ev.target.value);
                store.setTerrainBrush({ strength });
                vp3dRef.current?.setBrushParams(terrainBrush.radius, strength);
              }}
            />
            <output>{terrainBrush.strength.toFixed(2)}</output>
          </label>
          <button
            className="small"
            data-testid="terrain-brush-done"
            onClick={() => {
              setEditTool3d('gizmo');
              vp3dRef.current?.setEditTool3D('gizmo');
            }}
          >
            Done
          </button>
        </div>
      )}

      {/* 2D Iso Viewport Host */}
      <div
        ref={host2d}
        className="viewport-host"
        data-testid="viewport"
        tabIndex={0}
        style={renderMode === '3d' ? { position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none' } : undefined}
      />

      {/* Three.js 3D Viewport Host */}
      <div
        ref={host3d}
        className="viewport-host viewport-3d-host"
        data-testid="viewport-3d"
        tabIndex={0}
        style={renderMode === '3d' ? { position: 'absolute', inset: 0 } : { display: 'none' }}
      />

      {/* Empty Scene First-Step Prompt */}
      {showEmptyCta && (
        <div className="empty-scene-overlay" data-testid="empty-scene-cta">
          <div className="empty-scene-card">
            <button className="empty-scene-dismiss" aria-label="Dismiss" title="Dismiss" onClick={() => setEmptyDismissed(true)}>
              <Icon name="close" size={14} />
            </button>
            <h2>Your scene is empty</h2>
            <p>{renderMode === '3d' ? 'Add ground turns the flat preview into terrain you can sculpt.' : 'Add ground paints a 9 × 9 patch of level tiles at the center.'}</p>
            <div className="empty-scene-actions">
              <button className="primary tw-btn-icon" data-testid="empty-add-ground" onClick={handleEmptyAddGround}>
                <Icon name="cube" size={15} />
                <span>Add ground</span>
              </button>
              <button className="tw-btn-icon" data-testid="empty-add-character" onClick={handleEmptyAddCharacter}>
                <Icon name="person" size={15} />
                <span>Add a character</span>
              </button>
              <button className="tw-btn-icon" data-testid="empty-make-ai" onClick={handleEmptyMakeWithAi}>
                <Icon name="plus" size={15} />
                <span>Make something with AI</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single Clean Perf HUD (toggleable via View ▾) */}
      {renderMode === '3d' && showPerfHud && perfStats && (
        <div className="tw-perf-hud" data-testid="perf-hud-3d">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
            <span>{perfStats.fps} FPS ({perfStats.frameMs} ms)</span>
            <span style={{ color: '#4ade80' }}>-{perfStats.savedPercent}% tris</span>
          </div>
          <div>
            Tris: <strong>{perfStats.triangles.toLocaleString()}</strong> / {perfStats.fullTriangles.toLocaleString()} · Draws: {perfStats.drawCalls}
          </div>
          <div>
            LOD: <span style={{ color: '#4ade80' }}>●{perfStats.lodCounts.high}</span>{' '}
            <span style={{ color: '#fbbf24' }}>●{perfStats.lodCounts.medium}</span>{' '}
            <span style={{ color: '#f87171' }}>●{perfStats.lodCounts.low}</span>{' '}
            · Chunks: {perfStats.visibleChunks}/{perfStats.totalChunks}
          </div>
          <div style={{ opacity: 0.78 }}>
            Culled: {perfStats.frustumCulled} off-screen · {perfStats.distanceCulled} far · {perfStats.occlusionCulled} hidden
          </div>
        </div>
      )}

      {renderMode === '3d' && mode === 'edit' && (
        <div className="tw-vp-hint">
          {editTool3d === 'gizmo'
            ? 'Drag: Orbit · Right-drag + WASD: Fly · Shift+Click: Multi-select · Q/W/E/R: Gizmo'
            : editTool3d.startsWith('sculpt-')
              ? `Terrain Sculpt (${editTool3d.replace('sculpt-', '')}): Drag on terrain · Switch back to Gizmo when done`
              : '3D Tile Brush: Click or drag on floor · Switch back to Gizmo when done'}
        </div>
      )}

      {renderMode === '2d' && mode === 'edit' && (
        <div className="tw-vp-hint" data-testid="vp2d-hint">
          {toolMeta(tool).label}: {toolMeta(tool).hint} · Space+drag or Right-drag: Pan · Wheel: Zoom
        </div>
      )}

      {mode === 'play' && logicHit && (
        <div className="play-badge logic-break" data-testid="logic-break" role="status">
          Stopped at a breakpoint: {logicHit.text}.{' '}
          <button data-testid="logic-break-resume" onClick={() => store.togglePause()}>
            Resume
          </button>{' '}
          <button data-testid="logic-break-step" onClick={() => store.step()}>
            Step
          </button>
        </div>
      )}
      {mode === 'play' && !logicHit && (
        <div className="play-badge" data-testid="play-badge">
          {paused ? 'Paused' : 'Playing'}: {store.doc?.entities.some((e) => (e.components.vehicle3d as { bindings?: unknown } | undefined)?.bindings) ? 'W/S drive and brake, A/D steer, Space handbrake, E resets the car' : 'WASD move, Shift runs, Space jumps, E interacts'}{pluginKeys()}, P pauses. Esc stops.
        </div>
      )}
      {mode === 'play' && objectiveStage && (
        <div
          className={`play-objective-hud${objectiveStage === 'complete' ? ' complete' : ''}`}
          data-testid="play-objective-hud"
          data-stage={objectiveStage}
          role="status"
        >
          {objectiveStage === 'pad'
            ? 'Objective: Step on the green pad'
            : objectiveStage === 'gate_open'
              ? 'Gate unlocked — climb the steps to the blue crystal'
              : 'Crystal reached! Press Esc to return to editing.'}
        </div>
      )}
    </div>
  );
}
