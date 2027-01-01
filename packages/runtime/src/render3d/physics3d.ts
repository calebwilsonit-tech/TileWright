import RAPIER from '@dimforge/rapier3d-compat';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { TICK_DT } from '../core/timestep';
import { colliderBounds3D, colliderDesc3D, colliderOffset3D, localMatrix3D, PhysicsTransforms3D, terrainCollider3D, tileCollider3D } from './collision-shapes3d';
import { C, type TransformIso } from '../scene/components';
import type { Entity, World } from '../scene/world';
import type { EventBus } from '../core/events';
import type { CompatFlags } from '../project/compat';
import { FLAG, SLOPE, type TileMap } from '../tilemap/tilemap';
import {
  C3D,
  LEVEL_HEIGHT_3D,
  makeCollider3D,
  type Body3D,
  type Collider3D,
  type Joint3D,
  type Mesh3D,
  type Terrain3D,
  type Transform3D,
  type Water3D,
} from './types';

import type { Vec3, Vehicle3D } from './physics-api3d';
import { simulateVehicle3D, type WaterVolume3D } from './vehicle3d';
export type { Vec3 } from './physics-api3d';

// The compat build embeds the bytes. Every host starts with an initialized, synchronous solver.
await RAPIER.init();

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
  /** Also hit visible meshes that have no collider. Off unless a `tag` is asked for: decoration is not solid. */
  includeVisuals?: boolean;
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
  surface?: string;
}

export interface Physics3DContext {
  world: World;
  map?: TileMap | null;
  terrain?: Terrain3D | null;
  water?: Water3D | null;
  events?: EventBus;
  gravity?: number;
  compat?: Pick<CompatFlags, 'authoredGround3D'>;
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

/** Height of the terrain at world (x, z), on the same triangles it is drawn and collided with, or null if outside it. */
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

  // each cell is split from its (0, 1) corner to its (1, 0) corner
  const height = tx + tz <= 1
    ? h00 + (h10 - h00) * tx + (h01 - h00) * tz
    : h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
  return terrain.baseY + height;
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
  return e.get<Collider3D>(C3D.Collider3D) ?? (e.has(C3D.Body3D) ? meshCollider(e.get<Mesh3D>(C3D.Mesh3D)) : null);
}

function meshCollider(mesh?: Mesh3D): Collider3D {
  if (!mesh) return makeCollider3D();
  if (mesh.shape === 'humanoid' || mesh.shape === 'gltf') {
    return makeCollider3D({ shape: 'capsule', radius: 0.38, height: 1.75, offsetY: 0.875 });
  }
  if (mesh.shape === 'creature') {
    const s = Math.max(0.25, Math.min(4, mesh.creature?.scale ?? 1));
    const arch = mesh.creature?.archetype ?? 'quadruped';
    if (arch === 'arachnid') return makeCollider3D({ shape: 'box', w: 1.1 * s, h: 0.65 * s, d: 1.1 * s, offsetY: 0.325 * s });
    if (arch === 'avian') return makeCollider3D({ shape: 'capsule', radius: 0.32 * s, height: 0.95 * s, offsetY: 0.475 * s });
    return makeCollider3D({ shape: 'box', w: 0.72 * s, h: 1.05 * s, d: 1.35 * s, offsetY: 0.525 * s });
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

export function colliderWorldAABB(t3: Transform3D, col: Collider3D, worldMatrix = localMatrix3D(t3)): AABB3D {
  const { min, max } = colliderBounds3D(worldMatrix, col);
  return { minX: min.x, minY: min.y, minZ: min.z, maxX: max.x, maxY: max.y, maxZ: max.z };
}

/** Contact normal and penetration for two colliders outside a running simulation. */
export function computeOverlapMTV(tA: Transform3D, colA: Collider3D, tB: Transform3D, colB: Collider3D): { nx: number; ny: number; nz: number; depth: number } | null {
  const a = shapePose(localMatrix3D(tA), colA);
  const b = shapePose(localMatrix3D(tB), colB);
  if (!a.desc || !b.desc) return null;
  const contact = a.desc.shape.contactShape(a.position, a.rotation, b.desc.shape, b.position, b.rotation, 0);
  if (!contact || contact.distance >= 0) return null;
  return { nx: contact.normal2.x, ny: contact.normal2.y, nz: contact.normal2.z, depth: -contact.distance };
}

const zero = { x: 0, y: 0, z: 0 };
const unitRotation = { x: 0, y: 0, z: 0, w: 1 };
const up = { x: 0, y: 1, z: 0 };
const toDegrees = 180 / Math.PI;

function shapePose(matrix: Matrix4, col: Collider3D) {
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  matrix.decompose(position, rotation, scale);
  position.add(colliderOffset3D(col, scale).applyQuaternion(rotation));
  return { position, rotation, desc: colliderDesc3D(col, scale) };
}

function syncIsoFrom3D(entity: Entity, position: Vec3): void {
  const iso = entity.get<TransformIso>(C.Transform);
  if (iso) {
    iso.x = position.x;
    iso.y = position.z;
    iso.h = position.y / LEVEL_HEIGHT_3D;
  }
}

function groups(col: Collider3D): number {
  return (((col.layer ?? 1) & 0xffff) << 16) | ((col.mask ?? 0xffff) & 0xffff);
}

function groupsMatch(a: number, b: number): boolean {
  return ((a >>> 16) & b & 0xffff) !== 0 && ((b >>> 16) & a & 0xffff) !== 0;
}

function samplesChanged(samples?: ArrayLike<number>, snapshot?: ArrayLike<number>): boolean {
  if (samples?.length !== snapshot?.length) return true;
  if (!samples || !snapshot) return false;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i] !== snapshot[i]) return true;
  }
  return false;
}

