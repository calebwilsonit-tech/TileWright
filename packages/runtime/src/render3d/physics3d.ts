import { C, type TransformIso } from '../scene/components';
import type { Entity, World } from '../scene/world';
import type { EventBus } from '../core/events';
import { FLAG, SLOPE, type TileMap } from '../tilemap/tilemap';
import {
  C3D,
  LEVEL_HEIGHT_3D,
  makeCollider3D,
  type Body3D,
  type Collider3D,
  type Mesh3D,
  type Terrain3D,
  type Transform3D,
} from './types';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AABB3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface Raycast3DOptions {
  maxDistance?: number;
  excludeEntityId?: number;
  includeTriggers?: boolean;
  layerMask?: number;
  ignoreTileMap?: boolean;
  ignoreTerrain?: boolean;
  /** Optional filter tag (only match entities having this tag, plus world geometry if not ignored). */
  tag?: string;
}

export interface Raycast3DHit {
  kind: 'entity' | 'tilemap' | 'terrain';
  distance: number;
  point: Vec3;
  normal: Vec3;
  entityId?: number;
  entity?: Entity;
  isTrigger?: boolean;
}

export interface Physics3DContext {
  world: World;
  map?: TileMap | null;
  terrain?: Terrain3D | null;
  events?: EventBus;
  gravity?: number;
}

export interface MoveAndSlideResult {
  grounded: boolean;
  hitWall: boolean;
  hitCeiling: boolean;
  collidedEntities: number[];
  groundY: number;
}

const DEFAULT_GRAVITY = 18;
const EPS = 1e-5;

/** Sample smooth bilinear height from a Terrain3D heightmap at world (x, z), or null if outside terrain. */
export function sampleTerrainHeight3D(x: number, z: number, terrain?: Terrain3D | null): number | null {
  if (!terrain || !terrain.enabled) return null;
  const seg = Math.max(2, terrain.segments | 0);
  const cols = seg + 1;
  const halfW = terrain.width * 0.5;
  const halfD = terrain.depth * 0.5;
  const minX = terrain.offsetX - halfW;
  const minZ = terrain.offsetZ - halfD;
  const u = (x - minX) / terrain.width;
  const v = (z - minZ) / terrain.depth;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;

  const heights = terrain.heights;
  if (!heights || heights.length < cols * cols) {
    return terrain.baseY;
  }

  const fx = u * seg;
  const fz = v * seg;
  const x0 = Math.min(seg - 1, Math.max(0, Math.floor(fx)));
  const z0 = Math.min(seg - 1, Math.max(0, Math.floor(fz)));
  const tx = fx - x0;
  const tz = fz - z0;

  const h00 = heights[z0 * cols + x0] ?? 0;
  const h10 = heights[z0 * cols + (x0 + 1)] ?? 0;
  const h01 = heights[(z0 + 1) * cols + x0] ?? 0;
  const h11 = heights[(z0 + 1) * cols + (x0 + 1)] ?? 0;

  const h0 = h00 + (h10 - h00) * tx;
  const h1 = h01 + (h11 - h01) * tx;
  return terrain.baseY + h0 + (h1 - h0) * tz;
}

/** Sample TileMap surface height in 3D meters at world (x, z), accounting for slopes. */
export function sampleTileMapHeight3D(x: number, z: number, map?: TileMap | null): number | null {
  if (!map) return null;
  const gx = Math.floor(x);
  const gz = Math.floor(z);
  if (gx < 0 || gz < 0 || gx >= map.width || gz >= map.height) return null;
  const flags = map.getFlags(gx, gz);
  if (flags & FLAG.PIT) return null;
  const baseH = map.getHeight(gx, gz);
  const slope = map.getSlope(gx, gz);
  const lx = x - gx;
  const lz = z - gz;
  let extra = 0;
  const dir = slope?.dir ?? SLOPE.NONE;
  if (dir === SLOPE.N) extra = 1 - lz;
  else if (dir === SLOPE.S) extra = lz;
  else if (dir === SLOPE.W) extra = 1 - lx;
  else if (dir === SLOPE.E) extra = lx;
  return (baseH + extra) * LEVEL_HEIGHT_3D;
}

/** Sample highest walkable ground Y from TileMap and Terrain3D at world (x, z). */
export function sampleWorldGroundY(x: number, z: number, map?: TileMap | null, terrain?: Terrain3D | null, floorY = 0): number {
  let y = floorY;
  const tm = sampleTileMapHeight3D(x, z, map);
  if (tm !== null && tm > y) y = tm;
  const th = sampleTerrainHeight3D(x, z, terrain);
  if (th !== null && th > y) y = th;
  return y;
}

