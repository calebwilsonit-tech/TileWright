import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it, vi } from 'vitest';
import { ClothSurface, restOn, tuckUnder, type Cling } from './cloth-layers';
import { fitFor, readGarment, resolveOutfit, wearing, without } from './garment';
import { countGeometryTriangles } from './optimize';
import { Outfit3D, type OutfitHost } from './outfit3d';

const JOINTS: Record<string, [number, number, number]> = { hips: [0, 0.9, 0], neck: [0, 1.5, 0], leftUpperArm: [0.19, 1.4, 0], leftLowerArm: [0.3, 1.15, 0], leftHand: [0.4, 0.92, 0], leftUpperLeg: [0.1, 0.9, 0], leftLowerLeg: [0.1, 0.48, 0], leftFoot: [0.1, 0.11, 0] };

/** An open tube round the Y axis: rows of corners from `y0` up to `y1`. `edges`: with how far each row is from an end. */
function tube(radius: number, y0: number, y1: number, rows = 21, sides = 32) {
  const position: number[] = [], normal: number[] = [], index: number[] = [], edge: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2, y = y0 + ((y1 - y0) * r) / (rows - 1);
      position.push(Math.sin(a) * radius, y, Math.cos(a) * radius);
      normal.push(Math.sin(a), 0, Math.cos(a));
      edge.push(Math.min(y - y0, y1 - y));
      if (r + 1 < rows) {
        const i = r * sides + s, j = r * sides + ((s + 1) % sides);
        index.push(i, j, i + sides, j, j + sides, i + sides);
      }
    }
  }
  return { position, normal, index, edge };
}

const run = <T>(g: Generator<void, T>): T => {
  for (;;) {
    const s = g.next();
    if (s.done) return s.value;
  }
};
const surface = (t: ReturnType<typeof tube>): ClothSurface => new ClothSurface(t.position, t.index, t.edge);
const heights = (t: ReturnType<typeof tube>, index: ArrayLike<number>): number[] => [...new Set(Array.from(index, (i) => +t.position[i * 3 + 1]!.toFixed(3)))].sort((a, b) => a - b);