function sameVector(a: Vec3, b: Vec3): boolean {
  return Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS && Math.abs(a.z - b.z) < EPS;
}

function sameRotation(b: Quaternion, a: RAPIER.Rotation): boolean {
  const sign = b.x * a.x + b.y * a.y + b.z * a.z + b.w * a.w < 0 ? -1 : 1;
  return Math.abs(a.w - b.w * sign) < EPS && sameVector(a, { x: b.x * sign, y: b.y * sign, z: b.z * sign });
}

type ContactKind = Raycast3DHit['kind'] | 'floor';
interface ContactSource {
  kind: ContactKind;
  entity?: Entity;
  surface: string;
}
interface BodyEntry {
  entity: Entity;
  mode: Body3D['mode'];
  rigid: RAPIER.RigidBody;
  collider: RAPIER.Collider | null;
  shapeKey: string;
  motionKey: string;
  kinematicStart?: { position: Vec3; rotation: RAPIER.Rotation };
  vertices?: number[];
  indices?: number[];
  heights?: number[];
}

function configureBody(rigid: RAPIER.RigidBody, body: Body3D): void {
  const velocity = { x: body.vx ?? 0, y: body.vy ?? 0, z: body.vz ?? 0 };
  const angular = { x: body.wx ?? 0, y: body.wy ?? 0, z: body.wz ?? 0 };
  if (!sameVector(rigid.linvel(), velocity)) rigid.setLinvel(velocity, true);
  if (!body.lockRotation && !sameVector(rigid.angvel(), angular)) rigid.setAngvel(angular, true);
}

interface BodyImpulse {
  linear?: Vec3;
  point?: Vec3;
  torque?: Vec3;
}
const pendingImpulses = new WeakMap<Entity, BodyImpulse[]>();

function queueImpulse(entity: Entity, impulse: BodyImpulse): boolean {
  if (entity.get<Body3D>(C3D.Body3D)?.mode !== 'dynamic') return false;
  const pending = pendingImpulses.get(entity) ?? [];
  pending.push(impulse);
  pendingImpulses.set(entity, pending);
  return true;
}

export function applyImpulseAtPoint3D(entity: Entity, impulse: Vec3, worldPoint: Vec3): boolean {
  return queueImpulse(entity, { linear: { ...impulse }, point: { ...worldPoint } });
}

export function applyTorqueImpulse3D(entity: Entity, impulse: Vec3): boolean {
  return queueImpulse(entity, { torque: { ...impulse } });
}

/** Apply an instantaneous center-of-mass impulse (N·s), visible immediately in Body3D. */
export function applyImpulse3D(entity: Entity, ix: number, iy: number, iz: number): boolean {
  const body = entity.get<Body3D>(C3D.Body3D);
  if (body?.mode !== 'dynamic') return false;
  const invMass = 1 / Math.max(0.05, body.mass || 1);
  body.vx = (body.vx ?? 0) + ix * invMass;
  body.vy = (body.vy ?? 0) + iy * invMass;
  body.vz = (body.vz ?? 0) + iz * invMass;
  if (iy > 0.1) body.grounded = false;
  return true;
}

class RapierScene3D {
  readonly rapier = new RAPIER.World({ x: 0, y: -DEFAULT_GRAVITY, z: 0 });
  readonly character = this.rapier.createCharacterController(0.001);
  readonly entries = new Map<number, BodyEntry>();
  readonly sources = new Map<number, ContactSource>();
  readonly inside = new Map<number, Set<number>>();
  readonly joints = new Map<number, { key: string; joint: RAPIER.ImpulseJoint }>();
  private mapCollider: RAPIER.Collider | null = null;
  private terrainCollider: RAPIER.Collider | null = null;
  private floor: RAPIER.Collider | null = null;
  private mapCache: Uint8Array[] = [];
  private terrainSignature: unknown[] = [];
  private terrainHeights?: number[];
  authoredGround = false;
  private dirty = true;
  map: TileMap | null = null;
  terrain: Terrain3D | null = null;
  elapsed = 0;

  constructor() {
    this.rapier.timestep = TICK_DT;
    this.rapier.integrationParameters.maxCcdSubsteps = 4;
  }