/** Resolve an effective Collider3D for an entity (falls back to inferring bounds from Mesh3D if needed). */
export function resolveEntityCollider3D(e: Entity): Collider3D | null {
  const explicit = e.get<Collider3D>(C3D.Collider3D);
  if (explicit) return explicit;
  const body = e.get<Body3D>(C3D.Body3D);
  if (!body) return null;
  const mesh = e.get<Mesh3D>(C3D.Mesh3D);
  if (!mesh) return makeCollider3D();
  if (mesh.shape === 'humanoid' || mesh.shape === 'gltf') {
    return makeCollider3D({ shape: 'capsule', radius: 0.38, height: 1.75, offsetY: 0.875 });
  }
  if (mesh.shape === 'sphere') {
    const r = mesh.radius || 0.5;
    return makeCollider3D({ shape: 'sphere', radius: r, offsetY: r });
  }
  if (mesh.shape === 'cylinder' || mesh.shape === 'capsule' || mesh.shape === 'cone') {
    const h = mesh.h || 1.2;
    return makeCollider3D({ shape: 'capsule', radius: mesh.radius || 0.4, height: h, offsetY: h * 0.5 });
  }
  const h = mesh.h || 1;
  return makeCollider3D({ shape: 'box', w: mesh.w || 1, h, d: mesh.d || 1, offsetY: h * 0.5 });
}

/** Compute world-space AABB for a Transform3D + Collider3D. */
export function colliderWorldAABB(t3: Transform3D, col: Collider3D): AABB3D {
  const sx = Math.abs(t3.sx || 1);
  const sy = Math.abs(t3.sy || 1);
  const sz = Math.abs(t3.sz || 1);
  const cx = t3.x + (col.offsetX || 0) * sx;
  const cy = t3.y + (col.offsetY || 0) * sy;
  const cz = t3.z + (col.offsetZ || 0) * sz;

  if (col.shape === 'sphere') {
    const r = Math.max(0.05, (col.radius || 0.5) * Math.max(sx, sy, sz));
    return { minX: cx - r, minY: cy - r, minZ: cz - r, maxX: cx + r, maxY: cy + r, maxZ: cz + r };
  }
  if (col.shape === 'capsule' || col.shape === 'cylinder') {
    const r = Math.max(0.05, (col.radius || 0.4) * Math.max(sx, sz));
    const hh = Math.max(r, ((col.height || 1.7) * sy) * 0.5);
    return { minX: cx - r, minY: cy - hh, minZ: cz - r, maxX: cx + r, maxY: cy + hh, maxZ: cz + r };
  }
  // Box (account for Y rotation envelope cleanly)
  const hw0 = Math.max(0.05, (col.w || 1) * sx * 0.5);
  const hh = Math.max(0.05, (col.h || 1) * sy * 0.5);
  const hd0 = Math.max(0.05, (col.d || 1) * sz * 0.5);
  const rad = ((t3.ry || 0) * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const hw = hw0 * c + hd0 * s;
  const hd = hw0 * s + hd0 * c;
  return { minX: cx - hw, minY: cy - hh, minZ: cz - hd, maxX: cx + hw, maxY: cy + hh, maxZ: cz + hd };
}

function layersMatch(a: Collider3D, b: Collider3D): boolean {
  const la = a.layer ?? 1;
  const ma = a.mask ?? 0xffff;
  const lb = b.layer ?? 1;
  const mb = b.mask ?? 0xffff;
  return (la & mb) !== 0 && (lb & ma) !== 0;
}

/** Test overlap and return MTV pushing A out of B (or null if separated). */
export function computeOverlapMTV(
  tA: Transform3D,
  colA: Collider3D,
  tB: Transform3D,
  colB: Collider3D,
): { nx: number; ny: number; nz: number; depth: number } | null {
  const a = colliderWorldAABB(tA, colA);
  const b = colliderWorldAABB(tB, colB);

  // Broadphase AABB reject
  if (a.maxX <= b.minX || a.minX >= b.maxX || a.maxY <= b.minY || a.minY >= b.maxY || a.maxZ <= b.minZ || a.minZ >= b.maxZ) {
    return null;
  }

  // Sphere vs Sphere exact check
  if (colA.shape === 'sphere' && colB.shape === 'sphere') {
    const ax = (a.minX + a.maxX) * 0.5;
    const ay = (a.minY + a.maxY) * 0.5;
    const az = (a.minZ + a.maxZ) * 0.5;
    const bx = (b.minX + b.maxX) * 0.5;
    const by = (b.minY + b.maxY) * 0.5;
    const bz = (b.minZ + b.maxZ) * 0.5;
    const rA = (a.maxX - a.minX) * 0.5;
    const rB = (b.maxX - b.minX) * 0.5;
    const dx = ax - bx;
    const dy = ay - by;
    const dz = az - bz;
    const dist = Math.hypot(dx, dy, dz);
    const sum = rA + rB;
    if (dist >= sum) return null;
    if (dist < EPS) return { nx: 0, ny: 1, nz: 0, depth: sum };
    return { nx: dx / dist, ny: dy / dist, nz: dz / dist, depth: sum - dist };
  }

  // Sphere vs Box exact closest-point check (smooth corner sliding!)
  if (colA.shape === 'sphere' && colB.shape === 'box') {
    const ax = (a.minX + a.maxX) * 0.5;
    const ay = (a.minY + a.maxY) * 0.5;
    const az = (a.minZ + a.maxZ) * 0.5;
    const r = (a.maxX - a.minX) * 0.5;
    const cx = Math.max(b.minX, Math.min(ax, b.maxX));
    const cy = Math.max(b.minY, Math.min(ay, b.maxY));
    const cz = Math.max(b.minZ, Math.min(az, b.maxZ));
    const dx = ax - cx;
    const dy = ay - cy;
    const dz = az - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= r * r) return null;
    const dist = Math.sqrt(d2);
    if (dist > EPS) {
      return { nx: dx / dist, ny: dy / dist, nz: dz / dist, depth: r - dist };
    }
  }

  // Capsule/Cylinder vs Capsule/Cylinder (XZ circle + Y interval)
  if (
    (colA.shape === 'capsule' || colA.shape === 'cylinder') &&
    (colB.shape === 'capsule' || colB.shape === 'cylinder')
  ) {
    const ax = (a.minX + a.maxX) * 0.5;
    const az = (a.minZ + a.maxZ) * 0.5;
    const bx = (b.minX + b.maxX) * 0.5;
    const bz = (b.minZ + b.maxZ) * 0.5;
    const rA = (a.maxX - a.minX) * 0.5;
    const rB = (b.maxX - b.minX) * 0.5;
    const dx = ax - bx;
    const dz = az - bz;
    const dist = Math.hypot(dx, dz);
    const rSum = rA + rB;
    if (dist >= rSum) return null;
    const penXZ = rSum - dist;
    const penYUp = b.maxY - a.minY;
    const penYDown = a.maxY - b.minY;
    const minY = Math.min(penYUp, penYDown);
    if (minY < penXZ) {
      return { nx: 0, ny: penYUp < penYDown ? 1 : -1, nz: 0, depth: minY };
    }
    if (dist < EPS) return { nx: 1, ny: 0, nz: 0, depth: penXZ };
    return { nx: dx / dist, ny: 0, nz: dz / dist, depth: penXZ };
  }

  // Default AABB separating axis MTV
  const ox1 = b.maxX - a.minX;
  const ox2 = a.maxX - b.minX;
  const oy1 = b.maxY - a.minY;
  const oy2 = a.maxY - b.minY;
  const oz1 = b.maxZ - a.minZ;
  const oz2 = a.maxZ - b.minZ;

  const px = ox1 < ox2 ? ox1 : -ox2;
  const py = oy1 < oy2 ? oy1 : -oy2;
  const pz = oz1 < oz2 ? oz1 : -oz2;
  const axAbs = Math.abs(px);
  const ayAbs = Math.abs(py);
  const azAbs = Math.abs(pz);

  if (ayAbs <= axAbs && ayAbs <= azAbs) {
    return { nx: 0, ny: py >= 0 ? 1 : -1, nz: 0, depth: ayAbs };
  }
  if (axAbs <= azAbs) {
    return { nx: px >= 0 ? 1 : -1, ny: 0, nz: 0, depth: axAbs };
  }
  return { nx: 0, ny: 0, nz: pz >= 0 ? 1 : -1, depth: azAbs };
}

