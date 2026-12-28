/**
 * Dynamic dirt: one "how dirty" value (0 clean, 1 caked) per object, which the renderer blends over the parts of its
 * model that carry a dirt mask (see dirt-material3d.ts). This file is the game side: the component, what counts as
 * loose ground, and the system that makes an object dirtier as it drives over sand, dirt or mud and washes it in
 * water and rain. See docs/dirt.md.
 */
import { Vector3 } from 'three';
import { z } from 'zod';
import type { SimContext } from '../core/simulation';
import type { Entity, World } from '../scene/world';
import { PhysicsTransforms3D } from './collision-shapes3d';
import type { Vehicle3D, VehicleState3D } from './physics-api3d';
import { colliderWorldAABB, resolveEntityCollider3D, sampleTerrainHeight3D } from './physics3d';
import { sceneLook3d, withLook3d } from './renderer3d';
import { C3D, type Environment3D, type Mesh3D, type Transform3D } from './types';

export const DIRT3D = 'dirt3d';

export const Dirt3DSchema = z.object({
  /** How dirty it is now: 0 looks exactly like the clean model. */
  amount: z.number().min(0).max(1).default(0),
  /** Gets dirtier as it moves over sand, dirt and mud. */
  collects: z.boolean().default(true),
  /** Water and rain clean it. */
  washes: z.boolean().default(true),
  /** Metres of driving on dirt, at a steady pace, from clean to as dirty as it gets. */
  fullAfter: z.number().min(1).default(400),
  dustColor: z.number().int().min(0).max(0xffffff).default(0xb58058),
  mudColor: z.number().int().min(0).max(0xffffff).default(0x5a3a24),
  /** Moves the splashes about, so two copies of one model don't get the same ones (0: as the model was made). */
  seed: z.number().int().min(0).default(0),
});
export type Dirt3D = z.infer<typeof Dirt3DSchema>;

export function makeDirt3D(partial: Partial<Dirt3D> = {}): Dirt3D {
  return Dirt3DSchema.parse(partial);
}

/** What an object can stand on or in that matters to dirt. */
export type DirtGround = 'water' | 'mud' | 'dirt' | 'sand';

/** How fast each kind of loose ground dirties, against plain sand. */
export const DIRT_RATE: Record<Exclude<DirtGround, 'water'>, number> = { mud: 2.5, dirt: 1.25, sand: 1 };

/** Seconds from caked to clean. */
export const WASH_SECONDS = { water: 4, rain: 20 };

/** Further than this in one tick is a jump from one place to another, not driving. */
const TELEPORT_METRES = 2;

/** Slower than this throws nothing up. It also keeps a parked vehicle's tiny shaking on its springs from counting as driving. */
const CRAWL_METRES_PER_SECOND = 0.25;

const PRIORITY: DirtGround[] = ['water', 'mud', 'dirt', 'sand'];

/** An object that says what kind of ground it is: by a tag (water, mud, dirt, sand), or by the surface of its material. */
function zoneKind(e: Entity): DirtGround | null {
  for (const kind of PRIORITY) if (e.tags.has(kind)) return kind;
  const surface = e.get<Mesh3D>(C3D.Mesh3D)?.material?.surface;
  return surface === 'sand' || surface === 'dirt' ? surface : null;
}

export interface DirtZone {
  id: number;
  kind: DirtGround;
  box: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
}

/** The objects that are ground of some kind. They need a collider (solid to drive on, or a trigger to drive through). */
export function dirtZones(world: World): DirtZone[] {
  const out: DirtZone[] = [];
  for (const e of world.all()) {
    const kind = zoneKind(e);
    if (!kind || e.has(DIRT3D)) continue;
    const t3 = e.get<Transform3D>(C3D.Transform3D);
    const col = resolveEntityCollider3D(e);
    if (t3 && col) out.push({ id: e.id, kind, box: colliderWorldAABB(t3, col) });
  }
  return out;
}

/** What is under (or around) a pair of feet at (x, y, z): water first, then mud, dirt and sand. */
export function dirtGroundAt(x: number, y: number, z: number, env: Partial<Environment3D> | undefined, zones: readonly DirtZone[] = []): DirtGround | null {
  const found = new Set<DirtGround>();
  for (const { kind, box } of zones) {
    if (x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ && y >= box.minY - 0.5 && y <= box.maxY + 0.35) found.add(kind);
  }
  const terrain = env?.terrain;
  const water = env?.water;
  // (the water plane sits over the middle of the terrain: the renderer places it the same way)
  if (water?.enabled && y < water.levelY - 0.02 && Math.abs(x - (terrain?.offsetX ?? 8)) <= water.width / 2 && Math.abs(z - (terrain?.offsetZ ?? 8)) <= water.depth / 2) found.add('water');
  if (terrain?.surface === 'sand' || terrain?.surface === 'dirt') {
    const ground = sampleTerrainHeight3D(x, z, terrain);
    // (a little below counts too: a body can settle into the drawn ground)
    if (ground !== null && y - ground <= 0.35 && y - ground >= -1.5) found.add(terrain.surface);
  }
  return PRIORITY.find((k) => found.has(k)) ?? null;
}