  removeCollider(collider: RAPIER.Collider | null): void {
    if (!collider) return;
    this.sources.delete(collider.handle);
    this.rapier.removeCollider(collider, true);
    this.dirty = true;
  }

  private get environmentGroups(): number {
    return this.authoredGround ? 0x1ffff : 0xffffffff;
  }

  private environmentCollider(desc: RAPIER.ColliderDesc | null, kind: ContactKind, surface = 'default'): RAPIER.Collider | null {
    if (!desc) return null;
    const collider = this.rapier.createCollider(desc.setCollisionGroups(this.environmentGroups));
    this.sources.set(collider.handle, { kind, surface });
    this.dirty = true;
    return collider;
  }

  private syncEnvironment(ctx: Physics3DContext): void {
    const map = ctx.map !== undefined ? ctx.map : this.map;
    const terrain = ctx.terrain !== undefined ? ctx.terrain : this.terrain;
    const authoredGround = ctx.compat?.authoredGround3D ?? this.authoredGround;
    if (authoredGround !== this.authoredGround) {
      this.authoredGround = authoredGround;
      for (const collider of [this.mapCollider, this.terrainCollider, this.floor]) {
        collider?.setCollisionGroups(this.environmentGroups);
      }
    }
    const layers = map ? [map.heights, map.slopes, map.flags] : [];
    if (map !== this.map || layers.some((layer, i) => samplesChanged(layer, this.mapCache[i]))) {
      this.removeCollider(this.mapCollider);
      this.mapCollider = this.environmentCollider(map ? tileCollider3D(map) : null, 'tilemap');
      this.mapCache = layers.map((layer) => layer.slice());
      this.map = map;
    }
    const heights = terrain?.enabled ? terrain.heights : undefined;
    const signature = terrain?.enabled ? [terrain.width, terrain.depth, terrain.segments, terrain.offsetX, terrain.offsetZ, terrain.baseY, terrain.surface, terrain.physicsSurface] : [];
    if (signature.length !== this.terrainSignature.length || signature.some((value, i) => value !== this.terrainSignature[i])
      || samplesChanged(heights, this.terrainHeights)) {
      this.removeCollider(this.terrainCollider);
      this.terrainCollider = this.environmentCollider(terrain?.enabled ? terrainCollider3D(terrain) : null, 'terrain', terrain?.physicsSurface ?? terrain?.surface);
      this.terrainSignature = signature;
      this.terrainHeights = heights?.slice();
    }
    this.terrain = terrain;
    if (!this.authoredGround || (!map && !terrain?.enabled)) {
      this.floor ??= this.environmentCollider(new RAPIER.ColliderDesc(new RAPIER.HalfSpace(up)).setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max), 'floor');
    } else if (this.floor) {
      this.removeCollider(this.floor);
      this.floor = null;
    }
  }

  private syncEntry(entity: Entity, matrix: Matrix4, col: Collider3D, body: Body3D | undefined): void {
    const mode = body?.mode ?? 'static';
    let entry = this.entries.get(entity.id);
    if (entry && (entry.entity !== entity || entry.mode !== mode)) {
      this.removeEntry(entry);
      entry = undefined;
    }
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    matrix.decompose(position, rotation, scale);
    if (!entry) {
      const desc = mode === 'dynamic' ? RAPIER.RigidBodyDesc.dynamic()
        : mode === 'kinematic' ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.fixed();
      const rigid = this.rapier.createRigidBody(desc.setTranslation(position.x, position.y, position.z).setRotation(rotation));
      entry = { entity, mode, rigid, collider: null, shapeKey: '', motionKey: '' };
      this.entries.set(entity.id, entry);
    }
    const { rigid } = entry;
    // Ground is a surface with nothing inside: a body put (new, or moved by the game) into it would fall through or be flung out.
    if (mode === 'dynamic' && !col.isTrigger) {
      const moved = !entry.shapeKey || position.distanceToSquared(new Vector3().copy(rigid.translation())) > 1e-4;
      if (moved) position.y += this.buried(entity, matrix, col);
    }
    const prevPosition = rigid.translation();
    const prevRotation = rigid.rotation();
    const translated = !sameVector(prevPosition, position);
    const rotated = !sameRotation(rotation, prevRotation);
    if (translated || rotated) {
      // Queries see the authored pose immediately. The next solver tick still needs the starting pose to compute platform velocity.
      if (mode === 'kinematic') entry.kinematicStart ??= { position: prevPosition, rotation: prevRotation };
      if (translated) rigid.setTranslation(position, true);
      if (rotated) rigid.setRotation(rotation, true);
      this.dirty = true;
    }
    const mass = Math.max(0.05, body?.mass || 1);
    const key = [
      col.shape, col.w, col.h, col.d, col.radius, col.height, col.offsetX, col.offsetY, col.offsetZ,
      col.isTrigger, groups(col), col.heightfield?.rows, col.heightfield?.columns,
      ...scale.toArray().map((v) => Math.round(v * 1e5)), mass, body?.friction, body?.bounciness,
    ].join('|');
    if (key !== entry.shapeKey || col.vertices !== entry.vertices || col.indices !== entry.indices || col.heightfield?.heights !== entry.heights) {
      this.removeCollider(entry.collider);
      const desc = colliderDesc3D(col, scale);
      if (desc) {
        const offset = colliderOffset3D(col, scale);
        desc.setTranslation(offset.x, offset.y, offset.z)
          .setSensor(!!col.isTrigger)
          .setCollisionGroups(groups(col))
          .setFriction(Math.max(0, body?.friction ?? 0.5))
          .setRestitution(Math.min(1, Math.max(0, body?.bounciness ?? 0)))
          .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max);
        if (mode === 'dynamic') desc.setMass(mass);
        entry.collider = this.rapier.createCollider(desc, rigid);
        this.dirty = true;
      } else entry.collider = null;
      rigid.setAdditionalMass(mode === 'dynamic' && !entry.collider ? mass : 0, true);
      rigid.recomputeMassPropertiesFromColliders();
      Object.assign(entry, { shapeKey: key, vertices: col.vertices, indices: col.indices, heights: col.heightfield?.heights });
    }
    if (entry.collider) {
      this.sources.set(entry.collider.handle, { kind: 'entity', entity, surface: col.surface ?? entity.get<Mesh3D>(C3D.Mesh3D)?.material?.surface ?? 'default' });
    }
    if (body && mode === 'dynamic') {
      const drag = Math.max(0, body.drag ?? 0.1);
      const angularDrag = Math.max(0, body.angularDrag ?? 0.1);
      const gravityScale = body.gravityScale ?? 1;
      const motion = [drag, angularDrag, gravityScale, body.ccd, body.lockRotation].join('|');
      if (entry.motionKey !== motion) {
        rigid.setLinearDamping(drag);
        rigid.setAngularDamping(angularDrag);
        rigid.setGravityScale(gravityScale, true);
        rigid.enableCcd(body.ccd !== false);
        rigid.lockRotations(body.lockRotation ?? true, true);
        entry.motionKey = motion;
      }
      configureBody(rigid, body);
    }
  }

  private collidesWithWorld(col: Collider3D): boolean {
    return !this.authoredGround || groupsMatch(groups(col), this.environmentGroups);
  }

  /** Where the invisible floor is: Y=0 where the scene has one, nowhere when its own ground defines where bodies stand. */
  get floorLevel(): number {
    return this.floor ? 0 : -Infinity;
  }

  groundHeight(x: number, z: number, col: Collider3D, floorY: number): number {
    return this.collidesWithWorld(col) ? sampleWorldGroundY(x, z, this.map, this.terrain, floorY) : floorY;
  }

  /** How far a teleported body and its wheels need to rise to stand on the world surface. */
  private buried(entity: Entity, matrix: Matrix4, col: Collider3D): number {
    if (!this.collidesWithWorld(col)) return 0;
    const floorY = this.floorLevel;
    const bounds = colliderBounds3D(matrix, col);
    const center = bounds.getCenter(new Vector3());
    let rise = Math.max(0, this.groundHeight(center.x, center.z, col, floorY) - bounds.min.y);
    for (const wheel of entity.get<Vehicle3D>(C3D.Vehicle3D)?.wheels ?? []) {
      const at = new Vector3().copy(wheel.connection);
      at.y -= wheel.restLength;
      at.applyMatrix4(matrix);
      rise = Math.max(rise, this.groundHeight(at.x, at.z, col, floorY) - at.y + wheel.radius);
    }
    return rise;
  }

  private removeEntry(entry: BodyEntry): void {
    if (entry.collider) this.sources.delete(entry.collider.handle);
    this.rapier.removeRigidBody(entry.rigid);
    this.entries.delete(entry.entity.id);
    this.dirty = true;
  }

  private syncJoints(entities: readonly Entity[], transforms: PhysicsTransforms3D): void {
    const seen = new Set<number>();
    for (const entity of entities) {
      const cfg = entity.get<Joint3D>(C3D.Joint3D);
      const body = this.entries.get(entity.id)?.rigid;
      if (!cfg || !body) continue;
      const targetId = typeof cfg.target === 'number' ? cfg.target : transforms.entity(cfg.target)?.id;
      const target = targetId === undefined ? undefined : this.entries.get(targetId)?.rigid;
      if (!target || target.handle === body.handle) continue;
      seen.add(entity.id);
      const key = JSON.stringify([cfg, targetId]);
      const previous = this.joints.get(entity.id);
      if (previous?.key === key && previous.joint.isValid()) continue;
      if (previous?.joint.isValid()) this.rapier.removeImpulseJoint(previous.joint, true);
      const data = jointData(cfg);
      const joint = this.rapier.createImpulseJoint(data, body, target, true);
      joint.setContactsEnabled(cfg.contacts ?? false);
      if (cfg.limits && (joint instanceof RAPIER.RevoluteImpulseJoint || joint instanceof RAPIER.PrismaticImpulseJoint)) {
        joint.setLimits(cfg.limits[0], cfg.limits[1]);
      }
      this.joints.set(entity.id, { key, joint });
    }
    for (const [id, { joint }] of this.joints) {
      if (seen.has(id)) continue;
      if (joint.isValid()) this.rapier.removeImpulseJoint(joint, true);
      this.joints.delete(id);
    }
  }

  sync(ctx: Physics3DContext, entities: readonly Entity[], forStep = false): PhysicsTransforms3D {
    this.syncEnvironment(ctx);
    const transforms = new PhysicsTransforms3D(entities);
    const seen = new Set<number>();
    for (const entity of entities) {
      if (!entity.has(C3D.Transform3D)) continue;
      const col = resolveEntityCollider3D(entity);
      if (!col) continue;
      this.syncEntry(entity, transforms.matrix(entity), col, entity.get(C3D.Body3D));
      seen.add(entity.id);
    }
    for (const entry of this.entries.values()) if (!seen.has(entry.entity.id)) this.removeEntry(entry);
    if (forStep) this.syncJoints(entities, transforms);
    this.updateQueries();
    return transforms;
  }

  private updateQueries(): void {
    if (!this.dirty) return;
    this.rapier.propagateModifiedBodyPositionsToColliders();
    this.rapier.updateSceneQueries();
    this.dirty = false;
  }

  step(ctx: Physics3DContext, entities: readonly Entity[], transforms: PhysicsTransforms3D): void {
    this.rapier.gravity = { x: 0, y: -(ctx.gravity ?? DEFAULT_GRAVITY), z: 0 };
    for (const entry of this.entries.values()) {
      const impulses = pendingImpulses.get(entry.entity);
      if (!impulses) continue;
      entry.rigid.recomputeMassPropertiesFromColliders();
      for (const impulse of impulses) {
        if (impulse.linear && impulse.point) entry.rigid.applyImpulseAtPoint(impulse.linear, impulse.point, true);
        if (impulse.torque) entry.rigid.applyTorqueImpulse(impulse.torque, true);
      }
      pendingImpulses.delete(entry.entity);
    }
    let byId: Map<number, Entity> | undefined;
    const vehicles: RAPIER.RigidBody[] = [];
    const gravityY = this.rapier.gravity.y;
    const waterVol: WaterVolume3D | undefined = ctx.water?.enabled
      ? {
          levelY: ctx.water.levelY,
          centerX: ctx.terrain?.offsetX ?? (ctx.map ? ctx.map.width / 2 : 8),
          centerZ: ctx.terrain?.offsetZ ?? (ctx.map ? ctx.map.height / 2 : 8),
          halfW: ctx.water.width / 2,
          halfD: ctx.water.depth / 2,
        }
      : undefined;
    for (const { rigid, collider, entity, mode } of this.entries.values()) {
      const vehicle = entity.get<Vehicle3D>(C3D.Vehicle3D);
      if (!vehicle || !collider || mode !== 'dynamic') continue;
      rigid.resetForces(false);
      rigid.resetTorques(false);
      vehicles.push(rigid);
      byId ??= new Map(entities.map((e) => [e.id, e]));
      simulateVehicle3D(entity, vehicle, rigid, collider, this.rapier, transforms, byId,
        (handle) => this.sources.get(handle)?.surface ?? 'default', RAPIER, TICK_DT, gravityY, waterVol);
    }
    for (const entry of this.entries.values()) {
      const start = entry.kinematicStart;
      if (!start) continue;
      const { rigid } = entry;
      const position = rigid.translation();
      const rotation = rigid.rotation();
      rigid.setTranslation(start.position, true);
      rigid.setRotation(start.rotation, true);
      rigid.setNextKinematicTranslation(position);
      rigid.setNextKinematicRotation(rotation);
      entry.kinematicStart = undefined;
    }
    this.rapier.step();
    for (const rigid of vehicles) {
      rigid.resetForces(false);
      rigid.resetTorques(false);
    }

    // Resolve every final pose before converting any dynamic child back to its parent's local space.
    const poses = new Map<number, Matrix4>();
    for (const { entity, mode, rigid } of this.entries.values()) {
      if (mode !== 'dynamic') continue;
      const scale = new Vector3().setFromMatrixScale(transforms.matrix(entity));
      const p = new Vector3().copy(rigid.translation());
      const q = new Quaternion().copy(rigid.rotation());
      poses.set(entity.id, new Matrix4().compose(p, q, scale));
    }
    const final = new PhysicsTransforms3D(entities, poses);
    for (const { entity, mode, rigid, collider } of this.entries.values()) {
      if (mode !== 'dynamic') continue;
      const body = entity.require<Body3D>(C3D.Body3D);
      const transform = entity.require<Transform3D>(C3D.Transform3D);
      const local = final.parent(transform).clone().invert().multiply(poses.get(entity.id)!);
      writeLocalPose(transform, local, body.lockRotation ?? true);
      syncIsoFrom3D(entity, rigid.translation());
      const v = rigid.linvel();
      const w = rigid.angvel();
      Object.assign(body, { vx: v.x, vy: v.y, vz: v.z, wx: w.x, wy: w.y, wz: w.z, grounded: collider ? this.grounded(collider) : false });
    }
    this.updateTriggers(ctx.events);
  }

  private grounded(col: RAPIER.Collider): boolean {
    let supported = false;
    this.rapier.contactPairsWith(col, (other) => {
      this.rapier.contactPair(col, other, (manifold, flipped) => {
        if (manifold.numSolverContacts() > 0 && manifold.normal().y * (flipped ? 1 : -1) > 0.5) supported = true;
      });
    });
    return supported;
  }

  private updateTriggers(events?: EventBus): void {
    const next = new Map<number, Set<number>>();
    for (const { entity, collider } of this.entries.values()) {
      if (!collider?.isSensor()) continue;
      const ids: number[] = [];
      this.rapier.intersectionsWithShape(collider.translation(), collider.rotation(), collider.shape, (other) => {
        const target = this.sources.get(other.handle)?.entity;
        if (target) ids.push(target.id);
        return true;
      }, undefined, collider.collisionGroups(), collider);
      if (ids.length) next.set(entity.id, new Set(ids.sort((a, b) => a - b)));
    }
    const previous = new Map(this.inside);
    this.inside.clear();
    for (const [trigger, ids] of next) this.inside.set(trigger, ids);
    for (const [trigger, ids] of next) {
      for (const entity of ids) events?.emit(previous.get(trigger)?.has(entity) ? 'trigger3d-stay' : 'trigger3d-enter', { trigger, entity });
    }
    for (const [trigger, ids] of previous) {
      for (const entity of ids) if (!next.get(trigger)?.has(entity)) events?.emit('trigger3d-exit', { trigger, entity });
    }
  }
}

