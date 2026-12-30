import RAPIER from '@dimforge/rapier3d-compat';
import { Box3, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { Entity } from '../scene/world';
import { FLAG, SLOPE, type TileMap } from '../tilemap/tilemap';
import { C3D, LEVEL_HEIGHT_3D, type Collider3D, type Terrain3D, type Transform3D } from './types';

const RAD = Math.PI / 180;
const identity = new Matrix4();
const minSize = 0.001;

export function localMatrix3D(t: Transform3D): Matrix4 {
  return new Matrix4().compose(
    new Vector3(t.x, t.y, t.z),
    new Quaternion().setFromEuler(new Euler(t.rx * RAD, t.ry * RAD, t.rz * RAD)),
    new Vector3(t.sx || 1, t.sy || 1, t.sz || 1),
  );
}

/** Same scene IDs and XYZ Euler order as the rendered object hierarchy. */
export class PhysicsTransforms3D {
  private readonly sceneIds = new Map<string, Entity>();
  private readonly matrices = new Map<number, Matrix4>();
  private readonly resolving = new Set<number>();

  constructor(entities: readonly Entity[], private readonly overrides?: ReadonlyMap<number, Matrix4>) {
    for (const entity of entities) {
      const key = entity.get<{ sceneId?: string }>('meta')?.sceneId;
      if (key) this.sceneIds.set(key, entity);
    }
  }

  entity(sceneId: string): Entity | undefined {
    return this.sceneIds.get(sceneId);
  }

  parent(t: Transform3D): Matrix4 {
    const parent = t.parent && this.entity(t.parent);
    return parent ? this.matrix(parent) : identity;
  }

  matrix(entity: Entity): Matrix4 {
    const known = this.overrides?.get(entity.id) ?? this.matrices.get(entity.id);
    if (known) return known;
    const t = entity.get<Transform3D>(C3D.Transform3D);
    if (!t || this.resolving.has(entity.id)) return identity;
    this.resolving.add(entity.id);
    const matrix = new Matrix4().multiplyMatrices(this.parent(t), localMatrix3D(t));
    this.resolving.delete(entity.id);
    this.matrices.set(entity.id, matrix);
    return matrix;
  }
}

export function colliderOffset3D(col: Collider3D, scale: Vector3): Vector3 {
  return new Vector3(col.offsetX || 0, col.offsetY || 0, col.offsetZ || 0).multiply(scale);
}

/** Rapier stores Z as the row index and requires a column-major sample buffer. */
export function heightfield3D(rows: number, columns: number, heights: readonly number[], size: Vector3): RAPIER.ColliderDesc | null {
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 2 || columns < 2 || heights.length < rows * columns) return null;
  const samples = new Float32Array(rows * columns);
  for (let x = 0; x < columns; x++) {
    for (let z = 0; z < rows; z++) samples[x * rows + z] = heights[z * columns + x] ?? 0;
  }
  return RAPIER.ColliderDesc.heightfield(rows - 1, columns - 1, samples, size);
}

export function terrainCollider3D(terrain: Terrain3D): RAPIER.ColliderDesc | null {
  const side = Math.max(2, terrain.segments | 0) + 1;
  const heights = terrain.heights && terrain.heights.length >= side * side ? terrain.heights : new Array<number>(side * side).fill(0);
  return heightfield3D(side, side, heights, new Vector3(terrain.width, 1, terrain.depth))
    ?.setTranslation(terrain.offsetX, terrain.baseY, terrain.offsetZ) ?? null;
}

function cylinderPrism3D(halfHeight: number, radius: number, segments = 24): RAPIER.ColliderDesc {
  const pts = new Float32Array(segments * 6);
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const x = Math.cos(a) * radius;
    const z = Math.sin(a) * radius;
    const o = i * 6;
    pts[o] = x;
    pts[o + 1] = -halfHeight;
    pts[o + 2] = z;
    pts[o + 3] = x;
    pts[o + 4] = halfHeight;
    pts[o + 5] = z;
  }
  return RAPIER.ColliderDesc.convexHull(pts) ?? RAPIER.ColliderDesc.cylinder(halfHeight, radius);
}

export function colliderDesc3D(col: Collider3D, scale: Vector3): RAPIER.ColliderDesc | null {
  const sx = Math.abs(scale.x);
  const sy = Math.abs(scale.y);
  const sz = Math.abs(scale.z);
  const radius = col.radius || 0.45;
  switch (col.shape) {
    case 'sphere':
      return RAPIER.ColliderDesc.ball(Math.max(minSize, radius * Math.max(sx, sy, sz)));
    case 'capsule': {
      const r = Math.max(minSize, radius * Math.max(sx, sz));
      return RAPIER.ColliderDesc.capsule(Math.max(0, (col.height || 1.75) * sy / 2 - r), r);
    }
    case 'cylinder':
      // Rapier 0.12's analytical Cylinder-vs-Cuboid GJK/EPA misses contacts at near-level angles and can blast bodies
      // through thin heightfields; a 24-sided convex prism uses exact polyhedron SAT with identical height and radius.
      return cylinderPrism3D(Math.max(minSize, (col.height || 1.75) * sy / 2), Math.max(minSize, radius * Math.max(sx, sz)));
    case 'convex':
    case 'trimesh': {
      const { vertices, indices } = col;
      if (!vertices || vertices.length < 9 || vertices.length % 3 || !vertices.every(Number.isFinite)) return null;
      const points = Float32Array.from(vertices, (value, i) => value * (i % 3 === 0 ? scale.x : i % 3 === 1 ? scale.y : scale.z));
      if (col.shape === 'convex') return RAPIER.ColliderDesc.convexHull(points);
      if (!indices || !indices.length || indices.length % 3 || !indices.every((i) => Number.isInteger(i) && i >= 0 && i < points.length / 3)) return null;
      return RAPIER.ColliderDesc.trimesh(points, new Uint32Array(indices));
    }
    case 'heightfield': {
      const grid = col.heightfield;
      return grid ? heightfield3D(grid.rows, grid.columns, grid.heights, new Vector3((col.w || 1) * sx, sy, (col.d || 1) * sz)) : null;
    }
    default:
      return RAPIER.ColliderDesc.cuboid(
        Math.max(minSize, (col.w || 1) * sx / 2),
        Math.max(minSize, (col.h || 1) * sy / 2),
        Math.max(minSize, (col.d || 1) * sz / 2),
      );
  }
}