describe('one layer under another', () => {
  it('finds the nearest cloth and where a line comes out through it', () => {
    const cloth = surface(tube(0.2, 0, 1));
    const near = cloth.nearest(0, 0.5, 0.15, 0.1)!;
    expect(near.distance).toBeCloseTo(0.05, 3);
    expect(near.nz).toBeGreaterThan(0.98);
    expect(near.edge).toBeCloseTo(0.5, 3);
    expect(cloth.nearest(0, 0.5, 0.05, 0.1)).toBeNull();
    expect(cloth.out(0, 0.5, 0, 0, 0, 1, 1)!.distance).toBeCloseTo(0.2, 3);
    expect(cloth.out(0, 0.5, 0.5, 0, 0, -1, 0.35)).toBeNull(); // seen from outside
    expect(new ClothSurface([], []).nearest(0, 0, 0, 1)).toBeNull();
  });

  it('leaves out what is deep under a garment and keeps what shows at its openings', () => {
    const body = tube(0.18, 0, 1), shirt = tube(0.2, 0.3, 0.7);
    const got = run(tuckUnder(body, [surface(shirt)]));
    const seen = heights(body, got.index);
    expect(got.hidden).toBeGreaterThan(0);
    expect(got.moved).toBe(0);
    expect(seen).toContain(0);
    expect(seen).toContain(1);
    expect(seen).toContain(0.3); // the hem's own height, and a little inside it
    expect(seen.some((y) => y > 0.45 && y < 0.55)).toBe(false); // 4 cm, and four times the 2 cm between them
    expect(run(tuckUnder(body, [])).hidden).toBe(0);
  });

  it('keeps more inside an opening the further the cloth stands off, for one looks in under it', () => {
    const body = tube(0.15, 0, 1);
    const deepest = (radius: number): number => Math.max(...heights(body, run(tuckUnder(body, [surface(tube(radius, 0.1, 1.2))])).index).filter((y) => y < 0.6));
    expect(deepest(0.2)).toBeGreaterThan(deepest(0.16) + 0.08);
  });

  it('brings what sticks out through a garment under it, but nothing beyond its openings', () => {
    const shirt = tube(0.206, 0.2, 0.8), jacket = tube(0.2, 0.3, 0.7);
    const got = run(tuckUnder(shirt, [surface(jacket)]));
    let under = 0;
    for (let i = 0; i < shirt.position.length; i += 3) {
      const r = Math.hypot(got.position[i]!, got.position[i + 2]!), y = got.position[i + 1]!;
      if (y > 0.32 && y < 0.68) {
        expect(r).toBeLessThan(0.2);
        under++;
      }
      if (y > 0.3 && y < 0.7) expect(r).toBeLessThan(0.2); // right up to the hem, or the hem would look torn
      if (y < 0.27 || y > 0.73) expect(r).toBeCloseTo(0.206, 4); // and a few fingers' breadth further it is where it was
    }
    expect(under).toBeGreaterThan(50);
  });

  it('goes under a fold of the cloth between its own corners too, or specks of it would show there', () => {
    const trousers = tube(0.203, 0, 0.5, 11, 48), shirt = tube(0.2, 0.3, 0.7, 161, 96);
    const fold = (y: number): number => 0.2 + 0.006 * Math.cos((y / 0.05) * 2 * Math.PI); // innermost halfway between two rows of the trousers
    for (let i = 0; i < shirt.position.length; i += 3) {
      const k = fold(shirt.position[i + 1]!) / 0.2;
      shirt.position[i]! *= k;
      shirt.position[i + 2]! *= k;
    }
    const { position: p, index } = run(tuckUnder(trousers, [surface(shirt)]));
    let looked = 0;
    for (let t = 0; t < index.length; t += 3) {
      const [x, y, z] = [0, 1, 2].map((k) => (p[index[t]! * 3 + k]! + p[index[t + 1]! * 3 + k]! + p[index[t + 2]! * 3 + k]!) / 3) as [number, number, number];
      if (y < 0.301) continue;
      looked++;
      expect(Math.hypot(x, z), `at ${y.toFixed(3)}`).toBeLessThan(fold(y));
    }
    expect(looked).toBeGreaterThan(40);
  });

  it('leaves no crack between flat faces: corners in one place go together, whichever way each face looks', () => {
    const round = tube(0.206, 0.2, 0.8, 7, 8), flat = { position: [] as number[], normal: [] as number[], index: [] as number[] };
    for (let t = 0; t < round.index.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromArray(round.position, round.index[t + k]! * 3)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
      const way = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      for (const v of [a, b, c]) {
        flat.index.push(flat.position.length / 3);
        flat.position.push(v.x, v.y, v.z);
        flat.normal.push(way.x, way.y, way.z);
      }
    }
    const got = run(tuckUnder(flat, [surface(tube(0.2, 0.3, 0.7))]));
    expect(got.moved).toBeGreaterThan(0);
    const place = (p: ArrayLike<number>, i: number): string => [0, 1, 2].map((k) => p[i * 3 + k]!.toFixed(5)).join();
    const now = new Map<string, Set<string>>();
    for (let i = 0; i < flat.position.length / 3; i++) now.set(place(flat.position, i), (now.get(place(flat.position, i)) ?? new Set()).add(place(got.position, i)));
    expect([...now.values()].filter((s) => s.size > 1)).toEqual([]);
  });

  it('does not pull a hand into the trousers it hangs beside', () => {
    const leg = tube(0.08, 0, 1);
    const hand = tube(0.02, 0.4, 0.6, 9, 12);
    for (let i = 0; i < hand.position.length; i += 3) hand.position[i]! += 0.105;
    const got = run(tuckUnder(hand, [surface(leg)], 0.006));
    expect(got.hidden).toBe(0);
    expect(got.moved).toBe(0);
  });

  it('is told what to move along with near an opening, and less the further it is out of it', () => {
    const body = tube(0.18, 0, 1, 101), shirt = tube(0.19, 0.3, 0.7, 41);
    const { cling } = run(tuckUnder(body, [surface(shirt)]));
    const much = new Map<number, Cling>(cling.map((c) => [c.corner, c]));
    const at = (row: number): Cling | undefined => much.get(row * 32);
    expect(at(32)!.much).toBeCloseTo(1, 3);
    expect(at(29)!.much).toBeGreaterThan(0.3);
    expect(at(29)!.much).toBeLessThan(0.9);
    expect(at(25)).toBeUndefined();
    const c = at(32)!;
    expect(c.shares.reduce((a, b) => a + b)).toBeCloseTo(1, 5);
    expect(c.corners.reduce((y, i, k) => y + shirt.position[i * 3 + 1]! * c.shares[k]!, 0)).toBeCloseTo(0.32, 3);
  });

  it('takes nothing for covered that is outside, however the cloth behind it faces', () => {
    const cloth = surface(tube(0.05, 0, 1));
    expect(cloth.out(0.1, 0.5, 0, -1, 0, 0, 1)).toBeNull();
    expect(cloth.nearest(0.1, 0.5, 0, 0.2, [-1, 0, 0])!.nx).toBeLessThan(-0.2);
  });

  it('lets a trouser leg rest on a boot: its hem goes with the boot, the knee does not', () => {
    const leg = tube(0.09, 0.05, 0.6, 56), boot = tube(0.07, 0, 0.2);
    const cling = run(restOn(leg, [surface(boot)]));
    expect(cling.filter((c) => c.corner < 32).every((c) => c.much > 0.9)).toBe(true);
    expect(cling.length).toBeGreaterThan(64);
    expect(Math.max(...cling.map((c) => leg.position[c.corner * 3 + 1]!))).toBeLessThan(0.14);
    expect(run(restOn({ ...leg, edge: undefined }, [surface(boot)]))).toEqual([]);
  });

  it('knows the hem that is turned inside', () => {
    const t = tube(0.2, 0, 1);
    const cloth = new ClothSurface(t.position, t.index, t.edge.map((_, i) => (i < 32 * 5 ? -1 : 0.2)));
    expect(cloth.triangles).toBe(32 * 2 * 15);
  });
});