function jointData(cfg: Joint3D): RAPIER.JointData {
  const a = cfg.anchor ?? zero;
  const b = cfg.targetAnchor ?? zero;
  const axis = new Vector3().copy(cfg.axis ?? { x: 1, y: 0, z: 0 });
  if (axis.lengthSq() < EPS) axis.set(1, 0, 0);
  axis.normalize();
  switch (cfg.kind) {
    case 'ball': return RAPIER.JointData.spherical(a, b);
    case 'hinge': return RAPIER.JointData.revolute(a, b, axis);
    case 'slider': return RAPIER.JointData.prismatic(a, b, axis);
    case 'rope': return RAPIER.JointData.rope(Math.max(0, cfg.length ?? 1), a, b);
    case 'spring': return RAPIER.JointData.spring(Math.max(0, cfg.length ?? 1), Math.max(0, cfg.stiffness ?? 100), Math.max(0, cfg.damping ?? 10), a, b);
    default: return RAPIER.JointData.fixed(a, unitRotation, b, unitRotation);
  }
}

function writeLocalPose(transform: Transform3D, local: Matrix4, lockRotation: boolean): void {
  const position = new Vector3();
  const rotation = new Quaternion();
  local.decompose(position, rotation, new Vector3());
  Object.assign(transform, { x: position.x, y: position.y, z: position.z });
  if (lockRotation) return;
  const euler = new Euler().setFromQuaternion(rotation);
  Object.assign(transform, { rx: euler.x * toDegrees, ry: euler.y * toDegrees, rz: euler.z * toDegrees });
}

