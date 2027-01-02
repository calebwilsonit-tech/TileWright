import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { ClothSurface, restOn, tuckUnder, type Cling, type Layer, type Tucked } from './cloth-layers';
import { GARMENT_JOINTS, fitFor, readGarment, rememberGarment, resolveOutfit, type GarmentData, type GarmentFit } from './garment';
import { applyLooks3D, isInkLine3D } from './looks3d';
import { applyLining3D } from './realism3d';

/** What of a frame may go into dressing somebody, in milliseconds: nobody should see a hitch when clothes are changed. */
const SLICE = 5;

export interface OutfitHost {
  read(path: string): Promise<Uint8Array | null>;
  parse(bytes: Uint8Array): Promise<GLTF>;
  /** Called for every garment mesh before it is shown. */
  prepare(root: THREE.Object3D, kind: string): void;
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

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

/** The four bones of every corner, by the body's bones, and how much it goes with each. */
interface Hung {
  bones: Uint16Array;
  much: Float32Array;
}

/** One of the body's own meshes, and what it is undressed. */
interface Own {
  mesh: THREE.SkinnedMesh;
  position: Attribute;
  index: THREE.BufferAttribute;
  skinIndex: Attribute;
  skinWeight: Attribute;
  /**
   * What is drawn instead once clothes have changed it, written again with every change. three.js frees the buffers a geometry has when
   * it is disposed of and no others, so a new one for every change would stay on the graphics card for good.
   */
  live?: { position: THREE.BufferAttribute; index: THREE.BufferAttribute; skinIndex: THREE.BufferAttribute; skinWeight: THREE.BufferAttribute };
}

interface Level {
  root: THREE.Object3D;
  own: Own[];
  added: THREE.Object3D[];
  /** How high it stands barefoot. */
  rest: number;
  /** What it was last dressed in. */
  wears?: readonly Piece[];
}

interface PreparedOutfit {
  worn: string[];
  apply(): void;
  discard(): void;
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
      if (!inverse || out[bone.name] || !GARMENT_JOINTS.includes(bone.name)) return;
      const e = m.copy(inverse).invert().elements;
      out[bone.name] = [e[12]! * 1000, e[13]! * 1000, e[14]! * 1000];
    });
  }
  return out;
}

interface Change {
  mesh: THREE.SkinnedMesh;
  /** Said of the body's own meshes only. */
  own?: Own;
  tucked?: Tucked;
  hung?: Hung;
}

function write(to: THREE.BufferAttribute, from: ArrayLike<number>): void {
  to.array.set(from);
  to.needsUpdate = true;
}

/** The buffers of a body's mesh that clothes may change. */
function live(own: Own): NonNullable<Own['live']> {
  if (own.live) return own.live;
  const { geometry } = own.mesh;
  geometry.dispose(); // where it has been drawn already: its own buffers are not drawn any more. What stays is sent again.
  own.live = {
    position: new THREE.BufferAttribute(Float32Array.from(numbers(own.position)), 3),
    index: new THREE.BufferAttribute(own.index.array.slice(), 1),
    skinIndex: new THREE.BufferAttribute(Uint16Array.from(numbers(own.skinIndex)), 4),
    skinWeight: new THREE.BufferAttribute(Float32Array.from(numbers(own.skinWeight)), 4),
  };
  geometry.setAttribute('position', own.live.position);
  geometry.setAttribute('skinIndex', own.live.skinIndex);
  geometry.setAttribute('skinWeight', own.live.skinWeight);
  geometry.setIndex(own.live.index);
  return own.live;
}

/** As it is undressed. */
function bare(own: Own): void {
  if (!own.live) return;
  write(own.live.position, numbers(own.position));
  write(own.live.index, own.index.array);
  write(own.live.skinIndex, numbers(own.skinIndex));
  write(own.live.skinWeight, numbers(own.skinWeight));
  own.mesh.geometry.setDrawRange(0, Infinity);
}

