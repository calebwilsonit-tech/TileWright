import type { Mesh, Object3D } from 'three';

/** Only engine-authored counts. Never take a path or URL from glTF extras. */
export function bakedLevels(asset: string, count: unknown): string[] {
  if ((count !== 1 && count !== 2) || asset.startsWith("/") || asset.startsWith("\\") || !/\.glb$/i.test(asset) || /(^|[\\/])\.\.([\\/]|$)|:/.test(asset)) return [];
  return Array.from({ length: count }, (_, i) => asset.slice(0, -4) + '-lod' + (i + 1) + '.glb');
}

/** The base skeleton stays authoritative for animation, mocap and sockets. Morph indices can differ after export. */
export function followPose(high: Object3D, level: Object3D): () => void {
  const byName = new Map<string, Object3D>();
  high.traverse(o => { if (o.name) byName.set(o.name, o); });
  const updates: (() => void)[] = [];
  level.traverse(o => {
    const original = byName.get(o.name);
    if (!original) return;
    if (o.type === 'Bone' && original.type === 'Bone') {
      updates.push(() => {
        o.position.copy(original.position);
        o.quaternion.copy(original.quaternion);
        o.scale.copy(original.scale);
      });
    }
    const source = original as Mesh;
    const target = o as Mesh;
    if (source.morphTargetInfluences && target.morphTargetInfluences) {
      const pairs = Object.entries(target.morphTargetDictionary ?? {}).flatMap(([key, to]) => {
        const from = source.morphTargetDictionary?.[key];
        return from === undefined ? [] : [[from, to] as const];
      });
      updates.push(() => {
        for (const [from, to] of pairs) target.morphTargetInfluences![to] = source.morphTargetInfluences![from]!;
      });
    }
  });
  return () => { for (const update of updates) update(); };
}