/** Horizontal heading in radians, measured from local +Z. Unlocked bodies can pitch or roll as they turn. */
export function heading3DRadians(transform: Transform3D, body?: Body3D): number {
  const yaw = (transform.ry || 0) * Math.PI / 180;
  if (body?.lockRotation !== false) return yaw;
  const forward = new Vector3(0, 0, 1).transformDirection(localMatrix3D(transform));
  return forward.x ** 2 + forward.z ** 2 > EPS * EPS ? Math.atan2(forward.x, forward.z) : yaw;
}

const scenes = new WeakMap<World, RapierScene3D>();
const disposeOrphan = new FinalizationRegistry<RAPIER.World>((world) => world.free());
function sceneFor(world: World): RapierScene3D {
  let scene = scenes.get(world);
  if (!scene) {
    scene = new RapierScene3D();
    scenes.set(world, scene);
    disposeOrphan.register(world, scene.rapier, scene);
  }
  return scene;
}

export function disposePhysics3D(world: World): void {
  const scene = scenes.get(world);
  if (!scene) return;
  scenes.delete(world);
  disposeOrphan.unregister(scene);
  scene.rapier.free();
  if (physics3dState.world === world) physics3dState.reset();
}

export function entitiesInTrigger3D(world: World, trigger: number): number[] {
  return [...(scenes.get(world)?.inside.get(trigger) ?? [])];
}

