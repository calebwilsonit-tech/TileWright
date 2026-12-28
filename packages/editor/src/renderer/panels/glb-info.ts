/** The clip and face shape names a GLB file holds, read from its header without loading it. */
export interface GlbInfo {
  clips: string[];
  shapes: string[];
}

export function glbInfo(bytes: Uint8Array): GlbInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // "glTF", version, length, then the first chunk: its length, "JSON", the text
  if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a) throw new Error('Not a GLB file.');
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))) as {
    animations?: { name?: string }[];
    meshes?: { extras?: { targetNames?: string[] } }[];
  };
  return {
    clips: (json.animations ?? []).map((a) => a.name ?? '').filter(Boolean),
    shapes: [...new Set((json.meshes ?? []).flatMap((m) => m.extras?.targetNames ?? []))],
  };
}
