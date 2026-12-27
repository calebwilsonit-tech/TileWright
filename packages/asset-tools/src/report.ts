/** What the Blender side measures (see py/tw_common.py). Positions and sizes are in glTF coordinates: Y up, metres. */
export interface ModelReport {
  objects: {
    name: string;
    origin: [number, number, number];
    triangles: number;
    openEdges: number;
    nonManifoldEdges: number;
    uvLayers: number;
    materials: string[];
    looksLikePrimitive?: string;
  }[];
  materials: { name: string; textures: { name: string }[]; metallic?: number; roughness?: number; alpha?: number; clearcoat?: number }[];
  totals: { objects?: number; triangles: number; materials?: number; openEdges?: number; nonManifoldEdges?: number; looseEdges?: number; looseVertices?: number; degenerateFaces?: number };
  size?: [number, number, number];
  warnings: string[];
}

export function formatReport(r: ModelReport): string {
  const t = r.totals;
  const lines = [
    `${t.triangles} triangles in ${t.objects ?? r.objects.length} objects, ${t.materials ?? r.materials.length} materials.`,
    ...(r.size ? [`Size (wide x tall x long): ${r.size.join(' x ')} m.`] : []),
    `Open edges ${t.openEdges ?? 0}, non-manifold edges ${t.nonManifoldEdges ?? 0}, loose edges ${t.looseEdges ?? 0}, faces with no area ${t.degenerateFaces ?? 0}.`,
    'Objects:',
    ...r.objects.slice(0, 60).map((o) => `  ${o.name}: ${o.triangles} triangles, origin ${o.origin.join(', ')}, UVs ${o.uvLayers ? 'yes' : 'no'}, ${o.materials.join(', ') || 'no material'}`),
    'Materials:',
    ...r.materials.slice(0, 60).map((m) => `  ${m.name}: metallic ${m.metallic ?? 'textured'}, roughness ${m.roughness ?? 'textured'}${m.clearcoat ? `, clearcoat ${m.clearcoat}` : ''}${m.alpha !== undefined && m.alpha < 1 ? `, alpha ${m.alpha}` : ''}${m.textures.length ? `, ${m.textures.length} textures` : ''}`),
    r.warnings.length ? `Warnings:\n${r.warnings.map((w) => `  ${w}`).join('\n')}` : 'No warnings.',
  ];
  return lines.join('\n');
}