/** Compatibility view of the last stepped world. Simulation code should use its own context. */
export class Physics3DState {
  world: World | null = null;
  map: TileMap | null = null;
  terrain: Terrain3D | null = null;

  get insideTrigger(): ReadonlyMap<number, Set<number>> {
    return (this.world && scenes.get(this.world)?.inside) || new Map();
  }

  getEntitiesInTrigger(id: number): number[] {
    return this.world ? entitiesInTrigger3D(this.world, id) : [];
  }

  reset(): void {
    this.world = this.map = this.terrain = null;
  }
}

export const physics3dState = new Physics3DState();

/** Accumulate elapsed time and advance in deterministic 60 Hz ticks. */
export function stepPhysics3D(ctx: Physics3DContext, dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  const entities = ctx.world.all();
  if (!scenes.has(ctx.world) && !entities.some((e) => e.has(C3D.Transform3D))) return;
  const scene = sceneFor(ctx.world);
  scene.elapsed += dt;
  const count = Math.floor((scene.elapsed + 1e-9) / TICK_DT);
  scene.elapsed -= count * TICK_DT;
  for (let i = 0; i < count; i++) {
    const transforms = scene.sync(ctx, entities, true);
    scene.step(ctx, entities, transforms);
  }
  physics3dState.world = ctx.world;
  physics3dState.map = scene.map;
  physics3dState.terrain = scene.terrain;
}

