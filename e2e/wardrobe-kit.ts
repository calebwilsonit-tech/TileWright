import fs from 'node:fs';
import path from 'node:path';

/** A body with bones and clothes for it, made of plain tubes: they stand in for what Blender makes where a test is about wearing them. */

type P3 = [number, number, number];
const JOINTS: Record<string, P3> = { hips: [0, 0.9, 0], neck: [0, 1.5, 0], leftUpperArm: [0.19, 1.4, 0], leftLowerArm: [0.3, 1.15, 0], leftHand: [0.4, 0.92, 0], leftUpperLeg: [0.1, 0.9, 0], leftLowerLeg: [0.1, 0.48, 0], leftFoot: [0.1, 0.11, 0] };

/** An open tube round the Y axis, hung on the hips, as a GLB. `levels`: that many lighter copies lie beside it. */
function tube(name: string, radius: number, y0: number, y1: number, rows: number, colour: number[], garment: boolean, levels = 0): Buffer {
  const sides = 24, position: number[] = [], normal: number[] = [], edge: number[] = [], index: number[] = [];
  for (let r = 0; r < rows; r++) for (let s = 0; s < sides; s++) {
    const a = (s / sides) * Math.PI * 2, y = y0 + ((y1 - y0) * r) / (rows - 1);
    position.push(Math.sin(a) * radius, y, Math.cos(a) * radius);
    normal.push(Math.sin(a), 0, Math.cos(a));
    edge.push(Math.min(y - y0, y1 - y));
    const i = r * sides + s, j = r * sides + ((s + 1) % sides);
    if (r + 1 < rows) index.push(i, j, i + sides, j, j + sides, i + sides);
  }
  const count = position.length / 3, names = Object.keys(JOINTS);
  const chunks: Buffer[] = [], bufferViews: object[] = [], accessors: object[] = [];
  let at = 0;
  const add = (data: Float32Array | Uint32Array | Uint8Array, componentType: number, type: string, n: number, more: object = {}): number => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: at, byteLength: bytes.length });
    chunks.push(bytes);
    at += bytes.length; // (every kind of number here fills whole fours of bytes)
    return accessors.push({ bufferView: bufferViews.length - 1, componentType, count: n, type, ...more }) - 1;
  };
  const attributes: Record<string, number> = {
    POSITION: add(Float32Array.from(position), 5126, 'VEC3', count, { min: [-radius, y0, -radius], max: [radius, y1, radius] }),
    NORMAL: add(Float32Array.from(normal), 5126, 'VEC3', count),
    JOINTS_0: add(new Uint8Array(count * 4), 5121, 'VEC4', count),
    WEIGHTS_0: add(Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 ? 0 : 1)), 5126, 'VEC4', count),
  };
  if (garment) attributes._EDGE = add(Float32Array.from(edge), 5126, 'SCALAR', count);
  const indices = add(Uint32Array.from(index), 5125, 'SCALAR', index.length);
  const inverseBindMatrices = add(Float32Array.from(names.flatMap((n) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...JOINTS[n]!.map((v) => -v), 1])), 5126, 'MAT4', names.length);
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0,
    scenes: [{ nodes: [0, ...names.map((_, i) => i + 1)], ...(levels ? { extras: { tw_lods: levels } } : {}) }],
    nodes: [{ name, mesh: 0, skin: 0 }, ...names.map((n) => ({ name: n, translation: JOINTS[n] }))],
    meshes: [{ name, primitives: [{ attributes, indices, material: 0 }] }],
    materials: [{ name, doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [...colour, 1], metallicFactor: 0 } }],
    skins: [{ joints: names.map((_, i) => i + 1), inverseBindMatrices }],
    buffers: [{ byteLength: at }], bufferViews, accessors,
  }));
  const text = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]), bin = Buffer.concat(chunks);
  const words = (...n: number[]): Buffer => Buffer.from(Uint32Array.from(n).buffer);
  return Buffer.concat([words(0x46546c67, 2, 28 + text.length + bin.length, text.length, 0x4e4f534a), text, words(bin.length, 0x004e4942), bin]);
}

export const BODY = 'assets/models/post.glb';
/** How much higher somebody in the boots stands, in metres. */
export const SOLE = 0.05;
export const garment = (name: string): string => `assets/garments/${name}.garment.json`;

/** Write the body and its clothes into a project: tee and shirt for the top, a coat over them, and boots. */
export function writeWardrobe(project: string): void {
  const put = (file: string, data: Buffer | string): void => {
    const to = path.join(project, ...file.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data);
  };
  const three = (file: string, make: (rows: number, base: boolean) => Buffer): void => [1, 0.6, 0.35].forEach((share, i) => put(i ? file.replace('.glb', `-lod${i}.glb`) : file, make(share, i === 0)));
  three(BODY, (share, base) => tube('post', 0.18, 0, 1.7, Math.round(68 * share), [0.8, 0.6, 0.5], false, base ? 2 : 0));
  for (const [name, slot, layer, radius, y0, y1, lift, colour] of [
    ['tee', 'top', 30, 0.2, 0.9, 1.4, 0, [0.7, 0.2, 0.15]],
    ['shirt', 'top', 30, 0.2, 0.8, 1.45, 0, [0.2, 0.3, 0.7]],
    ['coat', 'outer', 40, 0.22, 0.7, 1.45, 0, [0.15, 0.25, 0.15]],
    ['boots', 'feet', 10, 0.2, 0, 0.3, SOLE, [0.2, 0.12, 0.08]],
  ] as const) {
    const model = `assets/garments/${name}.post.glb`;
    three(model, (share) => tube(name, radius, y0, y1, Math.max(4, Math.round((y1 - y0) * 40 * share)), [...colour], true));
    put(garment(name), JSON.stringify({ garment: 1, name, kind: name, layer, slot, fits: [{ body: BODY, model, joints: Object.fromEntries(Object.entries(JOINTS).map(([n, p]) => [n, p.map((v) => v * 1000)])), levels: 2, lift, regions: ['torso'] }] }));
  }
}
