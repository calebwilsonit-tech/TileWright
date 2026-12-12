import { exposeForTests } from '../project/api';
import { useEffect, useRef, useState } from 'react';
import { host } from '@tilewright/behaviors';
import { bindingLabel, mocapHub, type RenderStats3D } from '@tilewright/runtime';
import { useApp, store } from '../app/store';
import { viewportRef } from '../app/commands';
import { ViewportController } from '../viewport/controller';
import { Viewport3DController, type CameraPreset3D } from '../viewport/viewport3d';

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
  const [wireframe, setWireframe] = useState(false);
  const [grid3d, setGrid3d] = useState(true);
  const [lodHeatmap, setLodHeatmap] = useState(false);
  const [freezeCull, setFreezeCull] = useState(false);
  const [showPerfHud, setShowPerfHud] = useState(true);
  const [perfStats, setPerfStats] = useState<RenderStats3D | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [mocapStatus, setMocapStatus] = useState(mocapHub.status);

  useEffect(() => {
    return mocapHub.tracker.onStatus((s) => setMocapStatus(s));
  }, []);

  useEffect(() => {
    if (renderMode !== '3d' || !showPerfHud) return;
    const id = window.setInterval(() => {
      if (vp3dRef.current) setPerfStats(vp3dRef.current.getStats());
    }, 250);
    return () => window.clearInterval(id);
  }, [renderMode, showPerfHud]);

  // Mount classic 2D Iso ViewportController (also owns PlaySession so Play works identically in 2D & 3D!)
  useEffect(() => {
    const vp = new ViewportController();
    let cancelled = false;
    void vp.mount(host2d.current!).then(() => {
      if (cancelled) return;
      viewportRef.current = vp;
      exposeForTests('__viewport', vp);
      if (store.doc) vp.setDoc(store.doc);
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
    exposeForTests('__viewport3d', vp3d);
    return () => {
      vp3dRef.current = null;
      exposeForTests('__viewport3d', undefined);
      vp3d.dispose();
    };
  }, []);

  const setPreset = (p: CameraPreset3D): void => {
    vp3dRef.current?.setCameraPreset(p);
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
            inset: 12,
            zIndex: 40,
            border: '3px dashed #38bdf8',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.82)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#e0f2fe',
            pointerEvents: 'none',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 32 }}>📦</div>
          <strong>Drop .GLB / .GLTF / .VRM 3D Model to Put It in Your Game!</strong>
          <span style={{ fontSize: 12, opacity: 0.8 }}>Auto-scaled, ground-aligned, and auto-rigged for AI Face &amp; Body Mocap.</span>
        </div>
      )}
      {/* Godot-style Viewport Mode & 3D Gizmo Bar */}
      <div
        className="vp3d-bar"
        data-testid="viewport-3d-bar"
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          right: 8,
          zIndex: 12,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            display: 'flex',
            gap: 2,
            padding: 3,
            borderRadius: 6,
            background: 'rgba(15, 20, 30, 0.86)',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            backdropFilter: 'blur(6px)',
            pointerEvents: 'auto',
          }}
        >
          <button
            data-testid="btn-mode-3d"
            className={renderMode === '3d' ? 'primary' : ''}
            style={{ padding: '2px 8px', fontSize: 12 }}
            onClick={() => store.setRenderMode('3d')}
            title="True 3D WebGL viewport (Three.js)"
          >
            3D
          </button>
          <button
            data-testid="btn-mode-2d"
            className={renderMode === '2d' ? 'primary' : ''}
            style={{ padding: '2px 8px', fontSize: 12 }}
            onClick={() => store.setRenderMode('2d')}
            title="Classic 2D Isometric tile editor"
          >
            2D Iso
          </button>
        </div>

        {renderMode === '3d' && showPerfHud && perfStats && (
        <div
          data-testid="perf-hud-3d"
          style={{
            position: 'absolute',
            bottom: 8,
            right: 10,
            zIndex: 10,
            fontSize: 11,
            lineHeight: 1.45,
            padding: '6px 10px',
            borderRadius: 7,
            background: 'rgba(11, 15, 25, 0.84)',
            border: '1px solid rgba(56, 189, 248, 0.3)',
            color: '#e2e8f0',
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none',
            minWidth: 215,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
            <span>⚡ {perfStats.fps} FPS ({perfStats.frameMs} ms)</span>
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
          <div style={{ opacity: 0.85 }}>
            Culled: {perfStats.frustumCulled} off-screen · {perfStats.distanceCulled} far · {perfStats.occlusionCulled} hidden
          </div>
        </div>
      )}

      {renderMode === '3d' && mode === 'edit' && (
          <>
            <div
              style={{
                display: 'flex',
                gap: 2,
                padding: 3,
                borderRadius: 6,
                background: 'rgba(15, 20, 30, 0.86)',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                pointerEvents: 'auto',
              }}
            >
              {(['select', 'translate', 'rotate', 'scale'] as const).map((gm) => (
                <button
                  key={gm}
                  className={gizmoMode === gm ? 'primary' : ''}
                  style={{ padding: '2px 7px', fontSize: 11.5 }}
                  onClick={() => store.setGizmoMode(gm)}
                  title={`${gm} gizmo`}
                >
                  {gm === 'select' ? 'Select (Q)' : gm === 'translate' ? 'Move (W)' : gm === 'rotate' ? 'Rotate (E)' : 'Scale (R)'}
                </button>
              ))}
              <button
                style={{ padding: '2px 7px', fontSize: 11.5 }}
                onClick={() => store.setGizmoSpace(gizmoSpace === 'world' ? 'local' : 'world')}
                title="Toggle World / Local gizmo axes (X)"
              >
                {gizmoSpace === 'world' ? 'World' : 'Local'}
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                gap: 2,
                padding: 3,
                borderRadius: 6,
                background: 'rgba(15, 20, 30, 0.86)',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                pointerEvents: 'auto',
              }}
            >
              <button style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setPreset('perspective')}>Persp</button>
              <button style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setPreset('isometric')}>Iso</button>
              <button style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setPreset('top')}>Top</button>
              <button style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setPreset('front')}>Front</button>
              <button style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setPreset('frame')} title="Focus selected node (F)">Focus</button>
              <button
                className={wireframe ? 'primary' : ''}
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => {
                  const next = !wireframe;
                  setWireframe(next);
                  vp3dRef.current?.setWireframe(next);
                }}
              >
                Wire
              </button>
              <button
                className={grid3d ? 'primary' : ''}
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => {
                  const next = !grid3d;
                  setGrid3d(next);
                  vp3dRef.current?.setGridVisible(next);
                }}
              >
                Grid
              </button>
              <button
                data-testid="btn-lod-heatmap"
                className={lodHeatmap ? 'primary' : ''}
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => {
                  const next = !lodHeatmap;
                  setLodHeatmap(next);
                  vp3dRef.current?.setLodHeatmap(next);
                }}
                title="Color objects by active LOD tier: Green = High, Amber = Medium, Red = Low"
              >
                LOD View
              </button>
              <button
                data-testid="btn-freeze-cull"
                className={freezeCull ? 'primary' : ''}
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => {
                  const next = !freezeCull;
                  setFreezeCull(next);
                  vp3dRef.current?.setFreezeCulling(next);
                }}
                title="Freeze the culling camera frustum so you can fly around and see off-screen culling in action"
              >
                {freezeCull ? '❄ Culled Frustum' : 'Freeze Cull'}
              </button>
              <button
                data-testid="btn-perf-hud"
                className={showPerfHud ? 'primary' : ''}
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => setShowPerfHud((v) => !v)}
                title="Show live 3D FPS, triangle reduction, LOD, and culling telemetry"
              >
                ⚡ Stats
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                gap: 3,
                padding: 3,
                borderRadius: 6,
                background: 'rgba(15, 20, 30, 0.86)',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                pointerEvents: 'auto',
                marginLeft: 'auto',
              }}
            >
              <button style={{ padding: '2px 7px', fontSize: 11.5 }} onClick={() => store.add3DNode('humanoid')} title="Drop an AI Mocap-ready 3D Humanoid">
                + Avatar
              </button>
              <button
                data-testid="btn-open-model-hub"
                style={{ padding: '2px 7px', fontSize: 11.5 }}
                onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}
                title="Paste an online .glb/.vrm URL, launch AI 3D model makers, or drop models"
              >
                🌐 Get 3D Models
              </button>
              <button style={{ padding: '2px 7px', fontSize: 11.5 }} onClick={() => store.add3DNode('box')}>
                + Box
              </button>
              <button style={{ padding: '2px 7px', fontSize: 11.5 }} onClick={() => store.add3DNode('light')}>
                + Light
              </button>
              <button
                className={mocapStatus === 'running' || mocapStatus === 'demo' ? 'primary' : ''}
                style={{ padding: '2px 8px', fontSize: 11.5 }}
                onClick={() => store.set({ workspace: 'mocap' })}
                title="Open AI Face & Body Motion Capture Studio"
              >
                {mocapStatus === 'running' ? '● AI Mocap Live' : mocapStatus === 'demo' ? '● Mocap Demo' : '🎥 AI Mocap'}
              </button>
            </div>
          </>
        )}
      </div>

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

      {renderMode === '3d' && showPerfHud && perfStats && (
        <div
          data-testid="perf-hud-3d"
          style={{
            position: 'absolute',
            bottom: 8,
            right: 10,
            zIndex: 10,
            fontSize: 11,
            lineHeight: 1.45,
            padding: '6px 10px',
            borderRadius: 7,
            background: 'rgba(11, 15, 25, 0.84)',
            border: '1px solid rgba(56, 189, 248, 0.3)',
            color: '#e2e8f0',
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none',
            minWidth: 215,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
            <span>⚡ {perfStats.fps} FPS ({perfStats.frameMs} ms)</span>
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
          <div style={{ opacity: 0.85 }}>
            Culled: {perfStats.frustumCulled} off-screen · {perfStats.distanceCulled} far · {perfStats.occlusionCulled} hidden
          </div>
        </div>
      )}

      {renderMode === '3d' && mode === 'edit' && (
        <div
          style={{
            position: 'absolute',
            bottom: 8,
            left: 10,
            zIndex: 8,
            fontSize: 11,
            padding: '3px 8px',
            borderRadius: 5,
            background: 'rgba(15, 20, 30, 0.72)',
            color: '#cbd5e1',
            pointerEvents: 'none',
          }}
        >
          Orbit: Left-drag · Pan: Right-drag · Fly: Hold Right-click + WASD/QE · Zoom: Scroll · Gizmo: Q/W/E/R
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
          {paused ? 'Paused' : 'Playing'}: WASD / arrows move, Shift runs, Space jumps, E interacts{pluginKeys()}, P pauses. Esc stops.
        </div>
      )}
    </div>
  );
}