/** Free a garment's model: one that was taken off, or that was never put on. */
function discard(model: THREE.Object3D): void {
  model.parent?.remove(model);
  model.traverse((x) => {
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

/** Draw a mesh with some corners moved, fewer triangles, or hung on other bones. Its geometry stays the same one, so its face shapes and the ink round it do too. */
function reshape({ mesh, own: body, tucked: t, hung }: Change, all: Map<string, number>): void {
  const { geometry } = mesh;
  const boned = (h: Hung): Uint16Array => {
    const own = new Uint16Array(all.size);
    mesh.skeleton.bones.forEach((b, i) => (own[all.get(b.name)!] = i));
    return h.bones.map((b) => own[b]!);
  };
  if (body) {
    const to = live(body);
    if (t?.moved) write(to.position, t.position);
    if (t) {
      write(to.index, t.index);
      geometry.setDrawRange(0, t.index.length);
    }
    if (hung) {
      write(to.skinIndex, boned(hung));
      write(to.skinWeight, hung.much);
    }
    return;
  }
  // a garment is new, and nothing of it has been drawn yet
  if (t?.moved) geometry.setAttribute('position', new THREE.BufferAttribute(t.position, 3));
  if (t) geometry.setIndex(new THREE.BufferAttribute(t.index, 1));
  if (!hung) return;
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(boned(hung), 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(hung.much, 4));
}

/** What a mesh hangs on, counted by the names of the body's bones. */
function hungOn(mesh: THREE.SkinnedMesh, skinIndex: Attribute, skinWeight: Attribute, all: Map<string, number>): Hung {
  const names = mesh.skeleton.bones.map((b) => all.get(b.name) ?? 0);
  return { bones: Uint16Array.from(numbers(skinIndex), (i) => names[i] ?? 0), much: Float32Array.from(numbers(skinWeight)) };
}

/** The same with some corners going along with what they cling to: the four bones that count most. */
function along(hung: Hung, cling: readonly Cling[], cloth: readonly Hung[]): Hung {
  const bones = hung.bones.slice(), much = hung.much.slice();
  const sum = new Map<number, number>();
  for (const c of cling) {
    sum.clear();
    const add = (from: Hung, corner: number, share: number): void => {
      for (let k = corner * 4; k < corner * 4 + 4; k++) if (from.much[k]! > 0) sum.set(from.bones[k]!, (sum.get(from.bones[k]!) ?? 0) + from.much[k]! * share);
    };
    add(hung, c.corner, 1 - c.much);
    for (let k = 0; k < 3; k++) add(cloth[c.cloth]!, c.corners[k]!, c.much * c.shares[k]!);
    const most = [...sum].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = most.reduce((n, [, w]) => n + w, 0) || 1;
    for (let k = 0; k < 4; k++) {
      bones[c.corner * 4 + k] = most[k]?.[0] ?? 0;
      much[c.corner * 4 + k] = (most[k]?.[1] ?? 0) / total;
    }
  }
  return { bones, much };
}

/** Plain numbers of an attribute, whatever it is stored as. */
function numbers(a: Attribute): ArrayLike<number> {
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
  private signature = '[]';
  private run = 0;
  /** The last change of clothes, until it is done. */
  private running: Promise<void> = Promise.resolve();
  private gone = false;
  /** What the body wears; the lighter copies follow it. */
  private pieces: readonly Piece[] = [];
  private arriving = false;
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

  /** True until somebody who arrived with clothes has them on: they should not be seen before. */
  get waiting(): boolean {
    return this.arriving;
  }

  /** A lighter copy of the body has arrived. It wears what the first does once this is done, and should not be seen before. `tier`: 1 or 2. */
  async addLevel(tier: number, root: THREE.Object3D): Promise<void> {
    const level = this.level(root);
    // it was put where the first stands now, which may be on the soles of boots
    level.root.position.y = level.rest = this.levels[0]!.rest;
    this.levels[tier] = level;
    while (!this.gone) {
      const run = this.run;
      const current = () => !this.gone && run === this.run;
      await this.running;
      if (!current()) continue;
      const pieces = this.pieces;
      if (level.wears === pieces || !pieces.length) return;
      const prepared = await this.prepareLevel(tier, level, pieces, current);
      if (!current()) {
        prepared?.discard();
        continue;
      }
      prepared?.apply();
      this.host.changed?.();
      return;
    }
  }

  /** Ask as often as you like: nothing happens until the list changes. `arriving`: whoever wears it has not been seen yet. */
  wear(outfit: readonly string[] | undefined, arriving = false): void {
    const list = [...new Set(outfit ?? [])];
    const signature = JSON.stringify(list);
    if (signature === this.signature) return;
    this.signature = signature;
    this.wanted = list;
    this.arriving ||= arriving;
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
    const own = skinnedIn(root).map((mesh) => {
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      return { mesh, position: position!, index: mesh.geometry.index!, skinIndex: skinIndex!, skinWeight: skinWeight! };
    });
    return { root, own, added: [], rest: root.position.y };
  }

  private start(): void {
    const run = ++this.run;
    this.state.busy = true;
    this.running = this.dress(run).catch((e: unknown) => {
      if (run === this.run) console.warn(`The outfit could not be put on: ${e instanceof Error ? e.message : String(e)}`);
    }).finally(() => {
      if (run === this.run) this.state.busy = this.arriving = false;
    });
  }

  private strip(level: Level): void {
    level.added.forEach(discard);
    level.added = [];
    level.own.forEach(bare);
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
    if (!current()) return;
    const levels = this.levels.slice();
    const results = await Promise.allSettled(levels.map((level, tier) =>
      this.prepareLevel(tier, level, pieces, current, tier === 0 ? missing : undefined)));
    const prepared = results.map((r) => r.status === 'fulfilled' ? r.value : null);
    try {
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      if (!current() || !prepared[0]) return;
      // Publish every prepared tier together. Switching detail during a change must keep showing the same clothes.
      for (const [tier, level] of levels.entries()) {
        const update = prepared[tier];
        if (!update) continue;
        update.apply();
        level.wears = pieces;
      }
      this.pieces = pieces;
      this.arriving = false;
      this.state.worn = prepared[0].worn;
      this.state.missing = missing;
      for (const m of missing) console.warn(`${m.garment}: ${m.why}`);
      this.host.changed?.();
    } finally {
      for (const update of prepared) update?.discard();
    }
  }

  /** Load and fit the clothes for a tier before changing any visible geometry. */
  private async prepareLevel(i: number, level: Level, pieces: readonly Piece[], current: () => boolean, missing?: OutfitState['missing']): Promise<PreparedOutfit | null> {
    const loaded: Loaded[] = [];
    let prepared: PreparedOutfit | null = null;
    try {
      // Overlap independent asset reads. Promise.all preserves layer order even if boots load last.
      const models = await Promise.all(pieces.map(async (p) => {
        let model: THREE.Object3D | undefined;
        // without its lighter copy it is worn as it is: better than not at all
        for (const file of [...(i && p.fit.levels >= i ? [p.fit.model.replace(/\.glb$/i, `-lod${i}.glb`)] : []), p.fit.model]) {
          if (model || !current()) continue;
          const bytes = await this.host.read(file).catch(() => null);
          if (bytes && current()) model = (await this.host.parse(bytes).catch(() => null))?.scene;
        }
        return model;
      }));
      for (const [index, p] of pieces.entries()) {
        const model = models[index];
        if (model) loaded.push({ ...p, model });
        else if (current()) missing?.push({ garment: p.path, why: `Its model ${p.fit.model} cannot be read.` });
      }
      if (!current()) return null; // finally discards every model that completed before cancellation
      return (prepared = await this.fitLevel(level, loaded, current, missing));
    } finally {
      if (!prepared) for (const l of loaded) discard(l.model);
    }
  }

  private async fitLevel(level: Level, pieces: Loaded[], current: () => boolean, missing?: OutfitState['missing']): Promise<PreparedOutfit | null> {
    const first = level.own[0]?.mesh;
    if (!first) return null;
    let clock = performance.now();
    const finish = async <T>(steps: Generator<void, T>): Promise<T | null> => {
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
      if (meshes) return [{ p, meshes }];
      missing?.push({ garment: p.path, why: `${p.data.name} has bones this body lacks.` });
      discard(p.model);
      return [];
    });
    // one size for all distances: a small creature's clothes lie nearer to it
    const j = this.joints;
    const size = j.leftUpperArm && j.leftUpperLeg ? Math.min(Math.max((j.leftUpperArm[1] - j.leftUpperLeg[1]) / 502, 0.05), 4) : 1;
    const all = new Map(first.skeleton.bones.map((b, i) => [b.name, i]));
    /** A garment's mesh as it is so far: moved under what lies over it, hung on what it clings to. */
    const layers = worn.map(({ p, meshes }) => meshes.map((mesh) => {
      const { position, normal, _edge, skinIndex, skinWeight } = mesh.geometry.attributes;
      const layer: Layer = { position: numbers(position!), normal: numbers(normal!), index: mesh.geometry.index!.array, edge: _edge && numbers(_edge) };
      return { mesh, slot: p.data.slot, layer, surface: new ClothSurface(layer.position, layer.index, layer.edge), hung: hungOn(mesh, skinIndex!, skinWeight!, all) };
    }));
    if (performance.now() - clock > SLICE) {
      await pause();
      if (!current()) return null;
      clock = performance.now();
    }
    // a trouser leg rests on the boot under it, before anything goes along with the trousers
    const feet = layers.flat().filter((l) => l.slot === 'feet');
    const changes: Change[] = [];
    for (const l of feet.length ? layers.flat() : []) {
      if (l.slot !== 'legs') continue;
      const cling = await finish(restOn(l.layer, feet.map((f) => f.surface), size));
      if (!cling) return null;
      l.hung = along(l.hung, cling, feet.map((f) => f.hung));
      changes.push({ mesh: l.mesh, hung: l.hung });
    }
    // from the outside in: a shirt goes under the jacket first, and what is left of it over the trousers
    for (let i = layers.length - 2; i >= 0; i--) {
      const over = layers.slice(i + 1).flat();
      for (const l of layers[i]!) {
        const t = await finish(tuckUnder(l.layer, over.map((o) => o.surface), 0.05, size));
        if (!t) return null;
        if (t.moved) l.surface = new ClothSurface(t.position, l.layer.index, l.layer.edge);
        // a boot is stiff: it goes with nothing but the foot
        if (l.slot !== 'feet' && t.cling.length) l.hung = along(l.hung, t.cling, over.map((o) => o.hung));
        changes.push({ mesh: l.mesh, tucked: t, hung: l.hung });
      }
    }
    const over = layers.flat();
    if (over.length) {
      for (const own of level.own) {
        const { mesh, position, index, skinIndex, skinWeight } = own;
        const t = await finish(tuckUnder({ position: numbers(position), normal: numbers(mesh.geometry.attributes.normal!), index: index.array }, over.map((o) => o.surface), 0.006, size));
        if (!t) return null;
        if (!t.moved && !t.hidden && !t.cling.length) continue;
        const knows = mesh.skeleton.bones.length === all.size && mesh.skeleton.bones.every((b) => all.has(b.name));
        changes.push({ mesh, own, tucked: t, hung: t.cling.length && knows ? along(hungOn(mesh, skinIndex, skinWeight, all), t.cling, over.map((o) => o.hung)) : undefined });
      }
    }
    if (!current()) return null;
    let applied = false;
    return {
      worn: worn.map(({ p }) => p.path),
      discard: () => {
        if (!applied) for (const { p } of worn) discard(p.model);
      },
      apply: () => {
        applied = true;
        this.strip(level);
        for (const c of changes) reshape(c, all);
        for (const { meshes, p } of worn) {
          for (const m of meshes) {
            m.removeFromParent();
            m.frustumCulled = first.frustumCulled;
            first.parent!.add(m);
            level.added.push(m);
            applyLooks3D(m);
            m.traverse((o) => { for (const mat of [(o as THREE.Mesh).material ?? []].flat()) applyLining3D(mat); });
            this.host.prepare(m, p.data.kind);
          }
        }
        level.root.position.y = level.rest + Math.max(0, ...worn.map((x) => x.p.fit.lift)) * level.root.scale.y;
      },
    };
  }
}
