import { PhysicsTransforms3D } from './collision-shapes3d';
import type { World } from '../scene/world';
import { FLAG, type TileMap } from '../tilemap/tilemap';
import {
  colliderWorldAABB,
  resolveEntityCollider3D,
  sampleWorldGroundY,
  type AABB3D,
  type Vec3,
} from './physics3d';
import { C3D, type Body3D, type Terrain3D, type Transform3D } from './types';

export interface NavMesh3DOptions {
  /** Sampling cell spacing in meters (default 1.0). */
  cellSize?: number;
  /** Agent radius used to inflate obstacle footprints (default 0.38m). */
  agentRadius?: number;
  /** Agent standing height in meters (default 1.7m). */
  agentHeight?: number;
  /** Maximum climbable step height between neighboring nav cells (default 0.75m). */
  maxStepHeight?: number;
  /** Bounds override (auto-derived from map/terrain/entities when omitted). */
  minX?: number;
  maxX?: number;
  minZ?: number;
  maxZ?: number;
}

export interface NavNode3D {
  id: number;
  gx: number;
  gz: number;
  x: number;
  y: number;
  z: number;
  walkable: boolean;
  neighbors: number[];
}

/**
 * Multi-level 3D Navigation Mesh / Graph (`NavMesh3D`):
 * - Samples walkable surfaces from TileMap (including slopes & elevated tiers), Terrain3D, AND elevated static 3D platforms/bridges!
 * - Carves out solid walls and static 3D obstacles inflated by `agentRadius`.
 * - Connects 8-way neighbors when vertical delta <= `maxStepHeight`.
 * - Runs fast 3D A* pathfinding + line-of-sight string-pulling smoothing.
 */
export class NavMesh3D {
  readonly cellSize: number;
  readonly agentRadius: number;
  readonly agentHeight: number;
  readonly maxStepHeight: number;
  readonly minX: number;
  readonly minZ: number;
  readonly cols: number;
  readonly rows: number;
  readonly nodes: NavNode3D[] = [];
  private readonly gridIndex = new Int32Array(0);
  private gridMap: Int32Array;