/** Sync TransformIso from Transform3D so 2D triggers/regions stay aligned. */
function syncIsoFrom3D(e: Entity, t3: Transform3D): void {
  const tIso = e.get<TransformIso>(C.Transform);
  if (tIso) {
    tIso.x = t3.x;
    tIso.y = t3.z;
    tIso.h = t3.y / LEVEL_HEIGHT_3D;
  }
}

/** Runtime state for 3D trigger volume tracking and active physics context. */
export class Physics3DState {
  /** Active trigger overlap keys ("triggerId:otherId") from previous frame. */
  private prevTriggers = new Set<string>();
  /** Current entities inside each trigger entity ID. */
  readonly insideTrigger = new Map<number, Set<number>>();
  /** Last stepped world/map/terrain so behaviors & scripts can run raycast3d / moveAndSlide3D anytime. */
  world: World | null = null;
  map: TileMap | null = null;
  terrain: Terrain3D | null = null;

  reset(): void {
    this.prevTriggers.clear();
    this.insideTrigger.clear();
    this.world = null;
    this.map = null;
    this.terrain = null;
  }

  getEntitiesInTrigger(triggerEntityId: number): number[] {
    const s = this.insideTrigger.get(triggerEntityId);
    return s ? [...s] : [];
  }

  updateTriggers(world: World, events?: EventBus): void {
    const curKeys = new Set<string>();
    const nextInside = new Map<number, Set<number>>();

    const colliders: Array<{ e: Entity; t3: Transform3D; col: Collider3D }> = [];
    for (const e of world.all()) {
      const t3 = e.get<Transform3D>(C3D.Transform3D);
      if (!t3) continue;
      const col = resolveEntityCollider3D(e);
      if (!col) continue;
      colliders.push({ e, t3, col });
    }

    for (let i = 0; i < colliders.length; i++) {
      const A = colliders[i]!;
      if (!A.col.isTrigger) continue;
      for (let j = 0; j < colliders.length; j++) {
        if (i === j) continue;
        const B = colliders[j]!;
        if (!layersMatch(A.col, B.col)) continue;
        if (!computeOverlapMTV(A.t3, A.col, B.t3, B.col)) continue;

        const key = `${A.e.id}:${B.e.id}`;
        curKeys.add(key);
        let set = nextInside.get(A.e.id);
        if (!set) {
          set = new Set<number>();
          nextInside.set(A.e.id, set);
        }
        set.add(B.e.id);

        if (!this.prevTriggers.has(key)) {
          events?.emit('trigger3d-enter', { trigger: A.e.id, entity: B.e.id });
        } else {
          events?.emit('trigger3d-stay', { trigger: A.e.id, entity: B.e.id });
        }
      }
    }

    for (const key of this.prevTriggers) {
      if (!curKeys.has(key)) {
        const [tid, oid] = key.split(':').map(Number);
        events?.emit('trigger3d-exit', { trigger: tid, entity: oid });
      }
    }

    this.prevTriggers = curKeys;
    this.insideTrigger.clear();
    for (const [k, v] of nextInside) this.insideTrigger.set(k, v);
  }
}

