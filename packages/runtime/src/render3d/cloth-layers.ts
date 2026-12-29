/**
 * What lies over what: clothes worn on top of each other and on a body, worked out once when they are put on, in the pose they were made in.
 * Plain arrays only, so that it can be tested without a screen. Metres.
 *
 * - Near an opening, where the lower layer shows, it is told what of the cloth it lies under, to move along with it (`Tucked.cling`).
 * - `tuckUnder` moves whatever would stick out through the cloth over it to just under it, and leaves out the triangles nobody can see: skin
 *   and shirts deep under a jacket. What is not drawn cannot come through, however the body moves.
 */

/** How much of the under layer is kept inside an opening: a sleeve's, a collar's. And as much more as the cloth stands off there, for one looks in under it. */
const KEEP = 0.04;
/** How far one layer lies under the next, at the opening of the one above. */
const GAP = 0.0035;
/** And how much more for each metre further in, where nobody sees how far: there the folds of the cloth above have room to dip. */
const DEEPER = 0.2;
/** Whatever lies this near under the cloth, or nearer, is under it, whichever way it faces: the skin of a crotch, an armpit. */
const CLOSE = 0.045;
/** An opening shows what lies this many times deeper inside it than the cloth stands off: from the side one looks far in. */
const SLANT = 4;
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
  /** The three corners round it, and how near it is to each, 1 in all. */
  corners: [number, number, number];
  shares: [number, number, number];
}

