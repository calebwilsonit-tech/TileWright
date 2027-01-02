import { attachMouseLook } from './mouse-look';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  C3D,
  LEVEL_HEIGHT_3D,
  Renderer3D,
  World,
  defaultTerrain3D,
  makeTransform3D,
  mocapHub,
  nav3dHub,
  sampleWorldGroundY,
  sculptTerrainHeights,
  tilesetFromList,
  type EntityData,
  type RenderStats3D,
  type TerrainBrushMode,
  type TileSet,
  type Transform3D,
} from '@tilewright/runtime';
import type { EditorDoc } from '../model/doc';
import { store, type GizmoMode } from '../app/store';
import { studio } from '../studio/store';
import { api } from '../project/api';
import { getPlay, isTyping } from './controller';
import { drawingHeld, drawingTime } from './drawing-hold';
import { FramePacer, type FrameReason } from './frame-pacer';

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

export const viewport3DRef: { current: Viewport3DController | null } = { current: null };

export type CameraPreset3D = 'perspective' | 'isometric' | 'top' | 'front' | 'frame';
export type Viewport3DEditTool =
  | 'gizmo'
  | 'sculpt-raise'
  | 'sculpt-lower'
  | 'sculpt-smooth'
  | 'sculpt-flatten'
  | 'paint-tile'
  | 'raise-tile'
  | 'lower-tile';

export interface Snap3DSettings {
  enabled: boolean;
  translateStep: number;
  rotateDeg: number;
  scaleStep: number;
}

/** Whether imported models show the lighter copies baked beside them: a setting of the open project, which can be changed while the view is open. */
const bakedModelLods = (): boolean => store.state.project?.project.compat?.bakedModelLods === true;

/**
 * Godot-style 3D Editor & Play Viewport powered by Three.js (`Renderer3D`).
 * Features:
 * - OrbitControls + Right-click WASD/QE Fly Camera
 * - Interactive 3D TransformControls gizmo (Translate/Rotate/Scale, World/Local) with full Undo/Redo
 * - Click-to-select 3D raycasting
 * - Live AI Face & Body Mocap preview right inside Edit mode AND Play mode
 * - Zero-duplication Play-in-3D driven by Tilewright's real PlaySession (`getPlay()`)
 */
export class Viewport3DController {
  readonly renderer3d: Renderer3D;
  private host!: HTMLElement;
  private orbit!: OrbitControls;
  private gizmo!: TransformControls;
  private gizmoHelper!: THREE.Object3D;
  private editWorld = new World();
  private entityIdByDocId = new Map<string, number>();
  private docIdByEntityId = new Map<number, string>();

  private doc: EditorDoc | null = null;
  private unsubDoc: (() => void) | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubMocapPose: (() => void) | null = null;
  private unsubMocapClear: (() => void) | null = null;
  private readonly liveEditMocapIds = new Set<number>();
  private cleanup: (() => void)[] = [];

  private raf = 0;
  private lastTime = 0;
  private disposed = false;
  private draggingGizmo = false;
  private rightMouseDown = false;
  private flyKeys = new Set<string>();
  private pointerDownPos: { x: number; y: number } | null = null;
  private wireframe = false;
  private editDirty = true;
  private mapDirty = true;
  private renderDirty = true;
  private lastEditRender = -Infinity;
  private pendingEditSeconds = 0;
  private pendingPlaySeconds = 0;
  private readonly pacer = new FramePacer(() => this.renderer3d.renderer.getContext() as WebGL2RenderingContext);
  private cameraMoved = false;
  private saidSlow = false;
  private snap: Snap3DSettings = { enabled: false, translateStep: 0.5, rotateDeg: 15, scaleStep: 0.1 };
  private editTool: Viewport3DEditTool = 'gizmo';
  private brushRadius = 3.0;
  private brushStrength = 0.35;
  private sculpting = false;
  private gizmoStartSnap: { pos: THREE.Vector3; rot: THREE.Euler; scale: THREE.Vector3 } | null = null;
  private showHelpers = false;
  private showNavMesh = false;