const raw = (over: object = {}) => ({ garment: 1, name: 'Tee', kind: 't-shirt', layer: 30, slot: 'top', fits: [{ body: 'assets/models/man.glb', model: 'assets/garments/tee.man.glb', joints: Object.fromEntries(Object.entries(JOINTS).map(([k, v]) => [k, v.map((x) => x * 1000)])), levels: 2, lift: 0, regions: ['torso'] }], ...over });

describe('a garment file', () => {
  it('is read with only what is as it should be', () => {
    expect(readGarment(raw())!.fits).toHaveLength(1);
    expect(readGarment({ garment: 2 })).toBeNull();
    expect(readGarment(null)).toBeNull();
    for (const model of ['../x.glb', '/etc/x.glb', 'https://a/x.glb', 'a/../../x.glb', 'x.js']) expect(readGarment(raw({ fits: [{ body: 'a.glb', model }] }))!.fits).toHaveLength(0);
    const odd = readGarment(raw({ layer: 'x', slot: 7, fits: [{ ...raw().fits[0], lift: 1e9, levels: 40, joints: { hips: [1, 'a', 2] } }] }))!;
    expect(odd).toMatchObject({ layer: 30, slot: 'top' });
    expect(odd.fits[0]).toMatchObject({ lift: 0.3, levels: 2, joints: {} });
  });

  it('fits the body it was made for, and any version of it whose joints stand in the same places', () => {
    const g = readGarment(raw())!, mine = g.fits[0]!.joints;
    expect(fitFor(g, 'assets/models/man.glb')).toBeDefined();
    expect(fitFor(g, 'assets/models/man-v2.glb', mine)).toBeDefined();
    expect(fitFor(g, 'assets/models/man-v2.glb')).toBeUndefined();
    const taller = Object.fromEntries(Object.entries(mine).map(([k, v]) => [k, v.map((x) => x * 1.05)])) as typeof mine;
    expect(fitFor(g, 'assets/models/tall.glb', taller)).toBeUndefined();
    expect(fitFor(g, 'assets/models/man.glb', taller)).toBeUndefined(); // the body was made again with other measures
  });

  it('takes the place of what is worn in its slot', () => {
    const slots: Record<string, string> = { 'a/tee.garment.json': 'top', 'a/shirt.garment.json': 'top', 'a/jeans.garment.json': 'legs' };
    const of = (p: string) => slots[p];
    const worn = wearing(['a/tee.garment.json', 'a/jeans.garment.json'], 'a/shirt.garment.json', of);
    expect(worn).toEqual(['a/jeans.garment.json', 'a/shirt.garment.json']);
    expect(without(worn, 'legs', of)).toEqual(['a/shirt.garment.json']);
    expect(without(worn, 'shirt', of)).toEqual(['a/jeans.garment.json']);
    expect(resolveOutfit([{ slot: 'outer', layer: 40 }, { slot: 'top', layer: 30, n: 1 }, { slot: 'top', layer: 30, n: 2 }])).toEqual([{ slot: 'top', layer: 30, n: 2 }, { slot: 'outer', layer: 40 }]);
  });
});

