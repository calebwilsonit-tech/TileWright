import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { ClothSurface, tuckUnder, type Tucked } from './cloth-layers';
import { fitFor, readGarment, rememberGarment, resolveOutfit, type GarmentData, type GarmentFit } from './garment';
import { applyLooks3D, isInkLine3D } from './looks3d';

/** The joints that tell one body from another. */
const JOINTS = ['hips', 'neck', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot'];
/** What of a frame may go into dressing somebody, in milliseconds: nobody should see a hitch when clothes are changed. */
const SLICE = 5;

export interface OutfitHost {
  read(path: string): Promise<Uint8Array | null>;
  parse(bytes: Uint8Array): Promise<GLTF>;
  /** Called for every garment mesh before it is shown. */
  prepare(root: THREE.Object3D): void;
  /** The clothes have been changed. */
  changed?(): void;
}

/** What became of an outfit, for whoever wants to tell the user. */
export interface OutfitState {
  /** The garments that are worn now, from the skin outwards. */
  worn: string[];
  /** Garments that could not be put on, and why. */
  missing: { garment: string; why: string }[];
  busy: boolean;
}

interface Piece {
  path: string;
  data: GarmentData;
  fit: GarmentFit;
}

type Loaded = Piece & { model: THREE.Object3D };

interface Level {
  root: THREE.Object3D;
  /** The body's own meshes and what they looked like undressed. */
  own: { mesh: THREE.SkinnedMesh; position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute; index: THREE.BufferAttribute }[];
  added: THREE.Object3D[];
  rest: number;
}

const pause = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

const skinnedIn = (root: THREE.Object3D): THREE.SkinnedMesh[] => {
  const out: THREE.SkinnedMesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh && !isInkLine3D(m) && m.geometry.index) out.push(m);
  });
  return out;
};

/** Where a skeleton's joints stand when nothing moves it, in millimetres. */
export function jointsOf(root: THREE.Object3D): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {};
  const m = new THREE.Matrix4();
  for (const mesh of skinnedIn(root)) {
    mesh.skeleton.bones.forEach((bone, i) => {
      const inverse = mesh.skeleton.boneInverses[i];
      if (!inverse || out[bone.name] || !JOINTS.includes(bone.name)) return;
      const e = m.copy(inverse).invert().elements;
      out[bone.name] = [e[12]! * 1000, e[13]! * 1000, e[14]! * 1000];
    });
  }
  return out;
}

/** Draw a mesh with some corners moved and fewer triangles. Its geometry stays the same one, so its face shapes, the ink round it and its skin weights do too. */
function reshape(geometry: THREE.BufferGeometry, t: Tucked): void {
  if (t.moved) geometry.setAttribute('position', new THREE.BufferAttribute(t.position, 3));
  geometry.setIndex(new THREE.BufferAttribute(t.index, 1));
}

/** Plain numbers of an attribute, whatever it is stored as. */
function numbers(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): ArrayLike<number> {
  if ((a as THREE.BufferAttribute).isBufferAttribute && !a.normalized && a.array instanceof Float32Array) return a.array;
  const out = new Float32Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
  return out;
}

/** Hang a garment's meshes on a body's bones, by their names. False: this body lacks some of them. */
export function bindGarment(garment: THREE.Object3D, body: THREE.SkinnedMesh): THREE.SkinnedMesh[] | null {
  const bones = new Map(body.skeleton.bones.map((b) => [b.name, b]));
  const meshes = skinnedIn(garment);
  if (!meshes.length || meshes.some((m) => m.skeleton.bones.some((b) => !bones.has(b.name)))) return null;
  for (const m of meshes) {
    m.bind(new THREE.Skeleton(m.skeleton.bones.map((b) => bones.get(b.name)!), m.skeleton.boneInverses.map((x) => x.clone())), body.bindMatrix.clone());
    m.bindMode = body.bindMode;
  }
  return meshes;
}

/**
 * What a character wears. The body stays as it is; clothes are put on and taken off while the game runs. Whatever was worn stays on until
 * the new outfit is ready, and what the clothes hide of the body, and of each other, is not drawn.
 */