  constructor() {
    this.renderer3d = new Renderer3D({
      bakedModelLods: bakedModelLods(),
      antialias: true,
      lookupSprite: (name: string) => studio.assets.get(name),
      loadAssetBytes: async (relPath: string) => {
        try {
          const root = store.state.project?.dir;
          if (!root) return null;
          const bytes = await api().project?.readViewportAsset(root, relPath);
          if (!bytes) {
            store.markAssetMissing(relPath);
            return null;
          }
          store.markAssetFound(relPath);
          return bytes;
        } catch {
          store.markAssetMissing(relPath);
          return null;
        }
      },
    });
  }

  screenshot(): string | null {
    if (this.disposed || !this.renderer3d.canvas.getClientRects().length) return null;
    if (this.renderer3d.renderer.getContext().isContextLost() || !this.frame(0, true)) return null;
    const capture = this.renderer3d.canvas.toDataURL('image/png');
    return capture.startsWith('data:image/png;base64,') ? capture.slice(22) : null;
  }

  /**
   * Capture a clean, representative 3D WebGL thumbnail of the current scene even when
   * the user is temporarily in 2D Iso mode or another workspace/tab.
   * Hides editor transform gizmos and selection outlines for the captured frame.
   */
  captureThumbnail(): string | null {
    if (this.disposed || !this.doc) return null;
    const canvas = this.renderer3d.canvas;
    const prevW = this.host?.clientWidth ?? 0;
    const prevH = this.host?.clientHeight ?? 0;
    const resizedTemp = canvas.width < 64 || canvas.height < 64;
    const prevGizmoVisible = this.gizmoHelper.visible;
    const prevCam = this.renderer3d.activeCamera;
    try {
      if (resizedTemp) this.renderer3d.resize(480, 270);
      this.gizmoHelper.visible = false;
      this.renderer3d.setSelections([]);
      this.renderer3d.activeCamera = this.renderer3d.camera;
      this.orbit.update();

      const play = store.state.mode === 'play' ? getPlay() : null;
      if (play) {
        if (play.sim.map) this.renderer3d.syncMap(play.sim.map, this.tilesetFor(), false);
        this.renderer3d.syncWorld(play.sim.world, 0, true);
      } else {
        if (this.mapDirty) {
          this.renderer3d.syncMap(this.doc.map, this.tilesetFor(), true);
          if (this.wireframe) this.renderer3d.setWireframe(true);
          this.mapDirty = false;
        }
        if (this.editDirty) this.rebuildEditWorld();
        this.renderer3d.syncWorld(this.editWorld, 0, false);
      }

      if (this.gizmo?.object && !this.isInSceneGraph(this.gizmo.object)) {
        this.gizmo.detach();
        this.gizmoHelper.visible = false;
      }
      this.renderer3d.render();
      const capture = canvas.toDataURL('image/png');
      return capture.startsWith('data:image/png;base64,') ? capture.slice(22) : null;
    } catch {
      return null;
    } finally {
      this.renderer3d.activeCamera = prevCam;
      this.gizmoHelper.visible = prevGizmoVisible;
      this.syncGizmoState();
      if (resizedTemp && prevW > 0 && prevH > 0) this.renderer3d.resize(prevW, prevH);
      this.renderDirty = true;
    }
  }