/** A model with bones, as the GLTF loader hands it over. */
function model(t: ReturnType<typeof tube>, name: string, garment: boolean, lack?: string): THREE.Group {
  const root = new THREE.Group();
  const bones = Object.entries(JOINTS).filter(([n]) => n !== lack).map(([n, p]) => {
    const b = new THREE.Bone();
    b.name = n;
    b.position.set(...p);
    return b;
  });
  root.add(...bones);
  root.updateMatrixWorld(true);
  const g = new THREE.BufferGeometry();
  const n = t.position.length / 3;
  g.setAttribute('position', new THREE.Float32BufferAttribute(t.position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(t.normal, 3));
  g.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(new Uint8Array(n * 4), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4));
  if (garment) g.setAttribute('_edge', new THREE.Float32BufferAttribute(t.edge, 1));
  g.setIndex(t.index);
  const m = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial());
  m.name = name;
  root.add(m);
  m.bind(new THREE.Skeleton(bones), new THREE.Matrix4());
  return root;
}

function wardrobe(files: Record<string, unknown>) {
  const read = vi.fn(async (path: string) => (path in files ? new TextEncoder().encode(typeof files[path] === 'string' ? files[path] : JSON.stringify(files[path])) : null));
  const host: OutfitHost = {
    read,
    parse: async (bytes) => ({ scene: SHAPES[new TextDecoder().decode(bytes)]!() }) as unknown as GLTF,
    prepare: vi.fn(),
    changed: vi.fn(),
  };
  return { host, read };
}
const SHAPES: Record<string, () => THREE.Group> = {
  tee: () => model(tube(0.2, 0.9, 1.4), 'garment', true),
  jacket: () => model(tube(0.196, 0.85, 1.45), 'garment', true),
  boots: () => model(tube(0.2, 0, 0.3), 'garment', true),
  odd: () => {
    const g = model(tube(0.2, 0, 0.3), 'garment', true);
    g.children[0]!.name = 'tail';
    return g;
  },
};
const fit = (file: string, more: object = {}) => ({ ...raw().fits[0], model: `g/${file}.glb`, levels: 0, ...more });
const FILES = {
  'g/tee.garment.json': raw({ fits: [fit('tee')] }), 'g/tee.glb': 'tee',
  'g/tee2.garment.json': raw({ name: 'Other', fits: [fit('tee')] }),
  'g/jacket.garment.json': raw({ name: 'Jacket', slot: 'outer', layer: 40, fits: [fit('jacket')] }), 'g/jacket.glb': 'jacket',
  'g/boots.garment.json': raw({ name: 'Boots', slot: 'feet', layer: 10, fits: [fit('boots', { lift: 0.02 })] }), 'g/boots.glb': 'boots',
  'g/odd.garment.json': raw({ name: 'Odd', fits: [fit('odd')] }), 'g/odd.glb': 'odd',
  'g/other.garment.json': raw({ name: 'Cape', fits: [{ ...fit('tee'), body: 'assets/models/orc.glb', joints: {} }] }),
};
const garments = (root: THREE.Object3D): THREE.SkinnedMesh[] => {
  const out: THREE.SkinnedMesh[] = [];
  root.traverse((o) => void (o.name === 'garment' && out.push(o as THREE.SkinnedMesh)));
  return out;
};
const settled = (o: Outfit3D) => vi.waitFor(() => expect(o.state.busy).toBe(false));