  constructor(
    world: World,
    map?: TileMap | null,
    terrain?: Terrain3D | null,
    opts: NavMesh3DOptions = {},
  ) {
    this.cellSize = Math.max(0.4, opts.cellSize ?? 1.0);
    this.agentRadius = Math.max(0.1, opts.agentRadius ?? 0.38);
    this.agentHeight = Math.max(0.5, opts.agentHeight ?? 1.7);
    this.maxStepHeight = Math.max(0.1, opts.maxStepHeight ?? 0.75);

    // Determine world bounds
    let minX = opts.minX ?? (map ? 0 : -16);
    let maxX = opts.maxX ?? (map ? map.width : 16);
    let minZ = opts.minZ ?? (map ? 0 : -16);
    let maxZ = opts.maxZ ?? (map ? map.height : 16);

    if (terrain?.enabled) {
      minX = Math.min(minX, terrain.offsetX - terrain.width * 0.5);
      maxX = Math.max(maxX, terrain.offsetX + terrain.width * 0.5);
      minZ = Math.min(minZ, terrain.offsetZ - terrain.depth * 0.5);
      maxZ = Math.max(maxZ, terrain.offsetZ + terrain.depth * 0.5);
    }

    this.minX = Math.floor(minX);
    this.minZ = Math.floor(minZ);
    this.cols = Math.min(160, Math.max(4, Math.ceil((maxX - this.minX) / this.cellSize)));
    this.rows = Math.min(160, Math.max(4, Math.ceil((maxZ - this.minZ) / this.cellSize)));
    this.gridMap = new Int32Array(this.cols * this.rows).fill(-1);

    // Gather static obstacle AABBs and walkable platform tops
    const obstacles: AABB3D[] = [];
    const entities = world.all();
    const poses = new PhysicsTransforms3D(entities);
    for (const e of entities) {
      const t3 = e.get<Transform3D>(C3D.Transform3D);
      if (!t3) continue;
      const body = e.get<Body3D>(C3D.Body3D);
      if (body && body.mode === 'dynamic') continue; // Don't bake moving rigidbodies into static navmesh
      const col = resolveEntityCollider3D(e);
      if (!col || col.isTrigger) continue;
      obstacles.push(colliderWorldAABB(t3, col, poses.matrix(e)));
    }

    // Build grid nodes
    for (let gz = 0; gz < this.rows; gz++) {
      for (let gx = 0; gx < this.cols; gx++) {
        const wx = this.minX + (gx + 0.5) * this.cellSize;
        const wz = this.minZ + (gz + 0.5) * this.cellSize;

        // Check TileMap hole or solid wall
        let blocked = false;
        if (map) {
          const tx = Math.floor(wx);
          const tz = Math.floor(wz);
          if (tx >= 0 && tz >= 0 && tx < map.width && tz < map.height) {
            const flags = map.getFlags(tx, tz);
            if ((flags & FLAG.BLOCK) || (flags & FLAG.PIT)) blocked = true;
          }
        }

        let wy = sampleWorldGroundY(wx, wz, map, terrain, 0);

        // Support walking on top of wide static platforms/bridges, while carving tall walls/pillars
        for (const box of obstacles) {
          const expandedMinX = box.minX - this.agentRadius;
          const expandedMaxX = box.maxX + this.agentRadius;
          const expandedMinZ = box.minZ - this.agentRadius;
          const expandedMaxZ = box.maxZ + this.agentRadius;
          if (wx >= expandedMinX && wx <= expandedMaxX && wz >= expandedMinZ && wz <= expandedMaxZ) {
            const insideFootprint = wx >= box.minX && wx <= box.maxX && wz >= box.minZ && wz <= box.maxZ;
            const heightAboveGround = box.maxY - wy;
            if (insideFootprint && heightAboveGround > 0 && heightAboveGround <= this.maxStepHeight * 1.5 && box.maxX - box.minX >= 0.8 && box.maxZ - box.minZ >= 0.8) {
              // Walkable elevated platform/bridge surface
              wy = Math.max(wy, box.maxY);
            } else if (box.minY < wy + this.agentHeight && box.maxY > wy + 0.15) {
              blocked = true;
              break;
            }
          }
        }

        const id = this.nodes.length;
        this.nodes.push({
          id,
          gx,
          gz,
          x: wx,
          y: wy,
          z: wz,
          walkable: !blocked,
          neighbors: [],
        });
        this.gridMap[gz * this.cols + gx] = id;
      }
    }

    // Link 8-way neighbors when walkable and vertical delta <= maxStepHeight
    const dirs: ReadonlyArray<[number, number]> = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [1, -1], [-1, 1], [-1, -1],
    ];
    for (const node of this.nodes) {
      if (!node.walkable) continue;
      for (const [dx, dz] of dirs) {
        const nx = node.gx + dx;
        const nz = node.gz + dz;
        if (nx < 0 || nz < 0 || nx >= this.cols || nz >= this.rows) continue;
        const nId = this.gridMap[nz * this.cols + nx]!;
        if (nId < 0) continue;
        const nb = this.nodes[nId]!;
        if (!nb.walkable) continue;
        if (Math.abs(nb.y - node.y) > this.maxStepHeight) continue;
        // Prevent cutting corners diagonally through blocked cells
        if (dx !== 0 && dz !== 0) {
          const s1 = this.gridMap[node.gz * this.cols + nx]!;
          const s2 = this.gridMap[nz * this.cols + node.gx]!;
          if (s1 < 0 || s2 < 0 || !this.nodes[s1]!.walkable || !this.nodes[s2]!.walkable) continue;
        }
        node.neighbors.push(nId);
      }
    }
  }

  /** Find nearest walkable nav node to world position. */
  findNearestNode(pos: Vec3, maxSearchRadius = 6): NavNode3D | null {
    const cgx = Math.floor((pos.x - this.minX) / this.cellSize);
    const cgz = Math.floor((pos.z - this.minZ) / this.cellSize);

    let best: NavNode3D | null = null;
    let bestD2 = Infinity;

    for (let r = 0; r <= maxSearchRadius; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (r > 0 && Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const gx = cgx + dx;
          const gz = cgz + dz;
          if (gx < 0 || gz < 0 || gx >= this.cols || gz >= this.rows) continue;
          const id = this.gridMap[gz * this.cols + gx]!;
          if (id < 0) continue;
          const n = this.nodes[id]!;
          if (!n.walkable) continue;
          const d2 = (n.x - pos.x) ** 2 + (n.y - pos.y) ** 2 + (n.z - pos.z) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = n;
          }
        }
      }
      if (best) return best;
    }
    return best;
  }

  /** Check straight-line walkability between two nodes (for path smoothing). */
  private hasLineOfSight(a: NavNode3D, b: NavNode3D): boolean {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(2, Math.ceil(dist / (this.cellSize * 0.5)));
    let prevY = a.y;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const wx = a.x + (b.x - a.x) * t;
      const wz = a.z + (b.z - a.z) * t;
      const gx = Math.floor((wx - this.minX) / this.cellSize);
      const gz = Math.floor((wz - this.minZ) / this.cellSize);
      if (gx < 0 || gz < 0 || gx >= this.cols || gz >= this.rows) return false;
      const id = this.gridMap[gz * this.cols + gx]!;
      if (id < 0) return false;
      const n = this.nodes[id]!;
      if (!n.walkable || Math.abs(n.y - prevY) > this.maxStepHeight) return false;
      prevY = n.y;
    }
    return true;
  }

  /** Run 3D A* pathfinding from `start` to `goal` and return smoothed 3D waypoints. */
  findPath(start: Vec3, goal: Vec3, smooth = true): Vec3[] {
    const startNode = this.findNearestNode(start);
    const goalNode = this.findNearestNode(goal);
    if (!startNode || !goalNode) return [];
    if (startNode.id === goalNode.id) return [{ x: goal.x, y: goalNode.y, z: goal.z }];

    const nCount = this.nodes.length;
    const gScore = new Float32Array(nCount).fill(Infinity);
    const fScore = new Float32Array(nCount).fill(Infinity);
    const cameFrom = new Int32Array(nCount).fill(-1);
    const closed = new Uint8Array(nCount);
    const inOpen = new Uint8Array(nCount);
    const open: number[] = [startNode.id];

    const h = (a: NavNode3D, b: NavNode3D): number => Math.hypot(a.x - b.x, (a.y - b.y) * 1.4, a.z - b.z);

    gScore[startNode.id] = 0;
    fScore[startNode.id] = h(startNode, goalNode);
    inOpen[startNode.id] = 1;

    while (open.length > 0) {
      // Pop lowest fScore
      let bestIdx = 0;
      let bestF = fScore[open[0]!]!;
      for (let i = 1; i < open.length; i++) {
        const f = fScore[open[i]!]!;
        if (f < bestF) {
          bestF = f;
          bestIdx = i;
        }
      }
      const curId = open[bestIdx]!;
      open[bestIdx] = open[open.length - 1]!;
      open.pop();
      inOpen[curId] = 0;

      if (curId === goalNode.id) {
        // Reconstruct node chain
        const raw: NavNode3D[] = [];
        let c = curId;
        while (c !== -1) {
          raw.push(this.nodes[c]!);
          c = cameFrom[c]!;
        }
        raw.reverse();

        if (!smooth || raw.length <= 2) {
          return raw.map((n) => ({ x: n.x, y: n.y, z: n.z }));
        }

        // String-pulling LOS smoothing
        const smoothed: NavNode3D[] = [raw[0]!];
        let anchor = 0;
        while (anchor < raw.length - 1) {
          let furthest = anchor + 1;
          for (let j = raw.length - 1; j > anchor + 1; j--) {
            if (this.hasLineOfSight(raw[anchor]!, raw[j]!)) {
              furthest = j;
              break;
            }
          }
          smoothed.push(raw[furthest]!);
          anchor = furthest;
        }
        return smoothed.map((n) => ({ x: n.x, y: n.y, z: n.z }));
      }

      closed[curId] = 1;
      const cur = this.nodes[curId]!;
      const curG = gScore[curId]!;

      for (const nbId of cur.neighbors) {
        if (closed[nbId]) continue;
        const nb = this.nodes[nbId]!;
        const tentativeG = curG + Math.hypot(nb.x - cur.x, (nb.y - cur.y) * 1.4, nb.z - cur.z);
        if (tentativeG < gScore[nbId]!) {
          cameFrom[nbId] = curId;
          gScore[nbId] = tentativeG;
          fScore[nbId] = tentativeG + h(nb, goalNode);
          if (!inOpen[nbId]) {
            open.push(nbId);
            inOpen[nbId] = 1;
          }
        }
      }
    }

    return [];
  }
}

/** Shared NavMesh3D manager cached per PlaySession / rebuildable on demand. */
export class NavMesh3DHub {
  mesh: NavMesh3D | null = null;

  build(world: World, map?: TileMap | null, terrain?: Terrain3D | null, opts?: NavMesh3DOptions): NavMesh3D {
    this.mesh = new NavMesh3D(world, map, terrain, opts);
    return this.mesh;
  }

  findPath(start: Vec3, goal: Vec3, smooth = true): Vec3[] {
    if (!this.mesh) return [];
    return this.mesh.findPath(start, goal, smooth);
  }

  clear(): void {
    this.mesh = null;
  }
}

export const nav3dHub = new NavMesh3DHub();