/** The outside of a garment, ready to be asked about. `edge`: for each corner, how far it is to the garment's nearest opening; below nought on the hem turned inside. */
export class ClothSurface {
  private readonly tri: Uint32Array;
  /** Which way each triangle faces. */
  private readonly face: Float32Array;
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
    this.face = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      const [a, b, c] = [this.tri[t * 3]! * 3, this.tri[t * 3 + 1]! * 3, this.tri[t * 3 + 2]! * 3];
      const ex = p[b]! - p[a]!, ey = p[b + 1]! - p[a + 1]!, ez = p[b + 2]! - p[a + 2]!;
      const fx = p[c]! - p[a]!, fy = p[c + 1]! - p[a + 1]!, fz = p[c + 2]! - p[a + 2]!;
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      const l = Math.hypot(nx, ny, nz) || 1;
      this.face.set([nx / l, ny / l, nz / l], t * 3);
    }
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

  /** The nearest place on it within `reach`. `facing`: only cloth that faces about this way, so not the sleeve beside the ribs. */
  nearest(x: number, y: number, z: number, reach: number, facing?: readonly [number, number, number]): Hit | null {
    if (!this.nodes) return null;
    const { p, tri, face, from, count } = this;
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
        if (facing && face[t * 3]! * facing[0] + face[t * 3 + 1]! * facing[1] + face[t * 3 + 2]! * facing[2] <= 0.2) continue;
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
          if (d3 >= 0 && d4 <= d3) {
            s = 1;
            r = 0;
          }
          else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
            s = d1 / (d1 - d3);
            r = 0;
          }
          else if (d6 >= 0 && d5 <= d6) {
            s = 0;
            r = 1;
          }
          else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            s = 0;
            r = d2 / (d2 - d6);
          }
          else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
            r = (d4 - d3) / (d4 - d3 + (d5 - d6));
            s = 1 - r;
          }
          else {
            const k = 1 / (va + vb + vc);
            s = vb * k;
            r = vc * k;
          }
        }
        const dx = apx - abx * s - acx * r, dy = apy - aby * s - acy * r, dz = apz - abz * s - acz * r;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) {
          best = d;
          at = t;
          v = s;
          w = r;
          u = 1 - s - r;
        }
      }
    }
    return at < 0 ? null : this.hit(at, u, v, w, Math.sqrt(best));
  }

  /** Where a line from here (its direction one long) comes out through the cloth. Null when it goes in first: then it began outside. */
  out(x: number, y: number, z: number, dx: number, dy: number, dz: number, reach: number): Hit | null {
    if (!this.nodes) return null;
    const { p, tri, box, from, count } = this;
    const ix = 1 / (dx || 1e-12), iy = 1 / (dy || 1e-12), iz = 1 / (dz || 1e-12);
    let best = reach, into = Infinity;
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
        if (Math.abs(det) < 1e-14) continue; // along it
        const k = 1 / det, sx = x - ax, sy = y - ay, sz = z - az;
        const s = k * (sx * hx + sy * hy + sz * hz);
        if (s < -1e-5 || s > 1.00001) continue; // a line through a seam between two triangles goes through one of them
        const qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex;
        const r = k * (dx * qx + dy * qy + dz * qz);
        if (r < -1e-5 || s + r > 1.00001) continue;
        const d = k * (fx * qx + fy * qy + fz * qz);
        if (d < 0) continue;
        if (det > 0) into = Math.min(into, d);
        else if (d < best) {
          best = d;
          at = t;
          v = s;
          w = r;
          u = 1 - s - r;
        }
      }
    }
    return at < 0 || into < best ? null : this.hit(at, u, v, w, best);
  }

  private away(n: number, x: number, y: number, z: number): number {
    const b = this.box, o = n * 6;
    const dx = Math.max(b[o]! - x, 0, x - b[o + 3]!), dy = Math.max(b[o + 1]! - y, 0, y - b[o + 4]!), dz = Math.max(b[o + 2]! - z, 0, z - b[o + 5]!);
    return dx * dx + dy * dy + dz * dz;
  }

  private hit(t: number, u: number, v: number, w: number, distance: number): Hit {
    const { p, tri, face, edge } = this;
    const i = tri[t * 3]!, j = tri[t * 3 + 1]!, k = tri[t * 3 + 2]!;
    const at = (c: number): number => p[i * 3 + c]! * u + p[j * 3 + c]! * v + p[k * 3 + c]! * w;
    return {
      distance,
      x: at(0),
      y: at(1),
      z: at(2),
      nx: face[t * 3]!,
      ny: face[t * 3 + 1]!,
      nz: face[t * 3 + 2]!,
      edge: edge ? edge[i]! * u + edge[j]! * v + edge[k]! * w : 1,
      corners: [i, j, k],
      shares: [u, v, w],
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
  /** What moves along with the cloth over it. */
  cling: Cling[];
}

/** A corner that goes, `much` of it (0 to 1), with a place on another layer. */
export interface Cling {
  corner: number;
  much: number;
  /** Which of the garments it was given. */
  cloth: number;
  corners: Hit['corners'];
  shares: Hit['shares'];
}

/** Where in a triangle it is looked at: its middle and all along its sides, the closer the bigger it is (`n` steps a side). */
const spots = [2, 3, 4, 5, 6, 7, 8].map((n) => {
  const out: [number, number, number][] = [[1 / 3, 1 / 3, 1 / 3]];
  for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) if (Math.max(i, j, n - i - j) < n) out.push([i / n, j / n, (n - i - j) / n]);
  return out;
});
const ease = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** The hem of a garment that hangs over another without lying under it, such as a trouser leg on a boot: its last hand's breadth goes with that one. */
export function* restOn(layer: Layer, on: readonly ClothSurface[], scale = 1): Generator<void, Cling[]> {
  const out: Cling[] = [];
  const { position: p, edge } = layer;
  const band = 0.08 * scale, reach = 0.07 * scale;
  for (let i = 0; edge && i < p.length / 3; i++) {
    if (i % 400 === 399) yield;
    if (edge[i]! >= band) continue;
    const x = p[i * 3]!, y = p[i * 3 + 1]!, z = p[i * 3 + 2]!;
    let best: Cling | undefined;
    for (const [cloth, c] of on.entries()) {
      if (x < c.low[0] - reach || y < c.low[1] - reach || z < c.low[2] - reach || x > c.high[0] + reach || y > c.high[1] + reach || z > c.high[2] + reach) continue;
      const at = c.nearest(x, y, z, reach);
      const much = at ? ease(1.3 * (1 - Math.max(edge[i]!, 0) / band)) * ease(2 * (1 - at.distance / reach)) : 0;
      if (at && much > (best?.much ?? 0.02)) best = { corner: i, much, cloth, corners: at.corners, shares: at.shares };
    }
    if (best) out.push(best);
  }
  return out;
}

/**
 * Corners that lie in one place are one: where flat faces or two pieces of a picture meet, each has its own. Moved apart, they would leave a crack.
 * `twin`: the first of each; `normal`: the same for all of them.
 */
