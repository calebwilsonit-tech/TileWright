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
    expect(glbInfo(glb(json))).toEqual({ clips: ['idle', 'walk'], shapes: ['jawOpen', 'eyeBlinkLeft'] });
    expect(() => glbInfo(new Uint8Array(40))).toThrow(/GLB/);
  });
});