export class Outfit3D {
  private readonly levels: Level[] = [];
  private wanted: readonly string[] = [];
  private signature = '';
  private run = 0;
  private gone = false;
  private pieces: Piece[] = [];
  private readonly joints: Record<string, [number, number, number]>;
  readonly state: OutfitState = { worn: [], missing: [], busy: false };

  constructor(
    private readonly body: string,
    root: THREE.Object3D,
    private readonly host: OutfitHost,
  ) {
    this.joints = jointsOf(root);
    this.levels.push(this.level(root));
  }

  /** A lighter copy of the body has arrived; it is dressed like the first. `tier`: 1 or 2. */
  addLevel(tier: number, root: THREE.Object3D): void {
    this.levels[tier] = this.level(root);
    const run = this.run;
    // while it is being dressed anyway, its turn comes
    if (!this.state.busy && this.pieces.length) void this.dressLevel(tier, this.pieces, () => !this.gone && run === this.run);
  }

  /** Ask as often as you like: nothing happens until the list changes. */
  wear(outfit: readonly string[] | undefined): void {
    const list = [...new Set(outfit ?? [])];
    const signature = JSON.stringify(list);
    if (signature === this.signature) return;
    this.signature = signature;
    this.wanted = list;
    this.start();
  }

  /** Look at the files again: a garment was made anew. */
  refresh(): void {
    if (this.wanted.length) this.start();
  }

  dispose(): void {
    this.gone = true;
    this.run++;
    for (const level of this.levels) if (level) this.strip(level);
    this.pieces = [];
  }

  private level(root: THREE.Object3D): Level {
    return { root, own: skinnedIn(root).map((mesh) => ({ mesh, position: mesh.geometry.attributes.position!, index: mesh.geometry.index! })), added: [], rest: root.position.y };
  }

  private start(): void {
    const run = ++this.run;
    this.state.busy = true;
    void this.dress(run).catch((e: unknown) => {
      if (run === this.run) console.warn(`The outfit could not be put on: ${e instanceof Error ? e.message : String(e)}`);
    }).finally(() => {
      if (run === this.run) this.state.busy = false;
    });
  }

  private strip(level: Level): void {
    for (const o of level.added) {
      o.parent?.remove(o);
      o.traverse((x) => {
        const m = x as THREE.SkinnedMesh;
        if (!m.isMesh) return;
        if (!isInkLine3D(m)) m.geometry.dispose();
        if (m.isSkinnedMesh) m.skeleton.dispose();
        for (const mat of [m.material].flat()) {
          for (const v of Object.values(mat)) if ((v as THREE.Texture | null)?.isTexture && !(v as THREE.DataTexture).isDataTexture) (v as THREE.Texture).dispose();
          mat.dispose();
        }
      });
    }
    level.added = [];
    for (const { mesh, position, index } of level.own) {
      mesh.geometry.setAttribute('position', position);
      mesh.geometry.setIndex(index);
    }
    level.root.position.y = level.rest;
  }

  private async dress(run: number): Promise<void> {
    const current = (): boolean => !this.gone && run === this.run;
    const missing: OutfitState['missing'] = [];
    const found = (await Promise.all(this.wanted.map(async (path) => {
      const bytes = await this.host.read(path).catch(() => null);
      let data: GarmentData | null = null;
      try {
        data = bytes && readGarment(JSON.parse(new TextDecoder().decode(bytes)));
      } catch { /* not a garment */ }
      if (!data) return void missing.push({ garment: path, why: 'There is no such garment.' });
      rememberGarment(path, data);
      return { path, data, slot: data.slot, layer: data.layer };
    }))).filter((x) => x !== undefined);
    const pieces: Piece[] = [];
    for (const { path, data } of resolveOutfit(found)) {
      const fit = fitFor(data, this.body, this.joints);
      if (fit) pieces.push({ path, data, fit });
      else missing.push({ garment: path, why: `${data.name} was not made for this body. Make it fit with fit_garment.` });
    }
    for (let i = 0; i < 3 && current(); i++) {
      const loaded = await this.dressLevel(i, pieces, current, i ? undefined : missing);
      if (i || !loaded || !current()) continue;
      this.pieces = pieces;
      this.state.worn = loaded;
      this.state.missing = missing;
      for (const m of missing) console.warn(`${m.garment}: ${m.why}`);
      this.host.changed?.();
    }
  }