  mount(host: HTMLElement): void {
    this.host = host;
    this.renderer3d.mount(host);

    // OrbitControls
    this.orbit = new OrbitControls(this.renderer3d.camera, this.renderer3d.canvas);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.maxDistance = 160;
    this.orbit.minDistance = 1.2;
    this.orbit.target.set(8, 0.8, 8);
    this.orbit.update();
    this.orbit.addEventListener('change', () => {
      this.renderDirty = true;
      this.cameraMoved = true;
    });

    // TransformControls (3D Move / Rotate / Scale gizmo)
    this.gizmo = new TransformControls(this.renderer3d.camera, this.renderer3d.canvas);
    this.gizmo.setSize(0.85);
    this.gizmoHelper = this.gizmo.getHelper();
    this.renderer3d.overlayGroup.add(this.gizmoHelper);

    this.gizmo.addEventListener('dragging-changed', (ev) => {
      const dragging = Boolean((ev as { value?: unknown }).value);
      this.draggingGizmo = dragging;
      this.orbit.enabled = !dragging && this.editTool === 'gizmo';
      if (dragging) {
        const obj = this.gizmo.object;
        if (obj) {
          this.gizmoStartSnap = {
            pos: obj.position.clone(),
            rot: obj.rotation.clone(),
            scale: obj.scale.clone(),
          };
        }
      } else {
        this.commitGizmoTransform();
        this.gizmoStartSnap = null;
      }
    });

    // Subscribe to AI Mocap runtime pose updates (Play mode!)
    this.unsubMocapPose = mocapHub.onEntityPose((entityId, pose, opts) => {
      this.renderer3d.applyMocapPose(entityId, pose, opts);
    });
    this.unsubMocapClear = mocapHub.onEntityPoseClear((entityId) => {
      this.renderer3d.clearMocapPose(entityId);
    });

    const canvas = this.renderer3d.canvas;
    const on = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement | Window,
      ev: K | string,
      fn: (e: never) => void,
      opts?: AddEventListenerOptions,
    ): void => {
      el.addEventListener(ev, fn as EventListener, opts);
      this.cleanup.push(() => el.removeEventListener(ev, fn as EventListener));
    };

    on(canvas, 'pointerdown', (e: PointerEvent) => {
      if (store.state.mode === 'play') return;
      if (e.button === 2) this.rightMouseDown = true;
      if (e.button === 0) {
        if (this.editTool !== 'gizmo') {
          this.sculpting = true;
          this.orbit.enabled = false;
          this.apply3DBrushAt(e);
        } else {
          this.pointerDownPos = { x: e.clientX, y: e.clientY };
        }
      }
    });

    on(window, 'pointermove', (e: PointerEvent) => {
      if (store.state.mode === 'play') return;
      if (this.sculpting && this.editTool !== 'gizmo') {
        this.apply3DBrushAt(e);
      }
    });

    this.cleanup.push(attachMouseLook(canvas, () => (store.state.mode === 'play' ? (getPlay()?.sim ?? null) : null)));

    on(window, 'pointerup', (e: PointerEvent) => {
      if (e.button === 2) this.rightMouseDown = false;
      if (this.sculpting) {
        this.sculpting = false;
        this.orbit.enabled = this.editTool === 'gizmo';
        return;
      }
      if (e.button === 0 && this.pointerDownPos && !this.draggingGizmo && store.state.mode === 'edit') {
        const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
        if (dist < 5 && e.target === canvas) {
          this.handleClickSelect(e);
        }
      }
      this.pointerDownPos = null;
    });

    on(canvas, 'contextmenu', (e: Event) => e.preventDefault());