describe('an outfit', () => {
  const dressed = () => {
    const body = model(tube(0.18, 0, 1.7, 69), 'body', false);
    const mesh = body.children.at(-1) as THREE.SkinnedMesh;
    return { body, mesh, before: Array.from(mesh.geometry.index!.array), ...wardrobe(FILES) };
  };

  it('is put on the body\'s own bones, hides what it covers, and comes off again without a trace', async () => {
    const { body, mesh, before, host } = dressed();
    const look = () => [mesh.geometry.attributes.position!, mesh.geometry.attributes.skinIndex!, mesh.geometry.attributes.skinWeight!].map((a) => Array.from(a.array));
    const undressed = look();
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/jacket.garment.json', 'g/tee.garment.json', 'g/boots.garment.json']);
    await settled(worn);
    expect(worn.state).toMatchObject({ worn: ['g/boots.garment.json', 'g/tee.garment.json', 'g/jacket.garment.json'], missing: [] });
    const on = garments(body);
    expect(on).toHaveLength(3);
    for (const g of on) expect(g.skeleton.bones[0]).toBe(mesh.skeleton.bones[0]);
    expect(mesh.geometry.drawRange.count).toBeLessThan(before.length);
    expect(countGeometryTriangles(mesh.geometry)).toBe(mesh.geometry.drawRange.count / 3);
    expect(body.position.y).toBeCloseTo(0.02);
    // the tee is a little wider than the jacket: it goes under it, and most of it is not drawn
    const tee = on[1]!.geometry;
    expect(tee.index!.count).toBeLessThan(tube(0.2, 0.9, 1.4).index.length);
    expect((mesh.geometry.attributes.skinWeight as THREE.BufferAttribute).version).toBeGreaterThan(0); // and the skin beside the clothes goes along with them
    worn.wear([]);
    await settled(worn);
    expect(garments(body)).toHaveLength(0);
    expect(Array.from(mesh.geometry.index!.array)).toEqual(before);
    expect(mesh.geometry.drawRange).toEqual({ start: 0, count: Infinity });
    expect(look()).toEqual(undressed);
    expect(body.position.y).toBe(0);
  });

  it('draws the body from one set of buffers however often clothes are changed, and frees the ones it had before', async () => {
    const { body, mesh, host } = dressed();
    const { geometry } = mesh;
    const buffers = () => [geometry.index!, ...['position', 'skinIndex', 'skinWeight'].map((n) => geometry.attributes[n]!)];
    const old = buffers();
    // three frees what a geometry has at the moment it is disposed of
    const freed: unknown[] = [];
    geometry.addEventListener('dispose', () => freed.push(...buffers()));
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/jacket.garment.json']);
    await settled(worn);
    expect(freed).toEqual(old);
    const own = buffers();
    for (const list of [['g/tee.garment.json'], [], ['g/boots.garment.json', 'g/tee.garment.json'], ['g/jacket.garment.json']]) {
      worn.wear(list);
      await settled(worn);
      buffers().forEach((b, i) => expect(b).toBe(own[i]));
    }
    worn.dispose();
    buffers().forEach((b, i) => expect(b).toBe(own[i])); // so that disposing of the body frees them
    expect(freed).toHaveLength(4);
  });

  it('frees garments that were loaded and never worn', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { body, host } = dressed();
    const made: THREE.SkinnedMesh[] = [], gone = new Set<THREE.BufferGeometry>();
    const { parse } = host;
    host.parse = async (bytes) => {
      const gltf = await parse(bytes);
      for (const m of garments(gltf.scene)) {
        made.push(m);
        m.geometry.addEventListener('dispose', () => gone.add(m.geometry));
      }
      return gltf;
    };
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/tee.garment.json', 'g/odd.garment.json', 'g/boots.garment.json']); // somebody else's bones: it cannot be worn
    await settled(worn);
    const on = garments(body).map((g) => g.geometry);
    expect(made.filter((m) => !gone.has(m.geometry)).map((m) => m.geometry).sort()).toEqual(on.sort());
    // a change that is overtaken after its files were read, at every point on the way
    for (let steps = 0; steps < 14; steps++) {
      worn.wear(['g/jacket.garment.json', 'g/tee.garment.json']);
      for (let i = 0; i < steps; i++) await (i % 3 ? null : new Promise((r) => setTimeout(r, 0)));
      worn.wear(['g/boots.garment.json']);
      await settled(worn);
    }
    expect(made.length).toBeGreaterThan(12);
    expect(made.filter((m) => !gone.has(m.geometry)).map((m) => m.geometry)).toEqual(garments(body).map((g) => g.geometry));
    vi.restoreAllMocks();
  });

  it('swaps within a slot, keeps the old clothes until the new ones are ready, and does nothing when asked for the same again', async () => {
    const { body, host, read } = dressed();
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/tee.garment.json']);
    await settled(worn);
    const asked = read.mock.calls.length;
    worn.wear(['g/tee.garment.json']);
    expect(read.mock.calls.length).toBe(asked);
    const old = garments(body)[0];
    worn.wear(['g/tee.garment.json', 'g/tee2.garment.json']);
    expect(garments(body)[0]).toBe(old);
    await settled(worn);
    expect(worn.state.worn).toEqual(['g/tee2.garment.json']);
    expect(garments(body)).toHaveLength(1);
    expect(garments(body)[0]).not.toBe(old);
  });

  it('loads independent models together and keeps layer order when the inner one arrives last', async () => {
    const { body, host, read } = dressed();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    host.read = async (path) => {
      if (path === 'g/tee.glb') await gate;
      return read(path);
    };
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/jacket.garment.json', 'g/tee.garment.json']);
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith('g/jacket.glb'));
      expect(worn.state.busy).toBe(true);
    } finally {
      release();
    }
    await settled(worn);
    expect(worn.state.worn).toEqual(['g/tee.garment.json', 'g/jacket.garment.json']);
  });

  it('only the last of several quick changes counts', async () => {
    const { body, host } = dressed();
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    for (const list of [['g/tee.garment.json'], ['g/jacket.garment.json'], ['g/boots.garment.json']]) worn.wear(list);
    await settled(worn);
    await new Promise((r) => setTimeout(r, 30));
    expect(garments(body)).toHaveLength(1);
    expect(worn.state.worn).toEqual(['g/boots.garment.json']);
  });

  it('says which garments do not fit and wears the others', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { body, host } = dressed();
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/none.garment.json', 'g/other.garment.json', 'g/boots.garment.json']);
    await settled(worn);
    expect(worn.state.worn).toEqual(['g/boots.garment.json']);
    expect(worn.state.missing.map((m) => m.garment).sort()).toEqual(['g/none.garment.json', 'g/other.garment.json']);
    expect(warn).toHaveBeenCalledTimes(2);
    worn.wear(['g/odd.garment.json']);
    await settled(worn);
    expect(worn.state).toMatchObject({ worn: [], missing: [{ garment: 'g/odd.garment.json' }] });
    warn.mockRestore();
  });

  const light = (): THREE.Group => model(tube(0.18, 0, 1.7, 40), 'body', false);

  it('lifts lighter copies by the soles once, and puts them down again', async () => {
    const { body, host } = dressed();
    body.position.y = 0.5;
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/boots.garment.json']);
    await settled(worn);
    const copies = [light(), light()];
    for (const [i, copy] of copies.entries()) {
      copy.position.copy(body.position); // where the renderer puts it: on the soles already
      await worn.addLevel(i + 1, copy);
      expect(copy.position.y).toBeCloseTo(0.52);
    }
    for (const [list, y] of [[[], 0.5], [['g/boots.garment.json'], 0.52], [['g/tee.garment.json'], 0.5]] as const) {
      worn.wear(list);
      await settled(worn);
      for (const root of [body, ...copies]) expect(root.position.y).toBeCloseTo(y);
    }
  });

  it('has a lighter copy dressed when it says so, whenever it arrives and whatever is changed meanwhile', async () => {
    for (let steps = 0; steps < 16; steps++) {
      const { body, host } = dressed();
      const worn = new Outfit3D('assets/models/man.glb', body, host);
      worn.wear(['g/tee.garment.json', 'g/jacket.garment.json']);
      for (let i = 0; i < steps; i++) await (i % 2 ? null : new Promise((r) => setTimeout(r, 0)));
      const copies = [light(), light()];
      const arrived = Promise.all(copies.map((c, i) => worn.addLevel(i + 1, c).then(() => expect(garments(c).length, `after ${steps} steps`).toBeGreaterThan(0))));
      if (steps % 4 === 3) worn.wear(['g/boots.garment.json']);
      await arrived;
      await settled(worn);
      for (const c of copies) expect(garments(c)).toHaveLength(worn.state.worn.length);
      worn.wear([]);
      await settled(worn);
      for (const c of copies) expect(garments(c)).toHaveLength(0);
    }
  });

  it('keeps the previous clothes on every tier until all tiers have the new ones', async () => {
    const body = dressed().body;
    const { host } = wardrobe({
      ...FILES,
      'g/jacket.garment.json': raw({ name: 'Jacket', slot: 'outer', layer: 40, fits: [fit('jacket', { levels: 1 })] }),
      'g/jacket-lod1.glb': 'jacket',
    });
    const { read } = host;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const loading = new Promise<void>((resolve) => { started = resolve; });
    host.read = async (path) => {
      if (path === 'g/jacket-lod1.glb') {
        started();
        await gate;
      }
      return read(path);
    };
    const outfit = new Outfit3D('assets/models/man.glb', body, host);
    const copy = light();
    outfit.wear(['g/tee.garment.json']);
    await outfit.addLevel(1, copy);
    const before = [garments(body)[0], garments(copy)[0]];
    outfit.wear(['g/tee.garment.json', 'g/jacket.garment.json']);
    try {
      await loading;
      expect(garments(body)).toEqual([before[0]]);
      expect(garments(copy)).toEqual([before[1]]);
    } finally {
      release();
    }
    await settled(outfit);
    expect(garments(body)).toHaveLength(2);
    expect(garments(copy)).toHaveLength(2);
  });

  it('wears a garment as it is on a lighter copy where the garment\'s own is missing', async () => {
    const { body, host } = dressed();
    const { host: files } = wardrobe({ ...FILES, 'g/tee.garment.json': raw({ fits: [fit('tee', { levels: 2 })] }) });
    host.read = files.read;
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/tee.garment.json']);
    const copy = light();
    await worn.addLevel(1, copy);
    expect(garments(copy)).toHaveLength(1);
  });

  it('is not to be seen before the clothes somebody arrives in are on, but goes on being seen while they change', async () => {
    const { body, host } = dressed();
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear([], true);
    expect(worn.waiting).toBe(false);
    expect(host.changed).not.toHaveBeenCalled(); // nobody wears anything: nothing was changed
    worn.wear(['g/tee.garment.json'], true);
    expect(worn.waiting).toBe(true);
    await vi.waitFor(() => expect(worn.waiting).toBe(false));
    expect(garments(body)).toHaveLength(1);
    await settled(worn);
    worn.wear(['g/boots.garment.json']);
    expect(worn.waiting).toBe(false);
    await settled(worn);
    const other = new Outfit3D('assets/models/orc.glb', dressed().body, { ...host, read: async () => { throw new Error('no disk'); } });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    other.wear(['g/tee.garment.json'], true);
    await vi.waitFor(() => expect(other.waiting).toBe(false)); // clothes that cannot be had hide nobody for good
    vi.restoreAllMocks();
  });

  it('dresses a lighter copy that arrives later, and is gone with its body', async () => {
    const { body, host } = dressed();
    const worn = new Outfit3D('assets/models/man.glb', body, host);
    worn.wear(['g/tee.garment.json']);
    await settled(worn);
    const copy = light();
    await worn.addLevel(1, copy);
    expect(garments(copy)).toHaveLength(1);
    worn.wear(['g/boots.garment.json']);
    worn.dispose();
    await new Promise((r) => setTimeout(r, 30));
    expect(garments(body)).toHaveLength(0);
    expect(garments(copy)).toHaveLength(0);
  });
});