  /** What is worn on it afterwards, or null when it was not dressed. */
  private async dressLevel(i: number, pieces: Piece[], current: () => boolean, missing?: OutfitState['missing']): Promise<string[] | null> {
    const level = this.levels[i];
    if (!level) return null;
    const loaded: Loaded[] = [];
    for (const p of pieces) {
      const file = i && p.fit.levels >= i ? p.fit.model.replace(/\.glb$/i, `-lod${i}.glb`) : p.fit.model;
      const bytes = await this.host.read(file).catch(() => null);
      const gltf = bytes && (await this.host.parse(bytes).catch(() => null));
      if (gltf) loaded.push({ ...p, model: gltf.scene });
      else missing?.push({ garment: p.path, why: `Its model ${file} cannot be read.` });
    }
    if (!current()) return null;
    return this.put(level, loaded, current, missing);
  }

  /** Dress one level in what was loaded for it, all in one go once everything is worked out. */
  private async put(level: Level, pieces: Loaded[], current: () => boolean, missing?: OutfitState['missing']): Promise<string[] | null> {
    const first = level.own[0]?.mesh;
    if (!first) return null;
    let clock = performance.now();
    const finish = async (steps: Generator<void, Tucked>): Promise<Tucked | null> => {
      for (;;) {
        const { value, done } = steps.next();
        if (done) return value;
        if (performance.now() - clock > SLICE) {
          await pause();
          if (!current()) return null;
          clock = performance.now();
        }
      }
    };
    const worn = pieces.flatMap((p) => {
      const meshes = bindGarment(p.model, first);
      if (!meshes) missing?.push({ garment: p.path, why: `${p.data.name} has bones this body lacks.` });
      return meshes ? [{ p, meshes }] : [];
    });
    // one size for all distances: a small creature's clothes lie nearer to it
    const j = this.joints;
    const size = j.leftUpperArm && j.leftUpperLeg ? Math.min(Math.max((j.leftUpperArm[1] - j.leftUpperLeg[1]) / 502, 0.05), 4) : 1;
    const surfaces: ClothSurface[][] = [];
    for (const { meshes } of worn) {
      surfaces.push(meshes.map(({ geometry: g }) => new ClothSurface(numbers(g.attributes.position!), g.index!.array, g.attributes._edge && numbers(g.attributes._edge))));
      if (performance.now() - clock > SLICE) {
        await pause();
        clock = performance.now();
      }
    }
    // from the outside in: a shirt goes under the jacket first, and what is left of it over the trousers
    const changes: [THREE.BufferGeometry, Tucked][] = [];
    for (let i = worn.length - 2; i >= 0; i--) {
      const over = surfaces.slice(i + 1).flat();
      for (const [k, mesh] of worn[i]!.meshes.entries()) {
        const g = mesh.geometry;
        const edge = g.attributes._edge && numbers(g.attributes._edge);
        const t = await finish(tuckUnder({ position: numbers(g.attributes.position!), normal: numbers(g.attributes.normal!), index: g.index!.array, edge }, over, 0.03, size));
        if (!t) return null;
        if (t.moved) surfaces[i]![k] = new ClothSurface(t.position, g.index!.array, edge);
        if (t.moved || t.hidden) changes.push([g, t]);
      }
    }
    const all = surfaces.flat();
    if (all.length) {
      for (const { mesh, position, index } of level.own) {
        const g = mesh.geometry;
        const t = await finish(tuckUnder({ position: numbers(position), normal: numbers(g.attributes.normal!), index: index.array }, all, 0.006, size));
        if (!t) return null;
        if (t.moved || t.hidden) changes.push([g, t]);
      }
    }
    if (!current()) return null;
    this.strip(level);
    for (const [g, t] of changes) reshape(g, t);
    for (const { meshes } of worn) {
      for (const m of meshes) {
        m.removeFromParent();
        m.frustumCulled = first.frustumCulled;
        first.parent!.add(m);
        level.added.push(m);
        applyLooks3D(m);
        this.host.prepare(m);
      }
    }
    level.root.position.y = level.rest + Math.max(0, ...worn.map((x) => x.p.fit.lift)) * level.root.scale.y;
    return worn.map((x) => x.p.path);
  }
}