/**
 * Where a vehicle's wheels touch the ground after this tick's physics. Empty for anything else, and for a vehicle with all its
 * wheels in the air: a vehicle rides well clear of the ground, so its body says little about what it is driving through.
 */
export function wheelContacts3D(e: Entity, transforms: () => PhysicsTransforms3D): Vector3[] {
  const wheels = e.get<Vehicle3D>(C3D.Vehicle3D)?.wheels;
  const state = e.get<VehicleState3D>('state:vehicle3d');
  if (!wheels?.length || !state?.wheels.some((w) => w.grounded)) return [];
  const matrix = transforms().matrix(e);
  const up = new Vector3(0, 1, 0).transformDirection(matrix);
  return wheels.flatMap((wheel, i) => {
    const now = state.wheels[i];
    return now?.grounded ? [new Vector3().copy(wheel.connection).applyMatrix4(matrix).addScaledVector(up, -(now.suspensionLength + wheel.radius))] : [];
  });
}

/** The new amount of dirt after `moved` metres in `seconds`. Water and rain wash, and nothing builds up while they do. */
export function nextDirt(d: Dirt3D, ground: DirtGround | null, rain: boolean, moved: number, seconds: number): number {
  let amount = d.amount;
  if (d.washes && (ground === 'water' || rain)) amount -= seconds / (ground === 'water' ? WASH_SECONDS.water : WASH_SECONDS.rain);
  else if (d.collects && ground && ground !== 'water' && moved > CRAWL_METRES_PER_SECOND * seconds) {
    // faster throws more up, for every metre as well as for every second
    const pace = Math.min(1.6, Math.max(0.5, 0.5 + moved / Math.max(seconds, 1e-6) / 16));
    amount += (moved / d.fullAfter) * DIRT_RATE[ground] * pace;
  }
  return Math.min(1, Math.max(0, amount));
}

/** Where an object is in the world, following its parents' positions. */
function placeOf(ctx: SimContext, t3: Transform3D): { x: number; y: number; z: number } {
  const out = { x: t3.x, y: t3.y, z: t3.z };
  let parent = t3.parent;
  for (let depth = 0; parent && depth < 8; depth++) {
    const id = ctx.runtime.ids.get(parent);
    const p = id === undefined ? undefined : ctx.world.get(id)?.get<Transform3D>(C3D.Transform3D);
    if (!p) break;
    out.x += p.x;
    out.y += p.y;
    out.z += p.z;
    parent = p.parent;
  }
  return out;
}

/** The game's part: every object with a `dirt3d` part gets dirtier or cleaner by where it is and how far it moved. */
export function dirtSystem3D(ctx: SimContext): void {
  const objects = ctx.world.query(DIRT3D);
  if (objects.length === 0) return;
  const env = withLook3d(ctx.runtime.scratch.get('env3d') as Partial<Environment3D> | undefined, sceneLook3d.patch);
  const rain = Boolean(env?.rain?.enabled);
  const zones = dirtZones(ctx.world);
  let made: PhysicsTransforms3D | undefined;
  const transforms = (): PhysicsTransforms3D => (made ??= new PhysicsTransforms3D(ctx.world.all()));
  for (const e of objects) {
    const d = e.require<Dirt3D>(DIRT3D);
    const t3 = e.get<Transform3D>(C3D.Transform3D);
    if (!t3) continue;
    const at = placeOf(ctx, t3);
    const before = e.get<{ x: number; z: number }>('state:dirt3d');
    let moved = before ? Math.hypot(at.x - before.x, at.z - before.z) : 0;
    if (moved > TELEPORT_METRES) moved = 0;
    if (before) Object.assign(before, { x: at.x, z: at.z });
    else e.set('state:dirt3d', { x: at.x, z: at.z });
    // what it is standing on: under each grounded wheel of a vehicle, else under its collider
    let points: { x: number; y: number; z: number }[] = wheelContacts3D(e, transforms);
    if (points.length === 0) {
      const col = resolveEntityCollider3D(e);
      points = [{ x: at.x, y: col ? at.y + (colliderWorldAABB(t3, col).minY - t3.y) : at.y, z: at.z }];
    }
    const under = points.map((p) => dirtGroundAt(p.x, p.y, p.z, env, zones));
    const amount = nextDirt({ ...makeDirt3D(), ...d }, PRIORITY.find((k) => under.includes(k)) ?? null, rain, moved, ctx.dt);
    if (amount !== d.amount) d.amount = amount;
  }
}
