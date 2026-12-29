/**
 * What lies over what: clothes worn on top of each other and on a body, worked out once when they are put on, in the pose they were made in.
 * Plain arrays only, so that it can be tested without a screen. Metres.
 *
 * - `tuckUnder` moves whatever would stick out through the cloth over it to just under it, and leaves out the triangles nobody can see: skin
 *   and shirts deep under a jacket. What is not drawn cannot come through, however the body moves.
 */

/** How much of the under layer is kept inside an opening: a sleeve's, a collar's. */
const KEEP = 0.03;
/** How far one layer lies under the next. */
const GAP = 0.0035;
const LEAF = 6;

export interface Hit {
  distance: number;
  x: number;
  y: number;
  z: number;
  /** Which way the cloth faces there. */
  nx: number;
  ny: number;
  nz: number;
  /** How far it is from there to the nearest opening of the garment. */
  edge: number;
}

/** The outside of a garment, ready to be asked about. `edge`: for each corner, how far it is to the garment's nearest opening; below nought on the hem turned inside. */
export class ClothSurface {
  private readonly tri: Uint32Array;
  /** Six numbers a node: its box. A leaf has its triangles at `from`, `count`; a branch its second child at `from`, its first right behind it. */
  private readonly box: Float32Array;
  private readonly from: Uint32Array;
  private readonly count: Uint16Array;
  private nodes = 0;
  readonly low: [number, number, number] = [0, 0, 0];
  readonly high: [number, number, number] = [0, 0, 0];