    on(window, 'keydown', (e: KeyboardEvent) => {
      if (store.state.renderMode !== '3d' || store.state.workspace !== 'world') return;
      if (isTyping(e) || document.querySelector('[aria-modal=true]')) return;
      if (store.state.mode === 'play') return;

      const k = e.key.toLowerCase();
      if (this.rightMouseDown) {
        this.flyKeys.add(k);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (k === 'q') store.setGizmoMode('select');
      else if (k === 'w') store.setGizmoMode('translate');
      else if (k === 'e') store.setGizmoMode('rotate');
      else if (k === 'r') store.setGizmoMode('scale');
      else if (k === 'x') store.setGizmoSpace(store.state.gizmoSpace === 'world' ? 'local' : 'world');
      else if (k === 'f') this.setCameraPreset('frame');
    });

    on(window, 'keyup', (e: KeyboardEvent) => {
      this.flyKeys.delete(e.key.toLowerCase());
    });

    const ro = new ResizeObserver(() => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w > 0 && h > 0) {
        this.renderer3d.resize(w, h);
        this.renderDirty = true;
      }
    });
    ro.observe(host);
    this.cleanup.push(() => ro.disconnect());

    this.unsubStore = store.subscribe(() => this.onStoreChange());
    this.cleanup.push(
      studio.subscribe(() => {
        this.mapDirty = true;
        this.renderer3d.invalidateSpriteRigs();
        this.editDirty = true;
      }),
    );
    if (store.doc) this.setDoc(store.doc);
    this.setBrushParams(store.state.terrainBrush.radius, store.state.terrainBrush.strength);
    this.syncGizmoState();

    this.lastTime = drawingTime();
    const tick = (): void => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(tick);
      if (drawingHeld()) return;
      const now = drawingTime();
      const dt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private garments = store.state.garments;

  private tilesetFor(): TileSet | undefined {
    const list = store.state.project?.project.tileset;
    return list && list.length > 0 ? tilesetFromList(list) : undefined;
  }

  setDoc(doc: EditorDoc | null): void {
    if (this.doc === doc) return;
    this.unsubDoc?.();
    this.doc = doc;
    this.pendingEditSeconds = 0;
    if (doc) {
      this.unsubDoc = doc.subscribe((ev) => {
        if (ev.type === 'cells' || ev.type === 'map' || ev.type === 'tiles') this.mapDirty = true;
        if (ev.type === 'meta') {
          this.renderer3d.applyEnvironment(doc.env3d);
          this.mapDirty = true;
        }
        // Environment and history events keep the loaded objects and their shaders.
        if (ev.type === 'entities') this.editDirty = true;
      });
      this.renderer3d.applyEnvironment(doc.env3d);
      this.mapDirty = true;
      this.editDirty = true;
      // Frame map center nicely on first open
      const cx = doc.map.width / 2;
      const cz = doc.map.height / 2;
      this.orbit.target.set(cx, 0.8, cz);
      this.renderer3d.camera.position.set(cx + 9, 9.5, cz + 12);
      this.orbit.update();
    }
  }

  private onStoreChange(): void {
    if (store.doc !== this.doc) this.setDoc(store.doc);
    this.renderer3d.setBakedModelLods(bakedModelLods());
    if (store.state.garments !== this.garments) {
      this.garments = store.state.garments;
      this.renderer3d.refreshOutfits();
    }
    this.setBrushParams(store.state.terrainBrush.radius, store.state.terrainBrush.strength);
    this.syncGizmoState();
    // Document events invalidate the edit world. Selection and other UI changes only need a redraw.
    this.renderDirty = true;
  }

  private syncGizmoState(): void {
    const mode = store.state.mode;
    const gm: GizmoMode = store.state.gizmoMode;
    const space = store.state.gizmoSpace;

    this.gizmo.setSpace(space);
    this.gizmo.setTranslationSnap(this.snap.enabled ? this.snap.translateStep : null);
    this.gizmo.setRotationSnap(this.snap.enabled ? this.snap.rotateDeg * DEG2RAD : null);
    this.gizmo.setScaleSnap(this.snap.enabled ? this.snap.scaleStep : null);

    if (mode === 'play' || gm === 'select' || this.editTool !== 'gizmo') {
      this.gizmo.detach();
      this.gizmoHelper.visible = false;
      this.renderer3d.setSelections([]);
      return;
    }

    this.gizmo.setMode(gm);
    const selDocIds = store.state.selection;
    const entityIds: number[] = [];
    for (const sid of selDocIds) {
      const eid = this.entityIdByDocId.get(sid);
      if (eid !== undefined) entityIds.push(eid);
    }
    this.renderer3d.setSelections(entityIds);

    const primaryId = entityIds[0];
    if (primaryId !== undefined) {
      const obj = this.renderer3d.getEntityObject(primaryId);
      if (obj && this.isInSceneGraph(obj)) {
        this.gizmo.attach(obj);
        this.gizmoHelper.visible = true;
        return;
      }
    }
    this.gizmo.detach();
    this.gizmoHelper.visible = false;
  }

  private isInSceneGraph(obj: THREE.Object3D): boolean {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (cur === this.renderer3d.scene) return true;
      cur = cur.parent;
    }
    return false;
  }

  private commitGizmoTransform(): void {
    const doc = this.doc;
    const selIds = [...store.state.selection];
    const primaryDocId = selIds[0];
    if (!doc || !primaryDocId) return;
    const primaryEid = this.entityIdByDocId.get(primaryDocId);
    if (primaryEid === undefined) return;
    const obj = this.renderer3d.getEntityObject(primaryEid);
    if (!obj) return;

    const round = (n: number): number => Math.round(n * 1000) / 1000;
    const pos = obj.position;
    const rot = obj.rotation;
    const scl = obj.scale;

    const start = this.gizmoStartSnap;
    const dPos = start ? pos.clone().sub(start.pos) : new THREE.Vector3();
    const dRotDeg = start
      ? {
          x: (rot.x - start.rot.x) * RAD2DEG,
          y: (rot.y - start.rot.y) * RAD2DEG,
          z: (rot.z - start.rot.z) * RAD2DEG,
        }
      : { x: 0, y: 0, z: 0 };
    const sRatio = start
      ? {
          x: Math.abs(start.scale.x) > 1e-4 ? scl.x / start.scale.x : 1,
          y: Math.abs(start.scale.y) > 1e-4 ? scl.y / start.scale.y : 1,
          z: Math.abs(start.scale.z) > 1e-4 ? scl.z / start.scale.z : 1,
        }
      : { x: 1, y: 1, z: 1 };

    doc.updateEntities(selIds, selIds.length > 1 ? `Transform ${selIds.length} 3D objects` : 'Transform 3D object', (e: EntityData) => {
      const prev = (e.components[C3D.Transform3D] as Transform3D | undefined) ?? makeTransform3D();
      const next: Transform3D =
        e.id === primaryDocId
          ? {
              ...prev,
              x: round(pos.x),
              y: round(pos.y),
              z: round(pos.z),
              rx: round(rot.x * RAD2DEG),
              ry: round(rot.y * RAD2DEG),
              rz: round(rot.z * RAD2DEG),
              sx: Math.max(0.05, round(scl.x)),
              sy: Math.max(0.05, round(scl.y)),
              sz: Math.max(0.05, round(scl.z)),
            }
          : {
              ...prev,
              x: round(prev.x + dPos.x),
              y: round(prev.y + dPos.y),
              z: round(prev.z + dPos.z),
              rx: round(prev.rx + dRotDeg.x),
              ry: round(prev.ry + dRotDeg.y),
              rz: round(prev.rz + dRotDeg.z),
              sx: Math.max(0.05, round((prev.sx || 1) * sRatio.x)),
              sy: Math.max(0.05, round((prev.sy || 1) * sRatio.y)),
              sz: Math.max(0.05, round((prev.sz || 1) * sRatio.z)),
            };
      e.components[C3D.Transform3D] = next;
      if (!next.parent) {
        const tIso = (e.components.transform as { x: number; y: number; h: number; facing: number } | undefined) ?? { x: 0, y: 0, h: 0, facing: 2 };
        e.components.transform = {
          ...tIso,
          x: next.x,
          y: next.z,
          h: round(next.y / LEVEL_HEIGHT_3D),
        };
      }
    });
  }

  private handleClickSelect(e: PointerEvent): void {
    const rect = this.renderer3d.canvas.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    const hitId = this.renderer3d.pickEntity(ndcX, ndcY);
    if (hitId !== null) {
      const docId = this.docIdByEntityId.get(hitId);
      if (docId) {
        if (e.shiftKey) {
          const cur = store.state.selection;
          store.select(cur.includes(docId) ? cur.filter((x) => x !== docId) : [...cur, docId]);
        } else {
          store.select([docId]);
        }
        return;
      }
    }
    if (!e.shiftKey) store.select([]);
  }

  private apply3DBrushAt(e: PointerEvent): void {
    const doc = this.doc;
    if (!doc) return;
    const rect = this.renderer3d.canvas.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    const hit = this.renderer3d.pickWorldPoint(ndcX, ndcY);
    if (!hit) return;

    if (this.editTool.startsWith('sculpt-')) {
      const mode = this.editTool.replace('sculpt-', '') as TerrainBrushMode;
      const curTerrain = defaultTerrain3D({ ...doc.env3d?.terrain, enabled: true });
      const nextHeights = sculptTerrainHeights(curTerrain, hit.x, hit.z, this.brushRadius, this.brushStrength, mode);
      doc.setEnv3D({ terrain: { ...curTerrain, enabled: true, heights: nextHeights } }, `Sculpt 3D terrain (${mode})`);
      return;
    }

    // 3D Viewport TileMap Paint / Raise / Lower!
    const gx = Math.floor(hit.x);
    const gz = Math.floor(hit.z);
    if (gx < 0 || gz < 0 || gx >= doc.map.width || gz >= doc.map.height) return;
    if (this.editTool === 'paint-tile') {
      const tileId = store.state.options.tile || 1;
      doc.paint('Paint 3D tile', [{ x: gx, y: gz, patch: { tile: tileId } }]);
    } else if (this.editTool === 'raise-tile') {
      const curH = doc.map.getHeight(gx, gz);
      doc.paint('Raise 3D tile', [{ x: gx, y: gz, patch: { height: Math.min(12, curH + 1) } }]);
    } else if (this.editTool === 'lower-tile') {
      const curH = doc.map.getHeight(gx, gz);
      doc.paint('Lower 3D tile', [{ x: gx, y: gz, patch: { height: Math.max(0, curH - 1) } }]);
    }
  }

  setSnapSettings(patch: Partial<Snap3DSettings>): void {
    this.snap = { ...this.snap, ...patch };
    this.syncGizmoState();
  }

  /** Drop all selected 3D objects cleanly onto the TileMap / Terrain3D ground surface! */
  snapSelectionToSurface(): void {
    const doc = this.doc;
    const sel = [...store.state.selection];
    if (!doc || sel.length === 0) return;
    const round = (n: number): number => Math.round(n * 1000) / 1000;
    doc.updateEntities(sel, 'Snap 3D objects to ground', (e) => {
      const t3 = (e.components[C3D.Transform3D] as Transform3D | undefined) ?? makeTransform3D();
      const gy = round(sampleWorldGroundY(t3.x, t3.z, doc.map, doc.env3d?.terrain, 0));
      e.components[C3D.Transform3D] = { ...t3, y: gy };
      if (!t3.parent && e.components.transform) {
        const ti = e.components.transform as { x: number; y: number; h: number; facing: number };
        e.components.transform = { ...ti, h: round(gy / LEVEL_HEIGHT_3D) };
      }
    });
  }

  setEditTool3D(tool: Viewport3DEditTool): void {
    this.editTool = tool;
    this.orbit.enabled = tool === 'gizmo';
    this.syncGizmoState();
  }

  setBrushParams(radius: number, strength: number): void {
    this.brushRadius = Math.max(0.5, Math.min(20, radius));
    this.brushStrength = Math.max(0.05, Math.min(2, strength));
  }

  getBrushParams(): { radius: number; strength: number } {
    return { radius: this.brushRadius, strength: this.brushStrength };
  }

  setShowHelpers(on: boolean): void {
    this.showHelpers = on;
    this.renderer3d.setShowHelpers(on);
  }

  setShowNavMesh(on: boolean): void {
    this.showNavMesh = on;
    if (on && this.doc) {
      nav3dHub.build(this.editWorld, this.doc.map, this.doc.env3d?.terrain);
    }
    this.renderer3d.setShowNavMesh(on);
  }

  setCameraPreset(preset: CameraPreset3D): void {
    const doc = this.doc;
    const cx = doc ? doc.map.width / 2 : 8;
    const cz = doc ? doc.map.height / 2 : 8;

    const target = new THREE.Vector3(cx, 0.8, cz);
    if (preset === 'frame' && store.state.selection[0]) {
      const eid = this.entityIdByDocId.get(store.state.selection[0]);
      const obj = eid !== undefined ? this.renderer3d.getEntityObject(eid) : undefined;
      if (obj) {
        obj.getWorldPosition(target);
        target.y += 0.8;
      }
    }

    this.renderer3d.activeCamera = this.renderer3d.camera;
    this.orbit.target.copy(target);

    switch (preset) {
      case 'isometric':
        this.renderer3d.camera.position.set(target.x + 14, target.y + 14, target.z + 14);
        break;
      case 'top':
        this.renderer3d.camera.position.set(target.x, target.y + 22, target.z + 0.01);
        break;
      case 'front':
        this.renderer3d.camera.position.set(target.x, target.y + 2.5, target.z + 12);
        break;
      case 'frame':
        this.renderer3d.camera.position.set(target.x + 3.5, target.y + 2.4, target.z + 4.8);
        break;
      case 'perspective':
      default:
        this.renderer3d.camera.position.set(target.x + 9, target.y + 8.5, target.z + 12);
        break;
    }
    this.orbit.update();
  }

  setWireframe(on: boolean): void {
    this.wireframe = on;
    this.renderer3d.setWireframe(on);
  }

  setGridVisible(on: boolean): void {
    this.renderer3d.setGridVisible(on);
  }

  setLodHeatmap(on: boolean): void {
    this.renderer3d.setLodHeatmap(on);
  }

  setFreezeCulling(on: boolean): void {
    this.renderer3d.setFreezeCulling(on);
  }

  getStats(): RenderStats3D {
    return this.renderer3d.getStats();
  }

  private rebuildEditWorld(): void {
    const doc = this.doc;
    if (!doc) return;
    this.editWorld.clear();
    this.entityIdByDocId.clear();
    this.docIdByEntityId.clear();

    for (const data of doc.entities) {
      const e = this.editWorld.spawn({
        name: data.name,
        tags: data.tags,
        components: structuredClone(data.components),
      });
      e.set('meta', { sceneId: data.id });
      this.entityIdByDocId.set(data.id, e.id);
      this.docIdByEntityId.set(e.id, data.id);
    }
    this.editDirty = false;
  }

  private updateFlyCamera(dt: number): void {
    if (!this.rightMouseDown || this.flyKeys.size === 0) return;
    const speed = (this.flyKeys.has('shift') ? 18 : 8) * dt;
    const cam = this.renderer3d.camera;
    const forward = new THREE.Vector3();
    cam.getWorldDirection(forward);
    const right = new THREE.Vector3().crossVectors(forward, cam.up).normalize();
    const move = new THREE.Vector3();

    if (this.flyKeys.has('w')) move.add(forward);
    if (this.flyKeys.has('s')) move.sub(forward);
    if (this.flyKeys.has('d')) move.add(right);
    if (this.flyKeys.has('a')) move.sub(right);
    if (this.flyKeys.has('e')) move.y += 1;
    if (this.flyKeys.has('q')) move.y -= 1;

    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(speed);
      cam.position.add(move);
      this.orbit.target.add(move);
    }
  }

  /** The run and scene last drawn in Play, or null while editing. */
  private playShown: { play: object; scene: number } | null = null;
  /** The scene collecting elapsed time, including before its first draw. */
  private playPending: { play: object; scene: number } | null = null;

  private frame(dt: number, capture = false): boolean {
    // Explicit screenshots still draw while export is holding the scheduled frames.
    if (!capture && drawingHeld()) return false;
    if (store.state.renderMode !== '3d' || store.state.workspace !== 'world') return false;

    const now = drawingTime();
    if (!capture) this.pacer.poll(now);
    const play = getPlay();
    const playing = play && store.state.mode === 'play';
    if (!playing) {
      this.playPending = null;
      this.pendingPlaySeconds = 0;
    }
    if (this.playShown && !playing) {
      // back to editing: the edited scene's own look and objects
      this.playShown = null;
      this.renderer3d.resetScene();
      this.renderer3d.applyEnvironment(this.doc?.env3d);
      this.mapDirty = true;
      this.editDirty = true;
    }
    if (playing) {
      this.pendingEditSeconds = 0;
      const scene = play.session.sceneVersion;
      if (this.playPending?.play !== play || this.playPending.scene !== scene) {
        this.playPending = { play, scene };
        this.pendingPlaySeconds = 0;
      }
      const sceneChanged = this.playShown !== this.playPending;
      if (!play.runner.paused && play.sim.modal !== 'freeze') this.pendingPlaySeconds += dt;
      if (!capture && !this.pacer.ready('changed', now)) return false;

      this.orbit.enabled = false;
      this.gizmo.detach();
      this.gizmoHelper.visible = false;
      this.renderer3d.setSelection(null);

      if (sceneChanged) {
        this.playShown = this.playPending;
        this.renderer3d.resetScene();
        this.renderer3d.applyEnvironment(play.session.env3d);
      }
      if (play.sim.map) {
        this.renderer3d.syncMap(play.sim.map, this.tilesetFor(), false);
      }
      this.renderer3d.syncWorld(play.sim.world, this.pendingPlaySeconds, true);
      this.pendingPlaySeconds = 0;
      this.renderer3d.render();
      if (!capture) this.pacer.drawn(now);
      return true;
    }

    // Edit mode
    this.orbit.enabled = !this.draggingGizmo && !this.sculpting && this.editTool === 'gizmo';
    this.renderer3d.activeCamera = this.renderer3d.camera;

    if (this.doc) this.pendingEditSeconds += dt;
    this.updateFlyCamera(Math.min(0.1, dt));
    this.orbit.update();

    const activeInteraction =
      this.draggingGizmo ||
      this.sculpting ||
      this.rightMouseDown ||
      this.flyKeys.size > 0 ||
      (mocapHub.isTracking && Boolean(mocapHub.latestFrame)) ||
      this.liveEditMocapIds.size > 0;
    const needsSync = this.mapDirty || this.editDirty || activeInteraction;
    const wind = this.renderer3d.windActive;
    const needsRender = wind || needsSync || this.renderDirty || now - this.lastEditRender >= 500;
    if (!this.saidSlow && this.pacer.frameMs > 200) {
      this.saidSlow = true; // once, for a report of a slow editor (and the end-to-end logs)
      console.info(`[3D view] a frame takes ${Math.round(this.pacer.frameMs)} ms here: drawing less often while nothing changes.`);
    }
    if (!capture && !needsRender) return false;
    const reason: FrameReason = activeInteraction || this.cameraMoved ? 'moving' : needsSync || this.renderDirty ? 'changed' : 'ambient';
    if (!capture && !this.pacer.ready(reason, now)) return false; // (what is marked stays marked)
    this.renderDirty = false;
    this.cameraMoved = false;
    this.lastEditRender = now;

    const doc = this.doc;
    if (doc) {
      if (this.mapDirty) {
        this.renderer3d.syncMap(doc.map, this.tilesetFor(), true);
        if (this.wireframe) this.renderer3d.setWireframe(true);
        this.mapDirty = false;
      }
      if (this.editDirty && !this.draggingGizmo) {
        this.rebuildEditWorld();
        this.renderer3d.syncWorld(this.editWorld, this.pendingEditSeconds, false);
        this.pendingEditSeconds = 0;
        this.syncGizmoState();
      } else if (!this.draggingGizmo) {
        // Still advance 3D particles & live Mocap preview while editing!
        const live = mocapHub.isTracking ? mocapHub.latestFrame : null;
        const activeNow = new Set<number>();
        if (live) {
          for (const e of this.editWorld.all()) {
            const m = e.get<{ trackBody?: boolean; trackFace?: boolean; rootMotion?: boolean }>('mocapAvatar');
            if (m) {
              activeNow.add(e.id);
              this.liveEditMocapIds.add(e.id);
              this.renderer3d.applyMocapPose(e.id, live.pose, {
                body: m.trackBody !== false,
                face: m.trackFace !== false,
                rootMotion: m.rootMotion !== false,
              });
            }
          }
        }
        for (const id of [...this.liveEditMocapIds]) {
          if (!activeNow.has(id)) {
            this.liveEditMocapIds.delete(id);
            this.renderer3d.clearMocapPose(id);
          }
        }
        this.renderer3d.syncWorld(this.editWorld, this.pendingEditSeconds, false);
        this.pendingEditSeconds = 0;
      }
    }

    if (this.gizmo?.object && !this.isInSceneGraph(this.gizmo.object)) {
      this.syncGizmoState();
    }
    this.renderer3d.render();
    if (!capture) this.pacer.drawn(now);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.unsubDoc?.();
    this.unsubStore?.();
    this.unsubMocapPose?.();
    this.unsubMocapClear?.();
    this.liveEditMocapIds.clear();
    for (const fn of this.cleanup) fn();
    this.gizmo.dispose();
    this.orbit.dispose();
    this.renderer3d.dispose();
  }
}