/** Conservative bounds for navigation, with collider offset and rotation. */
export function colliderBounds3D(matrix: Matrix4, col: Collider3D): Box3 {
  const scale = new Vector3();
  const rotation = new Quaternion();
  const center = new Vector3();
  matrix.decompose(center, rotation, scale);
  center.add(colliderOffset3D(col, scale).applyQuaternion(rotation));
  const desc = colliderDesc3D(col, scale);
  const shape = desc?.shape;
  const bounds = new Box3();
  if (shape instanceof RAPIER.Ball) {
    const extent = new Vector3().setScalar(shape.radius);
    return bounds.set(center.clone().sub(extent), center.clone().add(extent));
  }
  if (shape instanceof RAPIER.Capsule) {
    const extent = new Vector3(0, shape.halfHeight, 0).applyQuaternion(rotation);
    extent.set(Math.abs(extent.x) + shape.radius, Math.abs(extent.y) + shape.radius, Math.abs(extent.z) + shape.radius);
    return bounds.set(center.clone().sub(extent), center.clone().add(extent));
  }
  if (shape instanceof RAPIER.Cuboid) bounds.set(new Vector3().copy(shape.halfExtents).negate(), new Vector3().copy(shape.halfExtents));
  else if (col.shape === 'cylinder') {
    const r = Math.max(minSize, (col.radius || 0.45) * Math.max(Math.abs(scale.x), Math.abs(scale.z)));
    const hh = Math.max(minSize, (col.height || 1.75) * Math.abs(scale.y) / 2);
    bounds.set(new Vector3(-r, -hh, -r), new Vector3(r, hh, r));
  } else if (shape instanceof RAPIER.Cylinder) {
    bounds.set(new Vector3(-shape.radius, -shape.halfHeight, -shape.radius), new Vector3(shape.radius, shape.halfHeight, shape.radius));
  } else if (col.vertices?.length) {
    for (let i = 0; i < col.vertices.length; i += 3) {
      bounds.expandByPoint(new Vector3().fromArray(col.vertices, i).multiply(scale));
    }
  } else if (col.heightfield) {
    let low = 0;
    let high = 0;
    for (const h of col.heightfield.heights) {
      low = Math.min(low, h * scale.y);
      high = Math.max(high, h * scale.y);
    }
    bounds.set(new Vector3(-Math.abs(col.w * scale.x) / 2, low, -Math.abs(col.d * scale.z) / 2),
      new Vector3(Math.abs(col.w * scale.x) / 2, high, Math.abs(col.d * scale.z) / 2));
  } else bounds.set(new Vector3(), new Vector3());
  return bounds.applyMatrix4(new Matrix4().compose(center, rotation, new Vector3(1, 1, 1)));
}

/** One indexed collider for the authored tile surface and vertical height changes. */
export function tileCollider3D(map: TileMap): RAPIER.ColliderDesc | null {
  const points: number[] = [];
  const triangles: number[] = [];
  const corners = [[0, 0], [0, 1], [1, 1], [1, 0]] as const;
  const sides = [[-1, 0], [0, 1], [1, 0], [0, -1]] as const;
  const height = (x: number, z: number, u: number, v: number): number => {
    if (!map.inBounds(x, z) || (map.getFlags(x, z) & FLAG.PIT)) return -10;
    const dir = map.getSlope(x, z)?.dir;
    const rise = dir === SLOPE.N ? 1 - v : dir === SLOPE.S ? v : dir === SLOPE.W ? 1 - u : dir === SLOPE.E ? u : 0;
    return (map.getHeight(x, z) + rise) * LEVEL_HEIGHT_3D + ((map.getFlags(x, z) & FLAG.BLOCK) ? 2.5 : 0);
  };
  const quad = (a: number[], b: number[], c: number[], d: number[]): void => {
    const i = points.length / 3;
    points.push(...a, ...b, ...c, ...d);
    triangles.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  for (let z = 0; z < map.height; z++) {
    for (let x = 0; x < map.width; x++) {
      if (map.getFlags(x, z) & FLAG.PIT) continue;
      const top = corners.map(([u, v]) => [x + u, height(x, z, u, v), z + v]);
      quad(top[0]!, top[1]!, top[2]!, top[3]!);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        const [dx, dz] = sides[i]!;
        const a = top[i]!;
        const b = top[j]!;
        const lowA = Math.min(a[1]!, height(x + dx, z + dz, corners[i]![0] - dx, corners[i]![1] - dz));
        const lowB = Math.min(b[1]!, height(x + dx, z + dz, corners[j]![0] - dx, corners[j]![1] - dz));
        if (lowA < a[1]! || lowB < b[1]!) quad(b, a, [a[0]!, lowA, a[2]!], [b[0]!, lowB, b[2]!]);
      }
    }
  }
  return triangles.length ? RAPIER.ColliderDesc.trimesh(new Float32Array(points), new Uint32Array(triangles)) : null;
}