  constructor(
    private readonly p: ArrayLike<number>,
    index: ArrayLike<number>,
    private readonly edge?: ArrayLike<number>,
  ) {
    const keep: number[] = [];
    for (let i = 0; i + 2 < index.length; i += 3) {
      const a = index[i]!, b = index[i + 1]!, c = index[i + 2]!;
      if (a === b || b === c || c === a || (edge && (edge[a]! < 0 || edge[b]! < 0 || edge[c]! < 0))) continue;
      keep.push(a, b, c);
    }
    const n = keep.length / 3;
    const mid = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) mid[t * 3 + k] = (p[keep[t * 3]! * 3 + k]! + p[keep[t * 3 + 1]! * 3 + k]! + p[keep[t * 3 + 2]! * 3 + k]!) / 3;
    const order = Uint32Array.from({ length: n }, (_, i) => i);
    this.tri = new Uint32Array(n * 3);
    const most = Math.max(1, 2 * n);
    this.box = new Float32Array(most * 6);
    this.from = new Uint32Array(most);
    this.count = new Uint16Array(most);
    if (n) this.build(order, 0, n, keep, mid);
    order.forEach((t, i) => this.tri.set([keep[t * 3]!, keep[t * 3 + 1]!, keep[t * 3 + 2]!], i * 3));
    for (let k = 0; k < 3; k++) {
      this.low[k] = n ? this.box[k]! : Infinity;
      this.high[k] = n ? this.box[k + 3]! : -Infinity;
    }
  }

  get triangles(): number {
    return this.tri.length / 3;
  }

  private build(order: Uint32Array, start: number, end: number, keep: number[], mid: Float32Array): number {
    const me = this.nodes++;
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const m = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const t = order[i]!;
      for (let k = 0; k < 3; k++) {
        for (let c = 0; c < 3; c++) {
          const v = this.p[keep[t * 3 + c]! * 3 + k]!;
          if (v < b[k]!) b[k] = v;
          if (v > b[k + 3]!) b[k + 3] = v;
        }
        const v = mid[t * 3 + k]!;
        if (v < m[k]!) m[k] = v;
        if (v > m[k + 3]!) m[k + 3] = v;
      }
    }
    this.box.set(b, me * 6);
    if (end - start <= LEAF) {
      this.from[me] = start;
      this.count[me] = end - start;
      return me;
    }
    const wide = [m[3]! - m[0]!, m[4]! - m[1]!, m[5]! - m[2]!];
    const axis = wide.indexOf(Math.max(...wide));
    order.subarray(start, end).sort((x, y) => mid[x * 3 + axis]! - mid[y * 3 + axis]!);
    const half = (start + end) >> 1;
    this.build(order, start, half, keep, mid);
    this.from[me] = this.build(order, half, end, keep, mid);
    return me;
  }

  /** The nearest place on it within `reach`. */
  nearest(x: number, y: number, z: number, reach: number): Hit | null {
    if (!this.nodes) return null;
    const { p, tri, box, from, count } = this;
    let best = reach * reach;
    let at = -1, u = 0, v = 0, w = 0;
    const stack = [0];
    while (stack.length) {
      const n = stack.pop()!;
      if (this.away(n, x, y, z) >= best) continue;
      if (!count[n]) {
        const a = n + 1, b = from[n]!;
        // the nearer one last, to be looked at first
        if (this.away(a, x, y, z) < this.away(b, x, y, z)) stack.push(b, a);
        else stack.push(a, b);
        continue;
      }
      for (let t = from[n]!; t < from[n]! + count[n]!; t++) {
        const a = tri[t * 3]! * 3, b = tri[t * 3 + 1]! * 3, c = tri[t * 3 + 2]! * 3;
        // the nearest point of a triangle (Ericson, Real-Time Collision Detection, 5.1.5)
        const ax = p[a]!, ay = p[a + 1]!, az = p[a + 2]!;
        const abx = p[b]! - ax, aby = p[b + 1]! - ay, abz = p[b + 2]! - az;
        const acx = p[c]! - ax, acy = p[c + 1]! - ay, acz = p[c + 2]! - az;
        const apx = x - ax, apy = y - ay, apz = z - az;
        const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
        let s: number, r: number;
        if (d1 <= 0 && d2 <= 0) s = r = 0;
        else {
          const aa = abx * abx + aby * aby + abz * abz, bb = acx * acx + acy * acy + acz * acz, ab = abx * acx + aby * acy + abz * acz;
          const d3 = d1 - aa, d4 = d2 - ab, d5 = d1 - ab, d6 = d2 - bb;
          const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
          if (d3 >= 0 && d4 <= d3) (s = 1), (r = 0);
          else if (vc <= 0 && d1 >= 0 && d3 <= 0) (s = d1 / (d1 - d3)), (r = 0);
          else if (d6 >= 0 && d5 <= d6) (s = 0), (r = 1);
          else if (vb <= 0 && d2 >= 0 && d6 <= 0) (s = 0), (r = d2 / (d2 - d6));
          else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) (r = (d4 - d3) / (d4 - d3 + (d5 - d6))), (s = 1 - r);
          else {
            const k = 1 / (va + vb + vc);
            (s = vb * k), (r = vc * k);
          }
        }
        const dx = apx - abx * s - acx * r, dy = apy - aby * s - acy * r, dz = apz - abz * s - acz * r;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) (best = d), (at = t), (v = s), (w = r), (u = 1 - s - r);
      }
    }
    return at < 0 ? null : this.hit(at, u, v, w, Math.sqrt(best));
  }

  /** Where a line from here (its direction one long) first comes out through the cloth, seen from the inside. */
  out(x: number, y: number, z: number, dx: number, dy: number, dz: number, reach: number): Hit | null {
    if (!this.nodes) return null;
    const { p, tri, box, from, count } = this;
    const ix = 1 / (dx || 1e-12), iy = 1 / (dy || 1e-12), iz = 1 / (dz || 1e-12);
    let best = reach;
    let at = -1, u = 0, v = 0, w = 0;
    const stack = [0];
    while (stack.length) {
      const n = stack.pop()!, o = n * 6;
      const x0 = (box[o]! - x) * ix, x1 = (box[o + 3]! - x) * ix, y0 = (box[o + 1]! - y) * iy, y1 = (box[o + 4]! - y) * iy, z0 = (box[o + 2]! - z) * iz, z1 = (box[o + 5]! - z) * iz;
      const near = Math.max(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), 0), far = Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1), best);
      if (near > far) continue;
      if (!count[n]) {
        stack.push(n + 1, from[n]!);
        continue;
      }
      for (let t = from[n]!; t < from[n]! + count[n]!; t++) {
        const a = tri[t * 3]! * 3, b = tri[t * 3 + 1]! * 3, c = tri[t * 3 + 2]! * 3;
        const ax = p[a]!, ay = p[a + 1]!, az = p[a + 2]!;
        const ex = p[b]! - ax, ey = p[b + 1]! - ay, ez = p[b + 2]! - az;
        const fx = p[c]! - ax, fy = p[c + 1]! - ay, fz = p[c + 2]! - az;
        const hx = dy * fz - dz * fy, hy = dz * fx - dx * fz, hz = dx * fy - dy * fx;
        const det = ex * hx + ey * hy + ez * hz;
        if (det > -1e-14) continue; // from outside, or along it
        const k = 1 / det, sx = x - ax, sy = y - ay, sz = z - az;
        const s = k * (sx * hx + sy * hy + sz * hz);
        if (s < -1e-5 || s > 1.00001) continue; // a line through a seam between two triangles goes through one of them
        const qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex;
        const r = k * (dx * qx + dy * qy + dz * qz);
        if (r < -1e-5 || s + r > 1.00001) continue;
        const d = k * (fx * qx + fy * qy + fz * qz);
        if (d >= 0 && d < best) (best = d), (at = t), (v = s), (w = r), (u = 1 - s - r);
      }
    }
    return at < 0 ? null : this.hit(at, u, v, w, best);
  }

  private away(n: number, x: number, y: number, z: number): number {
    const b = this.box, o = n * 6;
    const dx = Math.max(b[o]! - x, 0, x - b[o + 3]!), dy = Math.max(b[o + 1]! - y, 0, y - b[o + 4]!), dz = Math.max(b[o + 2]! - z, 0, z - b[o + 5]!);
    return dx * dx + dy * dy + dz * dz;
  }

  private hit(t: number, u: number, v: number, w: number, distance: number): Hit {
    const { p, tri, edge } = this;
    const i = tri[t * 3]!, j = tri[t * 3 + 1]!, k = tri[t * 3 + 2]!;
    const a = i * 3, b = j * 3, c = k * 3;
    const ex = p[b]! - p[a]!, ey = p[b + 1]! - p[a + 1]!, ez = p[b + 2]! - p[a + 2]!;
    const fx = p[c]! - p[a]!, fy = p[c + 1]! - p[a + 1]!, fz = p[c + 2]! - p[a + 2]!;
    const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
    const l = Math.hypot(nx, ny, nz) || 1;
    return {
      distance,
      x: p[a]! * u + p[b]! * v + p[c]! * w,
      y: p[a + 1]! * u + p[b + 1]! * v + p[c + 1]! * w,
      z: p[a + 2]! * u + p[b + 2]! * v + p[c + 2]! * w,
      nx: nx / l,
      ny: ny / l,
      nz: nz / l,
      edge: edge ? edge[i]! * u + edge[j]! * v + edge[k]! * w : 1,
    };
  }
}

