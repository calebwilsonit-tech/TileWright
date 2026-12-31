import { lineDiff, type ToolOutput } from '@tilewright/assistant';
import type { NodePatch } from '../../../../assistant/src/engine-tools';
import {
  C3D, Environment3DSchema, LEVEL_HEIGHT_3D, defaultEnvironment3D, makeBody3D, makeCamera3D,
  makeCollider3D, makeCreatureAppearance, makeLight3D, makeMesh3D, makeSpriteRig3D, makeTransform3D, isGarmentPath, vehiclePreset3D,
  type Body3D, type Camera3D, type Collider3D, type EntityData, type Light3D, type Mesh3D, type Vehicle3D,
} from '@tilewright/runtime';
import type { EditorDoc } from '../model/doc';
import { store } from '../app/store';
import { nodesView, nodeView, transform3DOf as transformOf } from '../../shared/scene3d-data';
import { assistantFiles } from '../project/assistant-files';
import { fail, json, requireDoc, requireEditing, type Proposal } from './tool-core';

type Entity = Omit<EntityData, 'id'>;

function findNode(doc: EditorDoc, ref: string): EntityData {
  const id = doc.getEntity(ref);
  if (id && transformOf(id)) return id;
  const matches = doc.entities.filter((e) => e.name === ref && transformOf(e));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) return fail(`Several 3D nodes are named "${ref}". Use an ID from list_3d_nodes.`);
  return fail(`No 3D node matches "${ref}". Use list_3d_nodes to see the available IDs.`);
}