/** Shared runtime Physics3DState singleton (reset when a PlaySession starts/stops). */
export const physics3dState = new Physics3DState();

/** Resolve TileMap horizontal wall collisions for a moving collider with step-up support. */
function resolveTileMapWalls3D(
  t3: Transform3D,
  col: Collider3D,
  map: TileMap | null | undefined,
  stepHeight = 0.45,
): { hitWall: boolean; groundY: number | null } {
  if (!map) return { hitWall: false, groundY: null };
  let hitWall = false;
  const box = colliderWorldAABB(t3, col);
  const footY = box.minY;
  const minGX = Math.max(0, Math.floor(box.minX));
  const maxGX = Math.min(map.width - 1, Math.floor(box.maxX));
  const minGZ = Math.max(0, Math.floor(box.minZ));
  const maxGZ = Math.min(map.height - 1, Math.floor(box.maxZ));

  let bestGround: number | null = sampleTileMapHeight3D(t3.x, t3.z, map);

  for (let gz = minGZ; gz <= maxGZ; gz++) {
    for (let gx = minGX; gx <= maxGX; gx++) {
      const flags = map.getFlags(gx, gz);
      const isSolidWall = Boolean(flags & FLAG.BLOCK);
      const slopeInfo = map.getSlope(gx, gz);
      const cellTop = (map.getHeight(gx, gz) + (slopeInfo && slopeInfo.dir !== SLOPE.NONE ? 0.5 : 0)) * LEVEL_HEIGHT_3D;
      const wallTop = isSolidWall ? Math.max(cellTop + 2.5, box.maxY + 1) : cellTop;

      if (!isSolidWall && cellTop <= footY + stepHeight) {
        // Walkable surface / step-up
        if (t3.x >= gx && t3.x <= gx + 1 && t3.z >= gz && t3.z <= gz + 1) {
          const exact = sampleTileMapHeight3D(t3.x, t3.z, map);
          if (exact !== null && (bestGround === null || exact > bestGround)) bestGround = exact;
        }
        continue;
      }

      // Blocking wall cell AABB [gx..gx+1, -10..wallTop, gz..gz+1]
      const curBox = colliderWorldAABB(t3, col);
      if (curBox.maxX <= gx || curBox.minX >= gx + 1 || curBox.maxZ <= gz || curBox.minZ >= gz + 1 || curBox.minY >= wallTop) {
        continue;
      }
      const ox1 = gx + 1 - curBox.minX;
      const ox2 = curBox.maxX - gx;
      const oz1 = gz + 1 - curBox.minZ;
      const oz2 = curBox.maxZ - gz;
      const px = ox1 < ox2 ? ox1 : -ox2;
      const pz = oz1 < oz2 ? oz1 : -oz2;
      if (Math.abs(px) < Math.abs(pz)) {
        t3.x += px;
      } else {
        t3.z += pz;
      }
      hitWall = true;
    }
  }

  return { hitWall, groundY: bestGround };
}

/**
 * Character controller move-and-slide in 3D space:
 * Resolves static Collider3Ds (box/sphere/capsule/cylinder), TileMap ledges/walls, and Terrain3D smoothly!
 */