export interface Layer {
  position: ArrayLike<number>;
  normal: ArrayLike<number>;
  index: ArrayLike<number>;
  /** As for ClothSurface; a body has none. */
  edge?: ArrayLike<number>;
}

export interface Tucked {
  position: Float32Array;
  index: Uint32Array;
  /** How many corners were moved, and how many triangles are left out. */
  moved: number;
  hidden: number;
}

/**
 * One layer under all the garments that lie over it. A generator, so that a game can spread the work over a few frames: every step is a few
 * hundred corners. `most`: how far through the cloth a corner may stick and still belong under it: a hand beside a pocket does not.
 */
export function* tuckUnder(layer: Layer, over: readonly ClothSurface[], most = 0.03, scale = 1): Generator<void, Tucked> {
  const n = layer.position.length / 3;
  const position = Float32Array.from(layer.position);
  const covered = new Uint8Array(n);
  let moved = 0;
  // sizes are a person's; a small creature's clothes are nearer to it
  const keep = KEEP * scale, gap = GAP * scale, reach = 0.14 * scale, deepest = most * scale;
  for (let i = 0; i < n; i++) {
    if (i % 400 === 399) yield;
    const o = i * 3;
    const inside = layer.edge && layer.edge[i]! < 0 ? -1 : 1; // a hem turned in faces the body
    const nx = layer.normal[o]! * inside, ny = layer.normal[o + 1]! * inside, nz = layer.normal[o + 2]! * inside;
    for (const cloth of over) {
      let x = position[o]!, y = position[o + 1]!, z = position[o + 2]!;
      const { low, high } = cloth;
      if (x < low[0] - deepest || y < low[1] - deepest || z < low[2] - deepest || x > high[0] + deepest || y > high[1] + deepest || z > high[2] + deepest) continue;
      const at = cloth.nearest(x, y, z, deepest + gap);
      if (at && at.nx * nx + at.ny * ny + at.nz * nz > 0.2) {
        const off = (x - at.x) * at.nx + (y - at.y) * at.ny + (z - at.z) * at.nz;
        // beyond the opening's edge it is free to be where it is; inside, it goes under gently
        const under = Math.min(1, at.edge / (0.012 * scale));
        if (under > 0 && off > -gap && off < deepest) {
          const by = (off + gap) * under;
          position[o] = x -= at.nx * by;
          position[o + 1] = y -= at.ny * by;
          position[o + 2] = z -= at.nz * by;
          moved++;
        }
      }
      const back = 0.002 * scale;
      const up = cloth.out(x - nx * back, y - ny * back, z - nz * back, nx, ny, nz, reach);
      if (up && up.edge > keep) {
        covered[i] = 1;
        break;
      }
    }
  }
  yield;
  const left: number[] = [];
  let hidden = 0;
  for (let i = 0; i + 2 < layer.index.length; i += 3) {
    const a = layer.index[i]!, b = layer.index[i + 1]!, c = layer.index[i + 2]!;
    if (covered[a] && covered[b] && covered[c]) hidden++;
    else left.push(a, b, c);
  }
  return { position, index: Uint32Array.from(left), moved, hidden };
}
