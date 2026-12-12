import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  C3D,
  LEVEL_HEIGHT_3D,
  Renderer3D,
  World,
  makeTransform3D,
  mocapHub,
  tilesetFromList,
  type EntityData,
  type RenderStats3D,
  type TileSet,
  type Transform3D,
} from '@tilewright/runtime';
import type { EditorDoc } from '../model/doc';
import { store, type GizmoMode } from '../app/store';
import { api, joinPath } from '../project/api';
import { getPlay, isTyping } from './controller';

const RAD2DEG = 180 / Math.PI;

export type CameraPreset3D = 'perspective' | 'isometric' | 'top' | 'front' | 'frame';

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

  constructor() {
    this.renderer3d = new Renderer3D({
      antialias: true,
      loadAssetBytes: async (relPath: string) => {
        const dir = store.state.project?.dir;
        if (!dir) return null;
        try {
          return await api().fs.readBinary(joinPath(dir, ...relPath.split('/')));
        } catch {
          return null;
        }
      },
    });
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

    // TransformControls (3D Move / Rotate / Scale gizmo)
    this.gizmo = new TransformControls(this.renderer3d.camera, this.renderer3d.canvas);
    this.gizmo.setSize(0.85);
    this.gizmoHelper = this.gizmo.getHelper();
    this.renderer3d.overlayGroup.add(this.gizmoHelper);

    this.gizmo.addEventListener('dragging-changed', (ev) => {
      const dragging = Boolean((ev as { value?: unknown }).value);
      this.draggingGizmo = dragging;
      this.orbit.enabled = !dragging;
      if (!dragging) {
        this.commitGizmoTransform();
      }
    });

    // Subscribe to AI Mocap runtime pose updates (Play mode!)
    this.unsubMocapPose = mocapHub.onEntityPose((entityId, pose, opts) => {
      this.renderer3d.applyMocapPose(entityId, pose, opts);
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
      if (e.button === 0) this.pointerDownPos = { x: e.clientX, y: e.clientY };
    });

    on(window, 'pointerup', (e: PointerEvent) => {
      if (e.button === 2) this.rightMouseDown = false;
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
      if (isTyping(e)) return;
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
      if (w > 0 && h > 0) this.renderer3d.resize(w, h);
    });
    ro.observe(host);
    this.cleanup.push(() => ro.disconnect());

    this.unsubStore = store.subscribe(() => this.onStoreChange());
    if (store.doc) this.setDoc(store.doc);
    this.syncGizmoState();

    this.lastTime = performance.now();
    const tick = (now: number): void => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private tilesetFor(): TileSet | undefined {
    const list = store.state.project?.project.tileset;
    return list && list.length > 0 ? tilesetFromList(list) : undefined;
  }

  setDoc(doc: EditorDoc | null): void {
    if (this.doc === doc) return;
    this.unsubDoc?.();
    this.doc = doc;
    if (doc) {
      this.unsubDoc = doc.subscribe((ev) => {
        if (ev.type === 'cells' || ev.type === 'map' || ev.type === 'tiles') this.mapDirty = true;
        if (ev.type === 'meta') {
          this.renderer3d.applyEnvironment(doc.env3d);
          this.mapDirty = true;
        }
        this.editDirty = true;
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
    this.syncGizmoState();
    this.editDirty = true;
  }

  private syncGizmoState(): void {
    const mode = store.state.mode;
    const gm: GizmoMode = store.state.gizmoMode;
    const space = store.state.gizmoSpace;

    this.gizmo.setSpace(space);
    if (mode === 'play' || gm === 'select') {
      this.gizmo.detach();
      this.gizmoHelper.visible = false;
      this.renderer3d.setSelection(null);
      return;
    }

    this.gizmo.setMode(gm);
    const selDocId = store.state.selection[0];
    const entityId = selDocId ? this.entityIdByDocId.get(selDocId) : undefined;
    if (entityId !== undefined) {
      const obj = this.renderer3d.getEntityObject(entityId);
      if (obj) {
        this.gizmo.attach(obj);
        this.gizmoHelper.visible = true;
        this.renderer3d.setSelection(entityId);
        return;
      }
    }
    this.gizmo.detach();
    this.gizmoHelper.visible = false;
    this.renderer3d.setSelection(null);
  }

  private commitGizmoTransform(): void {
    const doc = this.doc;
    const selId = store.state.selection[0];
    if (!doc || !selId) return;
    const entityId = this.entityIdByDocId.get(selId);
    if (entityId === undefined) return;
    const obj = this.renderer3d.getEntityObject(entityId);
    if (!obj) return;

    const round = (n: number): number => Math.round(n * 1000) / 1000;
    const pos = obj.position;
    const rot = obj.rotation;
    const scl = obj.scale;

    doc.updateEntities([selId], 'Transform 3D object', (e: EntityData) => {
      const prev = (e.components[C3D.Transform3D] as Transform3D | undefined) ?? makeTransform3D();
      const next: Transform3D = {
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
      };
      e.components[C3D.Transform3D] = next;
      // Keep 2D isometric Transform in sync if root node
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
        store.select([docId]);
        return;
      }
    }
    store.select([]);
  }

  setCameraPreset(preset: CameraPreset3D): void {
    const doc = this.doc;
    const cx = doc ? doc.map.width / 2 : 8;
    const cz = doc ? doc.map.height / 2 : 8;

    let target = new THREE.Vector3(cx, 0.8, cz);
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

  private frame(dt: number): void {
    if (store.state.renderMode !== '3d' || store.state.workspace !== 'world') return;

    const play = getPlay();
    if (play && store.state.mode === 'play') {
      // Live Play-in-3D mode powered by Tilewright's full Simulation!
      this.orbit.enabled = false;
      this.gizmo.detach();
      this.gizmoHelper.visible = false;
      this.renderer3d.setSelection(null);

      if (play.sim.map) {
        this.renderer3d.syncMap(play.sim.map, this.tilesetFor(), false);
      }
      this.renderer3d.syncWorld(play.sim.world, dt, true);
      this.renderer3d.render();
      return;
    }

    // Edit mode
    this.orbit.enabled = !this.draggingGizmo;
    this.renderer3d.activeCamera = this.renderer3d.camera;

    const doc = this.doc;
    if (doc) {
      if (this.mapDirty) {
        this.renderer3d.syncMap(doc.map, this.tilesetFor(), true);
        if (this.wireframe) this.renderer3d.setWireframe(true);
        this.mapDirty = false;
      }
      if (this.editDirty && !this.draggingGizmo) {
        this.rebuildEditWorld();
        this.renderer3d.syncWorld(this.editWorld, dt, false);
        this.syncGizmoState();
      } else if (!this.draggingGizmo) {
        // Still advance 3D particles & live Mocap preview while editing!
        const live = mocapHub.latestFrame;
        if (live) {
          for (const e of this.editWorld.all()) {
            const m = e.get<{ trackBody?: boolean; trackFace?: boolean; rootMotion?: boolean }>('mocapAvatar');
            if (m) {
              this.renderer3d.applyMocapPose(e.id, live.pose, {
                body: m.trackBody !== false,
                face: m.trackFace !== false,
                rootMotion: m.rootMotion !== false,
              });
            }
          }
        }
        this.renderer3d.syncWorld(this.editWorld, dt, false);
      }
    }

    this.updateFlyCamera(dt);
    this.orbit.update();
    this.renderer3d.render();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.unsubDoc?.();
    this.unsubStore?.();
    this.unsubMocapPose?.();
    for (const fn of this.cleanup) fn();
    this.gizmo.dispose();
    this.orbit.dispose();
    this.renderer3d.dispose();
  }
}