export function moveAndSlide3D(
  ctx: Physics3DContext,
  entity: Entity,
  dx: number,
  dy: number,
  dz: number,
  opts: { floorY?: number; stepHeight?: number; collider?: Collider3D } = {},
): MoveAndSlideResult {
  const t3 = entity.get<Transform3D>(C3D.Transform3D);
  if (!t3) return { grounded: true, hitWall: false, hitCeiling: false, collidedEntities: [], groundY: opts.floorY ?? 0 };
  const col = opts.collider ?? resolveEntityCollider3D(entity) ?? makeCollider3D({ shape: 'capsule', radius: 0.36, height: 1.75, offsetY: 0.875 });
  const stepHeight = opts.stepHeight ?? 0.45;
  const floorY = opts.floorY ?? 0;

  let hitWall = false;
  let hitCeiling = false;
  let grounded = false;
  const collidedEntities: number[] = [];

  // Sub-step large displacements so fast characters/projectiles never tunnel through thin walls!
  const totalMove = Math.hypot(dx, dy, dz);
  const substeps = Math.max(1, Math.min(16, Math.ceil(totalMove / 0.2)));
  const sdx = dx / substeps;
  const sdy = dy / substeps;
  const sdz = dz / substeps;

  for (let step = 0; step < substeps; step++) {
    // Move horizontally first, then vertically so wall sliding stays crisp
    t3.x += sdx;
    t3.z += sdz;

    // 1. TileMap wall collisions
    const tmRes = resolveTileMapWalls3D(t3, col, ctx.map, stepHeight);
    if (tmRes.hitWall) hitWall = true;

    // 2. Entity static / solid Collider3D collisions (XZ pass)
    for (const other of ctx.world.all()) {
      if (other.id === entity.id) continue;
      const ot3 = other.get<Transform3D>(C3D.Transform3D);
      if (!ot3) continue;
      const ocol = resolveEntityCollider3D(other);
      if (!ocol || ocol.isTrigger || !layersMatch(col, ocol)) continue;

      const mtv = computeOverlapMTV(t3, col, ot3, ocol);
      if (!mtv) continue;

      // Allow stepping up onto low obstacles
      const myBox = colliderWorldAABB(t3, col);
      const otherBox = colliderWorldAABB(ot3, ocol);
      if (otherBox.maxY - myBox.minY <= stepHeight && otherBox.maxY > myBox.minY) {
        t3.y += otherBox.maxY - myBox.minY;
        grounded = true;
      } else if (Math.abs(mtv.ny) < 0.65) {
        t3.x += mtv.nx * mtv.depth;
        t3.z += mtv.nz * mtv.depth;
        hitWall = true;
      }
      if (!collidedEntities.includes(other.id)) collidedEntities.push(other.id);
    }

    // 3. Vertical movement
    t3.y += sdy;

    for (const other of ctx.world.all()) {
      if (other.id === entity.id) continue;
      const ot3 = other.get<Transform3D>(C3D.Transform3D);
      if (!ot3) continue;
      const ocol = resolveEntityCollider3D(other);
      if (!ocol || ocol.isTrigger || !layersMatch(col, ocol)) continue;

      const mtv = computeOverlapMTV(t3, col, ot3, ocol);
      if (!mtv) continue;
      if (mtv.ny > 0.5) {
        t3.y += mtv.depth;
        grounded = true;
      } else if (mtv.ny < -0.5) {
        t3.y -= mtv.depth;
        hitCeiling = true;
      } else {
        t3.x += mtv.nx * mtv.depth;
        t3.z += mtv.nz * mtv.depth;
        hitWall = true;
      }
      if (!collidedEntities.includes(other.id)) collidedEntities.push(other.id);
    }
  }

  // 4. World ground (TileMap + Terrain3D + floorY)
  const groundY = sampleWorldGroundY(t3.x, t3.z, ctx.map, ctx.terrain, floorY);
  const footOffset = colliderWorldAABB(t3, col).minY - t3.y;
  if (t3.y + footOffset <= groundY + 0.005) {
    t3.y = groundY - footOffset;
    grounded = true;
  }

  syncIsoFrom3D(entity, t3);
  return { grounded, hitWall, hitCeiling, collidedEntities, groundY };
}

