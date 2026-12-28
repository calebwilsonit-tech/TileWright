# SPDX-License-Identifier: GPL-3.0-or-later
"""Small numeric helpers: splines, falloffs, noise and mesh sums. NumPy only, so they also run outside Blender."""

import numpy as np


def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def bell(d, width):
    return np.exp(-((np.asarray(d, float) / width) ** 2))


class Cubic:
    """A C2 cubic through `values` (n, ...) at `knots`. `loop` closes it: the last knot is the first again."""

    def __init__(self, knots, values, loop=False):
        self.t, self.v = np.asarray(knots, float), np.asarray(values, float)
        n = len(self.t)
        h = np.diff(self.t)
        flat = self.v.reshape(n, -1)
        slope = np.diff(flat, axis=0) / h[:, None]
        a, b = np.zeros((n, n)), np.zeros((n, flat.shape[1]))
        for i in range(1, n - 1):
            a[i, i - 1], a[i, i], a[i, i + 1] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]
            b[i] = 6 * (slope[i] - slope[i - 1])
        if loop:
            a[0, 0], a[0, 1], a[0, n - 2] = 2 * (h[-1] + h[0]), h[0], h[-1]
            b[0] = 6 * (slope[0] - slope[-1])
            a[-1, 0], a[-1, -1] = 1, -1
        else:
            a[0, 0] = a[-1, -1] = 1
        self.m = np.linalg.solve(a, b).reshape(self.v.shape)

    def __call__(self, x):
        x = np.asarray(x, float)
        i = np.clip(np.searchsorted(self.t, x, side="right") - 1, 0, len(self.t) - 2)
        h = self.t[i + 1] - self.t[i]
        a, b = (self.t[i + 1] - x) / h, (x - self.t[i]) / h
        shape = x.shape + (1,) * (self.v.ndim - 1)
        a, b, h = a.reshape(shape), b.reshape(shape), h.reshape(shape)
        return a * self.v[i] + b * self.v[i + 1] + ((a**3 - a) * self.m[i] + (b**3 - b) * self.m[i + 1]) * h * h / 6


def chord(points, power=0.5):
    """Knots for a curve through `points` (centripetal by default, which does not overshoot)."""
    step = np.linalg.norm(np.diff(np.asarray(points, float), axis=0), axis=1) ** power
    return np.concatenate([[0], np.cumsum(np.maximum(step, 1e-6))])


def curve(points, count=64, loop=False):
    """`count` even steps along a smooth curve through a few points."""
    points = np.asarray(points, float)
    if loop:
        points = np.vstack([points, points[:1]])
    fine = Cubic(chord(points), points, loop)(np.linspace(0, chord(points)[-1], count * 8))
    length = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(fine, axis=0), axis=1))])
    want = np.linspace(0, length[-1], count + 1)[:-1] if loop else np.linspace(0, length[-1], count)
    return np.stack([np.interp(want, length, fine[:, k]) for k in range(points.shape[1])], axis=1)


def to_polyline(p, line):
    """(distance, position 0..1 along the line) of each point from a polyline."""
    line = np.asarray(line, float)
    a, ab = line[:-1], np.diff(line, axis=0)
    size = np.maximum((ab**2).sum(1), 1e-12)
    out, at = np.empty(len(p)), np.empty(len(p))
    for k in range(0, len(p), 4096):
        q = p[k : k + 4096, None, :] - a[None]
        t = np.clip((q * ab[None]).sum(2) / size, 0, 1)
        d = np.linalg.norm(q - ab[None] * t[..., None], axis=2)
        i = d.argmin(1)
        row = np.arange(len(i))
        out[k : k + 4096] = d[row, i]
        at[k : k + 4096] = (i + t[row, i]) / len(ab)
    return out, at


def vertex_normals(verts, tris):
    n = np.cross(verts[tris[:, 1]] - verts[tris[:, 0]], verts[tris[:, 2]] - verts[tris[:, 0]])
    out = np.zeros_like(verts)
    for k in range(3):
        np.add.at(out, tris[:, k], n)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


def triangles(faces):
    return np.array([[f[0], f[i], f[i + 1]] for f in faces for i in range(1, len(f) - 1)], dtype=np.int64)


def edges(faces):
    pairs = set()
    for f in faces:
        for i in range(len(f)):
            a, b = int(f[i]), int(f[(i + 1) % len(f)])
            pairs.add((a, b))
            pairs.add((b, a))
    return np.array(sorted(pairs), dtype=np.int64)


def relax(values, pairs, rounds, amount=0.5, free=None):
    """Move every free vertex towards the middle of its neighbours. `free` is 0..1 per vertex."""
    values = np.asarray(values, float).copy()
    flat = values.reshape(len(values), -1)
    count = np.bincount(pairs[:, 0], minlength=len(values)).astype(float)
    free = np.ones(len(values)) if free is None else np.asarray(free, float)
    for _ in range(rounds):
        total = np.zeros_like(flat)
        for k in range(flat.shape[1]):
            total[:, k] = np.bincount(pairs[:, 0], weights=flat[pairs[:, 1], k], minlength=len(values))
        flat += (total / np.maximum(count, 1)[:, None] - flat) * (amount * free * (count > 0))[:, None]
    return flat.reshape(values.shape)


# --- noise: hashed lattices, so the same seed always gives the same face ----------------------------------------------


def _hash(ix, iy, iz, seed):
    h = (ix * 374761393 + iy * 668265263 + iz * 1274126177 + seed * 1442695041) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1103515245) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFFFF) / float(0xFFFFFF)


def noise(points, seed=0):
    """Smooth 3D noise in -1..1."""
    cell = np.floor(points).astype(np.int64)
    f = points - cell
    f = f * f * f * (f * (f * 6 - 15) + 10)
    out = np.zeros(len(points))
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                out += w * _hash(cell[:, 0] + dx, cell[:, 1] + dy, cell[:, 2] + dz, seed)
    return out * 2 - 1


def fbm(points, seed=0, octaves=4, gain=0.5):
    total, size, amount = np.zeros(len(points)), 0.0, 1.0
    for k in range(octaves):
        total += amount * noise(points * 2.03**k + 17.3 * k, seed + k)
        size += amount
        amount *= gain
    return total / size


def cells(points, seed=0):
    """Distances to the nearest and the second nearest of a jittered lattice of points."""
    cell = np.floor(points).astype(np.int64)
    first, second = np.full(len(points), 9.0), np.full(len(points), 9.0)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for dz in (-1, 0, 1):
                c = cell + (dx, dy, dz)
                p = c + np.stack([_hash(c[:, 0], c[:, 1], c[:, 2], seed + i) for i in (1, 2, 3)], axis=1)
                d = ((points - p) ** 2).sum(axis=1)
                second = np.where(d < first, first, np.minimum(second, d))
                first = np.minimum(first, d)
    return np.sqrt(first), np.sqrt(second)