/** Swept, sliding character movement with optional step-up. Deltas are world-space meters. */
export function moveAndSlide3D(
  ctx: Physics3DContext,
  entity: Entity,
  dx: number,
  dy: number,
  dz: number,
  opts: { floorY?: number; stepHeight?: number; collider?: Collider3D } = {},
): MoveAndSlideResult {
  const t3 = entity.get<Transform3D>(C3D.Transform3D);
  const result: MoveAndSlideResult = { grounded: !t3, hitWall: false, hitCeiling: false, collidedEntities: [], groundY: opts.floorY ?? 0 };
  if (!t3) return result;
  const scene = sceneFor(ctx.world);
  const transforms = scene.sync(ctx, ctx.world.all());
  const floorY = opts.floorY ?? scene.floorLevel;
  result.groundY = floorY;
  const matrix = transforms.matrix(entity);
  const col = opts.collider ?? resolveEntityCollider3D(entity) ?? makeCollider3D({ shape: 'capsule', radius: 0.36, height: 1.75, offsetY: 0.875 });
  const bounds = colliderBounds3D(matrix, col);
  const at = new Vector3().setFromMatrixPosition(matrix);
  const hasPit = (x: number, z: number) => scene.authoredGround && !scene.terrain?.enabled
    && !!((scene.map?.getFlags(Math.floor(x), Math.floor(z)) ?? 0) & FLAG.PIT);
  const center = bounds.getCenter(new Vector3());
  const groundY = scene.groundHeight(center.x, center.z, col, hasPit(at.x, at.z) ? -Infinity : floorY);
  const rise = col.isTrigger ? 0 : Math.max(0, groundY - bounds.min.y);
  const start = new Matrix4().makeTranslation(0, rise, 0).multiply(matrix);
  const pose = shapePose(start, col);
  const existing = scene.entries.get(entity.id)?.collider;
  const temporary = !existing || !!opts.collider || rise > 0;
  const collider = temporary && pose.desc ? scene.rapier.createCollider(pose.desc.setTranslation(pose.position.x, pose.position.y, pose.position.z).setRotation(pose.rotation)) : existing;
  if (!collider) return result;
  const step = opts.stepHeight ?? 0.45;
  if (step > 0) scene.character.enableAutostep(step, 0.1, false);
  else scene.character.disableAutostep();
  const interactionGroups = groups(col);
  scene.character.computeColliderMovement(collider, { x: dx, y: dy, z: dz }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, (other) => {
    if (other.handle === existing?.handle || other.isSensor()) return false;
    const kind = scene.sources.get(other.handle)?.kind;
    if (kind === 'floor' && floorY !== 0) return false;
    return (!scene.authoredGround && kind !== 'entity') || groupsMatch(interactionGroups, other.collisionGroups());
  });
  const move = scene.character.computedMovement();
  const hits = new Set<number>();
  for (let i = 0; i < scene.character.numComputedCollisions(); i++) {
    const hit = scene.character.computedCollision(i);
    if (!hit) continue;
    if (Math.abs(hit.normal1.y) < 0.5) result.hitWall = true;
    if (hit.normal1.y < -0.5) result.hitCeiling = true;
    if (hit.normal1.y > 0.5) result.groundY = Math.max(result.groundY, hit.witness1.y);
    const target = hit.collider && scene.sources.get(hit.collider.handle)?.entity;
    if (target) hits.add(target.id);
  }
  result.collidedEntities = [...hits];
  const foot = bounds.min.y + rise;
  if (!hasPit(at.x + move.x, at.z + move.z) && foot + move.y <= floorY + 0.002 && dy <= 0) {
    move.y = Math.max(move.y, floorY - foot);
    result.grounded = true;
  } else result.grounded = scene.character.computedGrounded();
  if (rise > 0) result.groundY = Math.max(result.groundY, groundY);
  // in the air with no floor below: there is no ground to name, so say where the feet are
  if (!Number.isFinite(result.groundY)) result.groundY = foot + move.y;
  const updated = new Matrix4().makeTranslation(move.x, move.y, move.z).multiply(start);
  const local = transforms.parent(t3).clone().invert().multiply(updated);
  const position = new Vector3().setFromMatrixPosition(local);
  Object.assign(t3, { x: position.x, y: position.y, z: position.z });
  syncIsoFrom3D(entity, new Vector3().setFromMatrixPosition(updated));
  if (temporary && collider !== existing) scene.removeCollider(collider);
  return result;
}