/** Step all dynamic Body3D rigidbodies and 3D Trigger Volumes for `dt` seconds. */
export function stepPhysics3D(ctx: Physics3DContext, dt: number): void {
  const stepDt = Math.min(0.05, Math.max(0.0001, dt));
  const grav = ctx.gravity ?? DEFAULT_GRAVITY;
  physics3dState.world = ctx.world;
  physics3dState.map = ctx.map ?? null;
  physics3dState.terrain = ctx.terrain ?? null;

  interface BodyItem {
    e: Entity;
    t3: Transform3D;
    body: Body3D;
    col: Collider3D;
  }

  const items: BodyItem[] = [];
  const staticColliders: Array<{ e: Entity; t3: Transform3D; col: Collider3D }> = [];

  for (const e of ctx.world.all()) {
    const t3 = e.get<Transform3D>(C3D.Transform3D);
    if (!t3) continue;
    const body = e.get<Body3D>(C3D.Body3D);
    const col = resolveEntityCollider3D(e);
    if (!col) continue;
    if (body && body.mode === 'dynamic') {
      items.push({ e, t3, body, col });
    } else if (!col.isTrigger) {
      staticColliders.push({ e, t3, col });
    }
  }

  // 1. Integrate forces & velocities for dynamic Body3Ds
  for (const item of items) {
    const { t3, body, col } = item;
    let vx = body.vx ?? 0;
    let vy = body.vy ?? 0;
    let vz = body.vz ?? 0;

    vy -= grav * (body.gravityScale ?? 1) * stepDt;

    const dragFactor = Math.max(0, 1 - (body.drag ?? 0.1) * stepDt);
    vx *= dragFactor;
    vz *= dragFactor;

    t3.x += vx * stepDt;
    t3.y += vy * stepDt;
    t3.z += vz * stepDt;
    body.grounded = false;

    // World ground (TileMap + Terrain3D)
    const groundY = sampleWorldGroundY(t3.x, t3.z, ctx.map, ctx.terrain, 0);
    const box = colliderWorldAABB(t3, col);
    const footOffset = box.minY - t3.y;
    if (t3.y + footOffset <= groundY) {
      t3.y = groundY - footOffset;
      if (vy < -0.5 && (body.bounciness ?? 0) > 0.02) {
        vy = -vy * Math.min(0.95, body.bounciness);
      } else {
        vy = 0;
        body.grounded = true;
      }
      // Surface friction
      const fric = Math.max(0, 1 - (body.friction ?? 0.5) * 8 * stepDt);
      vx *= fric;
      vz *= fric;
    }

    // TileMap walls
    const wall = resolveTileMapWalls3D(t3, col, ctx.map, 0.25);
    if (wall.hitWall) {
      const b = Math.min(0.9, body.bounciness ?? 0.1);
      vx *= -b;
      vz *= -b;
    }

    // Collide against static Collider3Ds
    for (const sc of staticColliders) {
      if (sc.e.id === item.e.id || !layersMatch(col, sc.col)) continue;
      const mtv = computeOverlapMTV(t3, col, sc.t3, sc.col);
      if (!mtv) continue;
      t3.x += mtv.nx * mtv.depth;
      t3.y += mtv.ny * mtv.depth;
      t3.z += mtv.nz * mtv.depth;
      const vn = vx * mtv.nx + vy * mtv.ny + vz * mtv.nz;
      if (vn < 0) {
        const restitution = Math.min(0.95, body.bounciness ?? 0.1);
        const j = -(1 + restitution) * vn;
        vx += j * mtv.nx;
        vy += j * mtv.ny;
        vz += j * mtv.nz;
      }
      if (mtv.ny > 0.5) {
        body.grounded = true;
        if (Math.abs(vy) < 0.35) vy = 0;
        const fric = Math.max(0, 1 - (body.friction ?? 0.5) * 8 * stepDt);
        vx *= fric;
        vz *= fric;
      }
      ctx.events?.emit('collision3d', { a: item.e.id, b: sc.e.id, normal: { x: mtv.nx, y: mtv.ny, z: mtv.nz } });
    }

    body.vx = vx;
    body.vy = vy;
    body.vz = vz;
  }

  // 2. Dynamic vs Dynamic collisions
  for (let i = 0; i < items.length; i++) {
    const A = items[i]!;
    for (let j = i + 1; j < items.length; j++) {
      const B = items[j]!;
      if (!layersMatch(A.col, B.col)) continue;
      const mtv = computeOverlapMTV(A.t3, A.col, B.t3, B.col);
      if (!mtv) continue;

      const invA = 1 / Math.max(0.05, A.body.mass || 1);
      const invB = 1 / Math.max(0.05, B.body.mass || 1);
      const invSum = invA + invB;

      A.t3.x += mtv.nx * mtv.depth * (invA / invSum);
      A.t3.y += mtv.ny * mtv.depth * (invA / invSum);
      A.t3.z += mtv.nz * mtv.depth * (invA / invSum);
      B.t3.x -= mtv.nx * mtv.depth * (invB / invSum);
      B.t3.y -= mtv.ny * mtv.depth * (invB / invSum);
      B.t3.z -= mtv.nz * mtv.depth * (invB / invSum);

      const rvx = (A.body.vx ?? 0) - (B.body.vx ?? 0);
      const rvy = (A.body.vy ?? 0) - (B.body.vy ?? 0);
      const rvz = (A.body.vz ?? 0) - (B.body.vz ?? 0);
      const velAlongNormal = rvx * mtv.nx + rvy * mtv.ny + rvz * mtv.nz;
      if (velAlongNormal < 0) {
        const e = Math.min(0.95, Math.max(A.body.bounciness ?? 0.1, B.body.bounciness ?? 0.1));
        const impulse = (-(1 + e) * velAlongNormal) / invSum;
        A.body.vx = (A.body.vx ?? 0) + impulse * invA * mtv.nx;
        A.body.vy = (A.body.vy ?? 0) + impulse * invA * mtv.ny;
        A.body.vz = (A.body.vz ?? 0) + impulse * invA * mtv.nz;
        B.body.vx = (B.body.vx ?? 0) - impulse * invB * mtv.nx;
        B.body.vy = (B.body.vy ?? 0) - impulse * invB * mtv.ny;
        B.body.vz = (B.body.vz ?? 0) - impulse * invB * mtv.nz;
      }

      if (mtv.ny > 0.5) A.body.grounded = true;
      if (mtv.ny < -0.5) B.body.grounded = true;
      ctx.events?.emit('collision3d', { a: A.e.id, b: B.e.id, normal: { x: mtv.nx, y: mtv.ny, z: mtv.nz } });
    }
  }

  for (const item of items) {
    syncIsoFrom3D(item.e, item.t3);
  }

  // 3. Trigger volumes
  physics3dState.updateTriggers(ctx.world, ctx.events);
}

