import { Matrix4 } from 'three';
import { GARMENT_JOINTS } from '@tilewright/runtime';

/** The clip and face shape names a GLB file holds, read from its header without loading it. */
export interface GlbInfo {
  clips: string[];
  shapes: string[];
  /** Where the joints that tell one body from another stand, in millimetres: clothes are made for these. */
  joints: Record<string, [number, number, number]>;
}

export function glbInfo(bytes: Uint8Array): GlbInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // "glTF", version, length, then the first chunk: its length, "JSON", the text
  const binary = view.byteLength >= 20 && view.getUint32(0, true) === 0x46546c67 && view.getUint32(16, true) === 0x4e4f534a;
  const length = binary ? view.getUint32(12, true) : bytes.length;
  const text = new TextDecoder().decode(binary ? bytes.subarray(20, 20 + length) : bytes);
  if (!text.trimStart().startsWith('{')) throw new Error('Not a GLB or glTF file.');
  const json = JSON.parse(text) as {
    animations?: { name?: string }[];
    meshes?: { extras?: { targetNames?: string[] } }[];
    nodes?: { name?: string }[];
    skins?: { joints: number[]; inverseBindMatrices?: number }[];
    accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string }[];
    bufferViews?: { byteOffset?: number }[];
  };
  const joints: GlbInfo['joints'] = {};
  for (const skin of json.skins ?? []) {
    const at = json.accessors?.[skin.inverseBindMatrices ?? -1];
    if (!at || at.type !== 'MAT4' || at.componentType !== 5126 || at.bufferView === undefined) continue;
    const from = 28 + length + (json.bufferViews?.[at.bufferView]?.byteOffset ?? 0) + (at.byteOffset ?? 0);
    skin.joints.slice(0, at.count).forEach((node, i) => {
      const name = json.nodes?.[node]?.name;
      if (!name || !GARMENT_JOINTS.includes(name) || joints[name] || from + i * 64 + 64 > view.byteLength) return;
      const m = new Matrix4().fromArray(Array.from({ length: 16 }, (_, k) => view.getFloat32(from + i * 64 + k * 4, true))).invert().elements;
      joints[name] = [m[12]! * 1000, m[13]! * 1000, m[14]! * 1000];
    });
  }
  return {
    clips: (json.animations ?? []).map((a, i) => a.name || `animation_${i}`),
    shapes: [...new Set((json.meshes ?? []).flatMap((m) => m.extras?.targetNames ?? []))],
    joints,
  };
}