export function read3DNodes(input: Record<string, unknown>): ToolOutput {
  const doc = requireDoc();
  try {
    return { content: json(nodesView(doc.entities, doc.name, input)) };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

function parentId(doc: EditorDoc, child: string | undefined, ref: string): string {
  const parent = findNode(doc, ref);
  const seen = new Set([child]);
  let ancestor: EntityData | undefined = parent;
  while (ancestor) {
    if (seen.has(ancestor.id)) fail('That parenting change would create a cycle.');
    seen.add(ancestor.id);
    const next: string | undefined = transformOf(ancestor)?.parent;
    ancestor = next === undefined ? undefined : doc.getEntity(next);
  }
  return parent.id;
}

async function validateAssets(mesh: NodePatch['mesh']): Promise<void> {
  if (!mesh) return;
  const files = assistantFiles();
  const { material, modelAsset, spriteRig } = mesh;
  const paths = [modelAsset, material?.textureAsset, material?.normalMapAsset, material?.roughnessMapAsset, material?.metalnessMapAsset,
    material?.aoMapAsset, material?.emissiveMapAsset, spriteRig?.spriteAsset, spriteRig?.backSpriteAsset];
  await Promise.all([...paths, ...(mesh.outfit ?? [])].map((file) => file === undefined ? undefined : files.check(file)));
  const wrong = mesh.outfit?.find((file) => !isGarmentPath(file));
  if (wrong) fail(`"${wrong}" is not a garment. list_garments lists them.`);
}

function patchNode(doc: EditorDoc, e: Entity, patch: Partial<NodePatch>, id?: string): void {
  if (patch.name !== undefined) e.name = patch.name;
  if (patch.tags) e.tags = patch.tags;
  const c = e.components;
  const t = makeTransform3D({ ...transformOf(e), ...patch.transform });
  if (patch.parent === null) delete t.parent;
  if (typeof patch.parent === 'string') t.parent = parentId(doc, id, patch.parent);
  c[C3D.Transform3D] = t;
  if (!t.parent || !c.transform) c.transform = { ...(c.transform as object | undefined), x: t.x, y: t.z, h: t.y / LEVEL_HEIGHT_3D, facing: (c.transform as { facing?: number } | undefined)?.facing ?? 2 };

  if (patch.mesh === null) delete c[C3D.Mesh3D];
  else if (patch.mesh) {
    const previous = c[C3D.Mesh3D] as Mesh3D | undefined;
    const { spriteRig, creature, material, ...mesh } = patch.mesh;
    const merged = makeMesh3D({
      ...previous, ...mesh,
      material: { ...makeMesh3D(previous).material, ...material },
      ...(spriteRig ? { spriteRig: makeSpriteRig3D({ ...previous?.spriteRig, ...spriteRig }) } : {}),
      ...(creature ? { creature: makeCreatureAppearance({ ...previous?.creature, ...creature }) } : {}),
    });
    if (merged.shape === 'gltf' && !merged.modelAsset) fail('Set mesh.modelAsset to an imported project model for the gltf shape.');
    c[C3D.Mesh3D] = merged;
  }
  if (patch.light === null) delete c[C3D.Light3D];
  else if (patch.light) c[C3D.Light3D] = makeLight3D({ ...(c[C3D.Light3D] as Light3D | undefined), ...patch.light });
  if (patch.camera === null) delete c[C3D.Camera3D];
  else if (patch.camera) {
    const next = makeCamera3D({ ...(c[C3D.Camera3D] as Camera3D | undefined), ...patch.camera });
    if (next.near >= next.far) fail('Camera far distance must be greater than its near distance.');
    c[C3D.Camera3D] = next;
  }

  if (patch.vehicle === null) delete c[C3D.Vehicle3D];
  else if (patch.vehicle) {
    const { preset, engine, wheels, bindings, ...tuning } = patch.vehicle;
    const current = c[C3D.Vehicle3D] as Vehicle3D | undefined;
    const initial = vehiclePreset3D(preset ?? 'rally');
    const base = preset || !current ? initial.vehicle : current;
    const next: Vehicle3D = {
      ...base, ...tuning, engine: { ...base.engine, ...engine },
      wheels: wheels?.map(({ node, ...wheel }) => ({ ...wheel, ...(node ? { node: findNode(doc, node).id } : {}) })) ?? base.wheels,
    };
    if (bindings === null) delete next.bindings;
    else if (bindings) next.bindings = bindings;
    if (next.engine.torque.some((p, i, curve) => i > 0 && p.rpm <= curve[i - 1]!.rpm)) fail('Vehicle torque samples must be ordered by increasing RPM.');
    c[C3D.Vehicle3D] = next;
    if (preset || !c[C3D.Body3D]) c[C3D.Body3D] = initial.body;
    if (preset || !c[C3D.Collider3D]) c[C3D.Collider3D] = initial.collider;
  }

  if (patch.body === null) delete c[C3D.Body3D];
  else if (patch.body) c[C3D.Body3D] = makeBody3D({ ...(c[C3D.Body3D] as Body3D | undefined), ...patch.body });
  if (patch.collider === null) delete c[C3D.Collider3D];
  else if (patch.collider) {
    const next = makeCollider3D({ ...(c[C3D.Collider3D] as Collider3D | undefined), ...patch.collider });
    if (next.shape === 'trimesh' || next.shape === 'convex') {
      const { vertices = [], indices = [] } = next;
      if (vertices.length < 9 || vertices.length % 3 || indices.length % 3 || indices.some((i) => i >= vertices.length / 3)) {
        fail('Mesh colliders need XYZ vertex triples and valid triangle index triples.');
      }
      if (next.shape === 'trimesh' && !indices.length) fail('A triangle mesh collider needs triangle indices.');
    }
    const grid = next.heightfield;
    if (next.shape === 'heightfield' && (!grid || grid.rows * grid.columns !== grid.heights.length)) fail('Heightfields need rows × columns height samples.');
    c[C3D.Collider3D] = next;
  }
  if (c[C3D.Vehicle3D] && (!c[C3D.Body3D] || !c[C3D.Collider3D])) fail('A vehicle needs a rigid body and collider. Remove the vehicle first.');
}

function sceneEdit(doc: EditorDoc, tool: string, title: string, lines: string[], mutate: () => string): Proposal {
  let command: typeof doc.history.top;
  return {
    tool, title, lines,
    async apply() {
      if (requireEditing() !== doc) return fail('The scene changed. Request this edit again.');
      const before = doc.history.top;
      const result = mutate();
      if (doc.history.top !== before) command = doc.history.top;
      return result;
    },
    async undo() {
      if (store.doc !== doc || store.state.mode !== 'edit' || !command || doc.history.top !== command) return false;
      doc.undo();
      return true;
    },
  };
}

function descendants(doc: EditorDoc, root: EntityData): string[] {
  const ids = new Set([root.id]);
  const children = new Map<string, string[]>();
  for (const e of doc.entities) {
    const parent = transformOf(e)?.parent;
    if (!parent) continue;
    const list = children.get(parent) ?? [];
    list.push(e.id);
    children.set(parent, list);
  }
  for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child);
  return [...ids];
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function envPatch(base: Record<string, unknown>, change: Record<string, unknown>): Record<string, unknown> {
  const pairs = Object.entries(change).map(([key, value]) => {
    const current = Object.hasOwn(base, key) ? base[key] : undefined;
    return [key, record(value) && record(current) ? envPatch(current, value) : value === null ? undefined : value];
  });
  return { ...base, ...Object.fromEntries(pairs) };
}

export async function prepare3DAction(name: string, input: Record<string, unknown>): Promise<Proposal | null> {
  if (!['create_3d_node', 'update_3d_node', 'delete_3d_node', 'set_3d_environment'].includes(name)) return null;
  const doc = requireEditing();
  if (name === 'set_3d_environment') {
    const old = { ...(doc.env3d ?? defaultEnvironment3D()) };
    const changes = input.settings as Record<string, unknown>;
    const merged = envPatch(old, changes);
    const next = Environment3DSchema.safeParse(merged);
    if (!next.success) return fail(next.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n'));
    if (next.data.hdriAsset) await assistantFiles().check(next.data.hdriAsset);
    if (next.data.fogEnabled && next.data.fogFar <= next.data.fogNear) return fail('Fog far distance must be greater than fog near distance.');
    const title = 'Edit 3D environment';
    const proposal = sceneEdit(doc, name, title, [`Fields: ${Object.keys(changes).join(', ')}`], () => {
      doc.setEnv3D(next.data, title);
      return 'Updated the 3D environment.';
    });
    proposal.diff = { name: '3D environment', lines: lineDiff(json(old, 2), json(next.data, 2)) };
    return proposal;
  }

  const patch = input as Partial<NodePatch>;
  await validateAssets(patch.mesh);
  if (name === 'create_3d_node') {
    const entity: Entity = { name: String(patch.name), tags: [], components: {} };
    patchNode(doc, entity, patch);
    const title = `Create 3D node "${entity.name}"`;
    return sceneEdit(doc, name, title, [json(entity.components)], () => {
      const added = doc.addEntities([entity], title)[0]!;
      store.select([added.id]);
      return `Created "${added.name}" (${added.id}).`;
    });
  }

  const e = findNode(doc, String(input.target));
  if (name === 'delete_3d_node') {
    const ids = descendants(doc, e);
    if (ids.length > 1 && input.recursive !== true) return fail('This node has descendants. Reparent them first, or pass recursive to delete them too.');
    const title = `Delete 3D node "${e.name}"`;
    return sceneEdit(doc, name, title, ids.map((id) => `${doc.getEntity(id)?.name} (${id})`), () => {
      doc.history.batch(title, () => {
        // Clear references that would otherwise point to removed nodes.
        const removed = new Set(ids);
        const dependants = doc.entities.filter((node) => !removed.has(node.id) && (
          removed.has((node.components[C3D.BoneSocket3D] as { targetEntity?: string } | undefined)?.targetEntity ?? '') ||
          removed.has(String((node.components[C3D.Joint3D] as { target?: string } | undefined)?.target ?? '')) ||
          (node.components[C3D.Vehicle3D] as Vehicle3D | undefined)?.wheels.some((wheel) => removed.has(String(wheel.node)))
        ));
        doc.updateEntities(dependants.map((n) => n.id), title, (node) => {
          if (removed.has((node.components[C3D.BoneSocket3D] as { targetEntity?: string } | undefined)?.targetEntity ?? '')) delete node.components[C3D.BoneSocket3D];
          if (removed.has(String((node.components[C3D.Joint3D] as { target?: string } | undefined)?.target ?? ''))) delete node.components[C3D.Joint3D];
          for (const wheel of (node.components[C3D.Vehicle3D] as Vehicle3D | undefined)?.wheels ?? []) {
            if (removed.has(String(wheel.node))) delete wheel.node;
          }
        });
        doc.removeEntities(ids, title);
      });
      return `Deleted ${ids.length} 3D node(s).`;
    });
  }
  const edited = structuredClone(e);
  patchNode(doc, edited, patch, e.id);
  if (json(e) === json(edited)) return fail('The requested values already match this node.');
  const title = `Edit 3D node "${e.name}"`;
  const proposal = sceneEdit(doc, name, title, [`Update ${e.id}.`], () => {
    doc.updateEntities([e.id], title, (current) => Object.assign(current, edited));
    return `Updated "${edited.name}" (${e.id}).`;
  });
  proposal.diff = { name: edited.name, lines: lineDiff(json(nodeView(e), 2), json(nodeView(edited), 2)) };
  return proposal;
}