/** Apply an instantaneous impulse (N*s) to an entity with Body3D. */
export function applyImpulse3D(entity: Entity, ix: number, iy: number, iz: number): boolean {
  const body = entity.get<Body3D>(C3D.Body3D);
  if (!body || body.mode !== 'dynamic') return false;
  const invMass = 1 / Math.max(0.05, body.mass || 1);
  body.vx = (body.vx ?? 0) + ix * invMass;
  body.vy = (body.vy ?? 0) + iy * invMass;
  body.vz = (body.vz ?? 0) + iz * invMass;
  if (iy > 0.1) body.grounded = false;
  return true;
}

/** Ray-AABB slab intersection returning distance and surface normal (or null). */
function intersectRayAABB(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  box: AABB3D,
  maxDist: number,
): { t: number; normal: Vec3 } | null {
  let tmin = 0;
  let tmax = maxDist;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  const axes: Array<[number, number, number, number, number, number, number]> = [
    [ox, dx, box.minX, box.maxX, 1, 0, 0],
    [oy, dy, box.minY, box.maxY, 0, 1, 0],
    [oz, dz, box.minZ, box.maxZ, 0, 0, 1],
  ];

  for (const [o, d, bmin, bmax, ax, ay, az] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < bmin || o > bmax) return null;
      continue;
    }
    let t1 = (bmin - o) / d;
    let t2 = (bmax - o) / d;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = ax * sign;
      ny = ay * sign;
      nz = az * sign;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }

  if (tmin < 0 || tmin > maxDist) return null;
  return { t: tmin, normal: { x: nx, y: ny, z: nz } };
}

/** Ray-Sphere intersection returning distance and surface normal (or null). */
function intersectRaySphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
  maxDist: number,
): { t: number; normal: Vec3 } | null {
  const mx = ox - cx;
  const my = oy - cy;
  const mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz;
  const c = mx * mx + my * my + mz * mz - r * r;
  if (c > 0 && b > 0) return null;
  const discr = b * b - c;
  if (discr < 0) return null;
  let t = -b - Math.sqrt(discr);
  if (t < 0) t = 0;
  if (t > maxDist) return null;
  const hx = ox + dx * t - cx;
  const hy = oy + dy * t - cy;
  const hz = oz + dz * t - cz;
  const len = Math.hypot(hx, hy, hz) || 1;
  return { t, normal: { x: hx / len, y: hy / len, z: hz / len } };
}

/**
 * Cast a 3D gameplay ray against entity Collider3Ds, TileMap solid blocks/floors, and Terrain3D!
 */
