import { describe, expect, it } from 'vitest';
import { glbInfo } from './glb-info';

const glb = (json: unknown): Uint8Array => {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const bytes = new Uint8Array(20 + text.length);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, text.length, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
  bytes.set(text, 20);
  return bytes;
};

describe('glbInfo', () => {
  it('reads clip and face shape names', () => {
    const json = { animations: [{ name: 'idle' }, { name: 'walk' }], meshes: [{ extras: { targetNames: ['jawOpen', 'eyeBlinkLeft'] } }, { extras: { targetNames: ['jawOpen'] } }, {}] };
    expect(glbInfo(glb(json))).toEqual({ clips: ['idle', 'walk'], shapes: ['jawOpen', 'eyeBlinkLeft'], joints: {} });
    expect(() => glbInfo(new Uint8Array(40))).toThrow(/GLB/);
  });

  it('says where the joints stand that clothes are made for', () => {
    const json = {
      nodes: [{ name: 'hips' }, { name: 'tail' }], skins: [{ joints: [0, 1], inverseBindMatrices: 0 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: 'MAT4' }], bufferViews: [{ byteOffset: 0 }],
    };
    const head = glb(json);
    const bytes = new Uint8Array(head.length + 8 + 128);
    bytes.set(head);
    const view = new DataView(bytes.buffer);
    // hips 0.9 m up: the inverse takes it down again
    for (const m of [0, 1]) [0, 5, 10, 15].forEach((d) => view.setFloat32(head.length + 8 + m * 64 + d * 4, 1, true));
    view.setFloat32(head.length + 8 + 13 * 4, -0.9, true);
    const { joints } = glbInfo(bytes);
    expect(Object.keys(joints)).toEqual(['hips']);
    expect(joints.hips![1]).toBeCloseTo(900, 2);
    expect(glbInfo(bytes.subarray(0, head.length + 20)).joints).toEqual({}); // cut short
  });
});

it('uses the GLTFLoader fallback for unnamed clips in JSON glTF and binary GLB', () => {
  const model = { animations: [{ name: 'walk' }, {}] };
  for (const bytes of [glb(model), new TextEncoder().encode(JSON.stringify(model))]) {
    expect(glbInfo(bytes).clips).toEqual(['walk', 'animation_1']);
  }
});