function rayPoint(origin: Vec3, direction: Vec3, distance: number): Vec3 {
  return { x: origin.x + direction.x * distance, y: origin.y + direction.y * distance, z: origin.z + direction.z * distance };
}

function matchesRay(source: ContactSource, collider: RAPIER.Collider, options: Raycast3DOptions): boolean {
  if (source.kind === 'floor') return false;
  if (source.kind === 'tilemap') return !options.ignoreTileMap;
  if (source.kind === 'terrain') return !options.ignoreTerrain;
  const entity = source.entity!;
  return entity.id !== options.excludeEntityId && (!options.tag || entity.tags.has(options.tag))
    && (!collider.isSensor() || !!options.includeTriggers) && ((collider.collisionGroups() >>> 16) & (options.layerMask ?? 0xffff)) !== 0;
}

export function raycast3D(ctx: Physics3DContext, origin: Vec3, direction: Vec3, opts: Raycast3DOptions = {}): Raycast3DHit | null {
  const len = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(len) || len < EPS) return null;
  const dir = { x: direction.x / len, y: direction.y / len, z: direction.z / len };
  const maxDistance = Math.max(0.01, opts.maxDistance ?? 100);
  const scene = sceneFor(ctx.world);
  const entities = ctx.world.all();
  const transforms = scene.sync(ctx, entities);
  const ray = new RAPIER.Ray(origin, dir);
  const collision = scene.rapier.castRayAndGetNormal(ray, maxDistance, true, undefined, undefined, undefined, undefined,
    (collider) => {
      const source = scene.sources.get(collider.handle);
      return !!source && matchesRay(source, collider, opts);
    });
  let hit: Raycast3DHit | null = null;
  if (collision) {
    const source = scene.sources.get(collision.collider.handle)!;
    if (source.kind !== 'floor') hit = {
      kind: source.kind, distance: collision.toi, point: rayPoint(origin, dir, collision.toi), normal: collision.normal,
      entityId: source.entity?.id, entity: source.entity, isTrigger: collision.collider.isSensor(), surface: source.surface,
    };
  }
  if (!(opts.includeVisuals ?? !!opts.tag) || ((opts.layerMask ?? 0xffff) & 1) === 0) return hit;
  for (const entity of entities) {
    if (entity.id === opts.excludeEntityId || scene.entries.has(entity.id) || !entity.has(C3D.Transform3D)) continue;
    if (opts.tag && !entity.tags.has(opts.tag)) continue;
    const mesh = entity.get<Mesh3D>(C3D.Mesh3D);
    if (!mesh?.visible || mesh.shape === 'empty') continue;
    const { desc, position, rotation } = shapePose(transforms.matrix(entity), meshCollider(mesh));
    const result = desc?.shape.castRayAndGetNormal(ray, position, rotation, hit?.distance ?? maxDistance, true) as RAPIER.RayIntersection | null;
    if (!result || (hit && result.toi >= hit.distance)) continue;
    hit = { kind: 'entity', entityId: entity.id, entity, distance: result.toi, point: rayPoint(origin, dir, result.toi), normal: result.normal };
  }
  return hit;
}

/** Sweep a sphere from the pivot to the desired camera position. */
export function resolveSpringArm3D(
  ctx: Physics3DContext,
  pivot: Vec3,
  desiredPos: Vec3,
  opts: { radius?: number; excludeEntityId?: number } = {},
): Vec3 {
  const direction = new Vector3().copy(desiredPos).sub(pivot);
  const distance = direction.length();
  if (distance < 0.05) return { ...desiredPos };
  direction.divideScalar(distance);
  const scene = sceneFor(ctx.world);
  scene.sync(ctx, ctx.world.all());
  const radius = Math.max(0.05, opts.radius ?? 0.3);
  const hit = scene.rapier.castShape(pivot, unitRotation, direction, new RAPIER.Ball(radius), distance, false,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, scene.entries.get(opts.excludeEntityId ?? -1)?.rigid,
    (col) => !col.isSensor() && scene.sources.get(col.handle)?.kind !== 'floor');
  return hit ? rayPoint(pivot, direction, Math.min(distance, Math.max(0.05, hit.toi))) : { ...desiredPos };
}