export function raycast3D(
  ctx: Physics3DContext,
  origin: Vec3,
  direction: Vec3,
  opts: Raycast3DOptions = {},
): Raycast3DHit | null {
  const len = Math.hypot(direction.x, direction.y, direction.z);
  if (len < EPS) return null;
  const dx = direction.x / len;
  const dy = direction.y / len;
  const dz = direction.z / len;
  const maxDist = Math.max(0.01, opts.maxDistance ?? 100);
  const layerMask = opts.layerMask ?? 0xffff;

  let best: Raycast3DHit | null = null;
  let bestDist = maxDist;

  // 1. Test entities with Collider3D (or Mesh3D fallback if tag matched / solid)
  for (const e of ctx.world.all()) {
    if (e.id === opts.excludeEntityId) continue;
    if (opts.tag && !e.tags.has(opts.tag)) continue;
    const t3 = e.get<Transform3D>(C3D.Transform3D);
    if (!t3) continue;
    let col = resolveEntityCollider3D(e);
    if (!col) {
      // Allow raycasting meshes even without Body3D so shooting/clicking 3D objects works out of the box!
      const mesh = e.get<Mesh3D>(C3D.Mesh3D);
      if (!mesh || !mesh.visible || mesh.shape === 'empty') continue;
      if (mesh.shape === 'humanoid' || mesh.shape === 'gltf') {
        col = makeCollider3D({ shape: 'capsule', radius: 0.38, height: 1.75, offsetY: 0.875 });
      } else if (mesh.shape === 'sphere') {
        col = makeCollider3D({ shape: 'sphere', radius: mesh.radius || 0.5, offsetY: mesh.radius || 0.5 });
      } else {
        const h = mesh.h || 1;
        col = makeCollider3D({ shape: 'box', w: mesh.w || 1, h, d: mesh.d || 1, offsetY: h * 0.5 });
      }
    }
    if (col.isTrigger && !opts.includeTriggers) continue;
    if (((col.layer ?? 1) & layerMask) === 0) continue;

    const box = colliderWorldAABB(t3, col);
    let hit: { t: number; normal: Vec3 } | null = null;
    if (col.shape === 'sphere') {
      const cx = (box.minX + box.maxX) * 0.5;
      const cy = (box.minY + box.maxY) * 0.5;
      const cz = (box.minZ + box.maxZ) * 0.5;
      const r = (box.maxX - box.minX) * 0.5;
      hit = intersectRaySphere(origin.x, origin.y, origin.z, dx, dy, dz, cx, cy, cz, r, bestDist);
    } else {
      hit = intersectRayAABB(origin.x, origin.y, origin.z, dx, dy, dz, box, bestDist);
    }

    if (hit && hit.t < bestDist) {
      bestDist = hit.t;
      best = {
        kind: 'entity',
        distance: hit.t,
        point: { x: origin.x + dx * hit.t, y: origin.y + dy * hit.t, z: origin.z + dz * hit.t },
        normal: hit.normal,
        entityId: e.id,
        entity: e,
        isTrigger: col.isTrigger,
      };
    }
  }

  // 2. Test TileMap cells & Terrain3D via coarse ray-march + binary refine
  if ((!opts.ignoreTileMap && ctx.map) || (!opts.ignoreTerrain && ctx.terrain?.enabled)) {
    const step = 0.25;
    let prevT = 0;
    for (let t = step; t <= bestDist; t += step) {
      const px = origin.x + dx * t;
      const py = origin.y + dy * t;
      const pz = origin.z + dz * t;

      let hitKind: 'tilemap' | 'terrain' | null = null;
      if (!opts.ignoreTileMap && ctx.map) {
        const tmH = sampleTileMapHeight3D(px, pz, ctx.map);
        if (tmH !== null) {
          const gx = Math.floor(px);
          const gz = Math.floor(pz);
          const solid = Boolean(ctx.map.getFlags(gx, gz) & FLAG.BLOCK);
          if (py <= tmH || (solid && py <= tmH + 2.5)) {
            hitKind = 'tilemap';
          }
        }
      }
      if (!hitKind && !opts.ignoreTerrain && ctx.terrain?.enabled) {
        const th = sampleTerrainHeight3D(px, pz, ctx.terrain);
        if (th !== null && py <= th) {
          hitKind = 'terrain';
        }
      }

      if (hitKind) {
        // Binary refine between prevT and t
        let lo = prevT;
        let hi = t;
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin.x + dx * mid;
          const my = origin.y + dy * mid;
          const mz = origin.z + dz * mid;
          const h =
            hitKind === 'terrain'
              ? sampleTerrainHeight3D(mx, mz, ctx.terrain)
              : sampleTileMapHeight3D(mx, mz, ctx.map);
          const solid =
            hitKind === 'tilemap' && ctx.map
              ? Boolean(ctx.map.getFlags(Math.floor(mx), Math.floor(mz)) & FLAG.BLOCK)
              : false;
          if (h !== null && (my <= h || (solid && my <= h + 2.5))) hi = mid;
          else lo = mid;
        }
        if (hi < bestDist) {
          bestDist = hi;
          best = {
            kind: hitKind,
            distance: hi,
            point: { x: origin.x + dx * hi, y: origin.y + dy * hi, z: origin.z + dz * hi },
            normal: { x: 0, y: 1, z: 0 },
          };
        }
        break;
      }
      prevT = t;
    }
  }

  return best;
}

/**
 * Spring-arm camera collision resolver: casts from pivot (player head/shoulder) to desired camera position
 * and pulls the camera inward if blocked by walls, terrain, or solid colliders.
 */
export function resolveSpringArm3D(
  ctx: Physics3DContext,
  pivot: Vec3,
  desiredPos: Vec3,
  opts: { radius?: number; excludeEntityId?: number } = {},
): Vec3 {
  const dx = desiredPos.x - pivot.x;
  const dy = desiredPos.y - pivot.y;
  const dz = desiredPos.z - pivot.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.05) return { ...desiredPos };

  const radius = Math.max(0.05, opts.radius ?? 0.3);
  const hit = raycast3D(ctx, pivot, { x: dx / dist, y: dy / dist, z: dz / dist }, {
    maxDistance: dist,
    excludeEntityId: opts.excludeEntityId,
    includeTriggers: false,
  });
  if (!hit) return { ...desiredPos };

  const safeDist = Math.max(0.4, hit.distance - radius);
  const ratio = safeDist / dist;
  return {
    x: pivot.x + dx * ratio,
    y: pivot.y + dy * ratio,
    z: pivot.z + dz * ratio,
  };
}
