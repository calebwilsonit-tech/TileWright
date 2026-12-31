import type { EntityData } from '../../../runtime/src/project/schema';
import { C3D, DEFAULT_WIND_3D, defaultEnvironment3D, LEVEL_HEIGHT_3D, makeTransform3D, type Environment3D, type Transform3D } from '../../../runtime/src/render3d/types';

const components3D = Object.values(C3D);

export function transform3DOf(e: Pick<EntityData, 'components'>): Transform3D | undefined {
  const t = e.components[C3D.Transform3D] as Transform3D | undefined;
  if (t) return t;
  if (!components3D.some((key) => e.components[key] !== undefined)) return undefined;
  const iso = e.components.transform as { x: number; y: number; h?: number } | undefined;
  return makeTransform3D(iso ? { x: iso.x, y: (iso.h ?? 0) * LEVEL_HEIGHT_3D, z: iso.y } : {});
}

export function nodeView(e: EntityData): unknown {
  const c = e.components;
  return {
    id: e.id, name: e.name, tags: e.tags, transform: transform3DOf(e), mesh: c[C3D.Mesh3D],
    light: c[C3D.Light3D], camera: c[C3D.Camera3D], body: c[C3D.Body3D], collider: c[C3D.Collider3D],
    vehicle: c[C3D.Vehicle3D], joint: c[C3D.Joint3D],
  };
}

export function nodesView(entities: EntityData[], scene: string, input: Record<string, unknown>): unknown {
  const nodes = entities.filter((e) => transform3DOf(e));
  if (typeof input.target === 'string') {
    const ref = input.target;
    const id = nodes.find((e) => e.id === ref);
    if (id) return nodeView(id);
    const matches = nodes.filter((e) => e.name === ref);
    if (matches.length === 1) return nodeView(matches[0]!);
    if (matches.length > 1) throw new Error(`Several 3D nodes are named "${ref}". Use an ID from list_3d_nodes.`);
    throw new Error(`No 3D node matches "${ref}". Use list_3d_nodes to see the available IDs.`);
  }
  const offset = Number(input.offset ?? 0);
  const limit = Number(input.limit ?? 30);
  return { scene, total: nodes.length, offset, nodes: nodes.slice(offset, offset + limit).map(nodeView) };
}

export function lookView(entities: EntityData[], environment?: Environment3D): unknown {
  const objects = entities.flatMap((e) => {
    const mesh = e.components[C3D.Mesh3D] as { shape: string; material: unknown } | undefined;
    const light = e.components[C3D.Light3D];
    return mesh || light ? [{ id: e.id, name: e.name, ...(mesh ? { shape: mesh.shape, material: mesh.material } : {}), ...(light ? { light } : {}) }] : [];
  });
  return { environment: { ...DEFAULT_WIND_3D, ...defaultEnvironment3D(environment) }, objects: objects.slice(0, 200), ...(objects.length > 200 ? { omitted: objects.length - 200 } : {}) };
}