function together(layer: Layer): { twin: Uint32Array; normal: Float32Array } {
  const n = layer.position.length / 3;
  const twin = new Uint32Array(n), normal = Float32Array.from(layer.normal), seen = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const p = layer.position, o = i * 3;
    const key = `${Math.round(p[o]! * 2e4)},${Math.round(p[o + 1]! * 2e4)},${Math.round(p[o + 2]! * 2e4)},${layer.edge && layer.edge[i]! < 0 ? 1 : 0}`;
    const first = seen.get(key) ?? i;
    if (first === i) seen.set(key, i);
    else for (let k = 0; k < 3; k++) normal[first * 3 + k]! += layer.normal[o + k]!;
    twin[i] = first;
  }
  for (let i = 0; i < n; i++) {
    const o = twin[i]! * 3;
    if (twin[i] === i) {
      const long = Math.hypot(normal[o]!, normal[o + 1]!, normal[o + 2]!) || 1;
      for (let k = 0; k < 3; k++) normal[o + k]! /= long;
    } else for (let k = 0; k < 3; k++) normal[i * 3 + k] = normal[o + k]!;
  }
  return { twin, normal };
}

/**
 * One layer under all the garments that lie over it. A generator, so that a game can spread the work over a few frames: every step is a few
 * hundred corners. `most`: how far through the cloth a corner may stick and still belong under it: a hand beside a pocket does not.
 */
export function* tuckUnder(layer: Layer, over: readonly ClothSurface[], most = 0.05, scale = 1): Generator<void, Tucked> {
  const n = layer.position.length / 3;
  const position = Float32Array.from(layer.position);
  const covered = new Uint8Array(n);
  /** Not known to be covered, but beside the middle of a garment: in a fold, where an arm meets the ribs. */
  const beside = new Uint8Array(n);
  /** There is cloth over it, or just next to it. */
  const near = new Uint8Array(n);
  const cling: Cling[] = [];
  const held: (Cling | undefined)[] = [];
  const { twin, normal } = together(layer);
  yield;
  let moved = 0;
  // sizes are a person's; a small creature's clothes are nearer to it
  const keep = KEEP * scale, gap = GAP * scale, reach = 0.14 * scale, deepest = most * scale, close = Math.max(CLOSE * scale, deepest + gap);
  const room = (edge: number): number => gap + DEEPER * Math.min(Math.max(edge, 0), keep);
  for (let i = 0; i < n; i++) {
    if (i % 400 === 399) yield;
    const o = i * 3, first = twin[i]!;
    if (first !== i) {
      for (let k = 0; k < 3; k++) position[o + k] = position[first * 3 + k]!;
      covered[i] = covered[first]!;
      beside[i] = beside[first]!;
      near[i] = near[first]!;
      if (held[first]) cling.push({ ...(held[i] = held[first]), corner: i });
      continue;
    }
    const inside = layer.edge && layer.edge[i]! < 0 ? -1 : 1; // a hem turned in faces the body
    const nx = normal[o]! * inside, ny = normal[o + 1]! * inside, nz = normal[o + 2]! * inside;
    let holds: Cling | undefined;
    for (const [which, cloth] of over.entries()) {
      let x = position[o]!, y = position[o + 1]!, z = position[o + 2]!;
      const { low, high } = cloth;
      if (x < low[0] - close || y < low[1] - close || z < low[2] - close || x > high[0] + close || y > high[1] + close || z > high[2] + close) continue;
      const at = cloth.nearest(x, y, z, close, [nx, ny, nz]);
      if (at) {
        const off = (x - at.x) * at.nx + (y - at.y) * at.ny + (z - at.z) * at.nz;
        // past the opening's edge it comes out from under it again, over a few fingers' breadth
        const under = ease(1 - Math.sqrt(Math.max(at.distance * at.distance - off * off, 0)) / (0.03 * scale));
        const lies = room(at.edge);
        near[i] = 1;
        if (under > 0 && off > -lies && off < deepest) {
          const by = (off + lies) * under;
          position[o] = x -= at.nx * by;
          position[o + 1] = y -= at.ny * by;
          position[o + 2] = z -= at.nz * by;
          moved++;
        }
        const much = off < deepest ? under * ease(1.8 * (1 - Math.abs(off) / close)) : 0;
        if (much > (holds?.much ?? 0.02)) holds = { corner: i, much, cloth: which, corners: at.corners, shares: at.shares };
      }
      const by = cloth.nearest(x, y, z, close);
      if (by && by.edge > keep + SLANT * by.distance) {
        beside[i] = 1;
        if ((x - by.x) * by.nx + (y - by.y) * by.ny + (z - by.z) * by.nz <= -0.4 * by.distance) {
          covered[i] = 1;
          break;
        }
      }
      const back = 0.002 * scale;
      const up = cloth.out(x - nx * back, y - ny * back, z - nz * back, nx, ny, nz, reach);
      if (up && up.edge > keep + SLANT * up.distance) {
        covered[i] = 1;
        break;
      }
    }
    if (holds) cling.push((held[i] = holds));
  }
  yield;
  // a few corners left over in such a fold go with those around them
  const { index } = layer;
  for (let round = 0; round < 4; round++) {
    const around = new Uint16Array(n), under = new Uint16Array(n);
    for (let i = 0; i + 2 < index.length; i += 3) {
      const sum = covered[index[i]!]! + covered[index[i + 1]!]! + covered[index[i + 2]!]!;
      for (let k = 0; k < 3; k++) {
        const v = index[i + k]!;
        around[v]! += 2;
        under[v]! += sum - covered[v]!;
      }
    }
    for (let i = 0; i < n; i++) if (beside[i] && !covered[i] && under[i]! > around[i]! * 0.6) covered[i] = 1;
  }
  yield;
  const left: number[] = [];
  let hidden = 0;
  for (let i = 0; i + 2 < index.length; i += 3) {
    const a = index[i]!, b = index[i + 1]!, c = index[i + 2]!;
    if (covered[a] && covered[b] && covered[c]) hidden++;
    else left.push(a, b, c);
  }
  yield;
  // its corners lie under the cloth; the middle of its triangles must too, where the cloth has a fold between them
  const push = new Float32Array(n * 3), much = new Float32Array(n);
  for (let round = 0; round < 3; round++) {
    let any = false;
    for (let t = 0; t < left.length; t += 3) {
      if (t % 900 === 897) yield;
      const [a, b, c] = [left[t]! * 3, left[t + 1]! * 3, left[t + 2]! * 3];
      if (!near[a / 3] || !near[b / 3] || !near[c / 3]) continue;
      const turned = layer.edge ? +(layer.edge[a / 3]! < 0) + +(layer.edge[b / 3]! < 0) + +(layer.edge[c / 3]! < 0) : 0;
      if (turned === 3) continue; // the inside of a hem
      const facing = [0, 1, 2].map((k) => (normal[a + k]! + normal[b + k]! + normal[c + k]!) / 3) as [number, number, number];
      const side = (p: number, q: number): number => Math.hypot(position[p]! - position[q]!, position[p + 1]! - position[q + 1]!, position[p + 2]! - position[q + 2]!);
      const steps = Math.min(Math.max(Math.ceil(Math.max(side(a, b), side(b, c), side(c, a)) / (0.02 * scale)), 2), 8);
      for (const [u, v, w] of spots[steps - 2]!) {
        const x = position[a]! * u + position[b]! * v + position[c]! * w, y = position[a + 1]! * u + position[b + 1]! * v + position[c + 1]! * w, z = position[a + 2]! * u + position[b + 2]! * v + position[c + 2]! * w;
        for (const cloth of over) {
          // the fold of a hem faces down, not the way the cloth over it does
          const at = cloth.nearest(x, y, z, 0.02 * scale, turned ? undefined : facing);
          if (!at) continue;
          const off = (x - at.x) * at.nx + (y - at.y) * at.ny + (z - at.z) * at.nz;
          const by = off + room(at.edge) * 0.7;
          if (by <= 0 || at.distance * at.distance - off * off > 1e-6 * scale * scale) continue; // deep enough, or past the edge
          any = true;
          for (const p of [a, b, c]) {
            const o = twin[p / 3]! * 3;
            if (by <= much[o / 3]!) continue;
            much[o / 3] = by;
            push[o] = at.nx * by;
            push[o + 1] = at.ny * by;
            push[o + 2] = at.nz * by;
          }
        }
      }
    }
    if (!any) break;
    for (let i = 0; i < n; i++) {
      const o = twin[i]!;
      if (!much[o]) continue;
      for (let k = 0; k < 3; k++) position[i * 3 + k]! -= push[o * 3 + k]!;
      moved++;
    }
    much.fill(0);
  }
  return { position, index: Uint32Array.from(left), moved, hidden, cling };
}
