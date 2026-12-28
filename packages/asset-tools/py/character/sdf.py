# SPDX-License-Identifier: GPL-3.0-or-later
"""Sculpting in code: shapes described as signed distance fields, turned into meshes by surface nets.

A field is a function of (n, 3) points that is negative inside. Forms are added with a smooth union, the way clay is
blended, and carved with a smooth subtraction."""

import numpy as np


def ellipsoid(centre, radii, turn=None):
    centre, radii = np.asarray(centre, float), np.asarray(radii, float)

    def f(p):
        q = p - centre
        if turn is not None:
            q = q @ turn
        k0 = np.linalg.norm(q / radii, axis=1)
        k1 = np.linalg.norm(q / (radii * radii), axis=1)
        return k0 * (k0 - 1) / np.maximum(k1, 1e-9)

    return f


def cone(a, b, ra, rb, squash=None):
    """A capsule whose radius runs from `ra` at `a` to `rb` at `b`. `squash` = (axis, factor) flattens its section."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    ab = b - a
    length2 = float(ab @ ab) or 1e-12

    def f(p):
        q = p - a
        scale = 1.0
        if squash is not None:
            axis, factor = np.asarray(squash[0], float), squash[1]
            q = q + np.outer(q @ axis, axis) * (1 / factor - 1)
            scale = min(1.0, factor)
        t = np.clip((q @ ab) / length2, 0, 1)
        return (np.linalg.norm(q - np.outer(t, ab), axis=1) - (ra + (rb - ra) * t)) * scale

    return f


def chain(points, radii, squash=None):
    """Capsules end to end through `points`."""
    parts = [cone(points[i], points[i + 1], radii[i], radii[i + 1], squash) for i in range(len(points) - 1)]

    def f(p):
        out = parts[0](p)
        for part in parts[1:]:
            out = np.minimum(out, part(p))
        return out

    return f


def plane(point, normal):
    """Negative on the side the normal points away from."""
    point, normal = np.asarray(point, float), np.asarray(normal, float)
    normal = normal / np.linalg.norm(normal)
    return lambda p: (p - point) @ normal


def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / max(k, 1e-9)
    return np.minimum(a, b) - h * h * k * 0.25


def smax(a, b, k):
    return -smin(-a, -b, k)


class Sculpt:
    """An ordered list of add / cut steps."""

    def __init__(self):
        self.steps = []

    def add(self, field, blend):
        self.steps.append((1, field, blend))
        return self

    def cut(self, field, blend):
        self.steps.append((-1, field, blend))
        return self

    def __call__(self, p):
        out = np.full(len(p), 1e3)
        for sign, field, blend in self.steps:
            if sign > 0:
                out = smin(out, field(p), blend)
            else:
                out = smax(out, -field(p), blend)
        return out


def gradient(field, p, h=2e-4):
    out = np.empty_like(p)
    for i in range(3):
        step = np.zeros(3)
        step[i] = h
        out[:, i] = field(p + step) - field(p - step)
    length = np.linalg.norm(out, axis=1, keepdims=True)
    return out / np.maximum(length, 1e-12)


def project(field, p, rounds=4):
    """Move points onto the surface."""
    for _ in range(rounds):
        p = p - gradient(field, p) * field(p)[:, None]
    return p


def cast(field, origins, directions, reach, steps=96, refine=24):
    """The outermost surface along each ray, found by stepping in from `reach` and then bisecting."""
    n = len(origins)
    far = np.full(n, reach)
    near = np.zeros(n)
    found = np.zeros(n, dtype=bool)
    for i in range(steps):
        t = reach * (1 - (i + 1) / steps)
        inside = field(origins + directions * t) < 0
        new = inside & ~found
        near[new] = t
        far[new] = reach * (1 - i / steps)
        found |= inside
    for _ in range(refine):
        mid = (near + far) / 2
        inside = field(origins + directions * mid[:, None]) < 0
        near = np.where(inside, mid, near)
        far = np.where(inside, far, mid)
    return origins + directions * ((near + far) / 2)[:, None]


def surface_nets(field, lo, hi, voxel):
    """(vertices, quads) of the zero surface inside the box, one vertex per crossed cell."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    count = np.ceil((hi - lo) / voxel).astype(int) + 2
    axes = [lo[i] + voxel * np.arange(count[i]) for i in range(3)]
    values = np.empty(tuple(count), dtype=np.float32)
    ys, zs = np.meshgrid(axes[1], axes[2], indexing="ij")
    for i, x in enumerate(axes[0]):
        points = np.stack([np.full(ys.size, x), ys.ravel(), zs.ravel()], axis=1)
        values[i] = field(points).reshape(ys.shape)
    inside = values < 0
    cells = tuple(count - 1)
    total = np.zeros(cells + (3,))
    hits = np.zeros(cells)
    corner = [(x, y, z) for x in (0, 1) for y in (0, 1) for z in (0, 1)]

    def view(a, off):
        return a[tuple(slice(off[i], off[i] + cells[i]) for i in range(3))]

    for a in corner:
        for axis in range(3):
            if a[axis]:
                continue
            b = tuple(a[i] + (1 if i == axis else 0) for i in range(3))
            va, vb = view(values, a), view(values, b)
            cross = view(inside, a) != view(inside, b)
            t = np.where(cross, va / np.where(np.abs(va - vb) > 1e-12, va - vb, 1), 0)
            for i in range(3):
                total[..., i] += np.where(cross, a[i] + (t if i == axis else 0), 0)
            hits += cross
    active = hits > 0
    index = np.full(cells, -1, dtype=np.int64)
    index[active] = np.arange(active.sum())
    where = np.argwhere(active)
    verts = lo + voxel * (where + total[active] / hits[active][:, None])

    quads = []
    for axis in range(3):
        u, v = (axis + 1) % 3, (axis + 2) % 3
        a = [slice(None)] * 3
        b = [slice(None)] * 3
        a[axis], b[axis] = slice(0, -1), slice(1, None)
        cross = inside[tuple(a)] != inside[tuple(b)]
        edges = np.argwhere(cross)
        keep = (edges[:, u] > 0) & (edges[:, v] > 0) & (edges[:, u] < cells[u]) & (edges[:, v] < cells[v])
        edges = edges[keep]
        ring = []
        for du, dv in ((-1, -1), (0, -1), (0, 0), (-1, 0)):
            c = edges.copy()
            c[:, u] += du
            c[:, v] += dv
            ring.append(index[c[:, 0], c[:, 1], c[:, 2]])
        ring = np.stack(ring, axis=1)
        flip = ~inside[edges[:, 0], edges[:, 1], edges[:, 2]]
        ring[flip] = ring[flip][:, ::-1]
        quads.append(ring)
    return verts, np.concatenate(quads)


def neighbours(faces, count):
    """Edge pairs of a mesh, both ways, for smoothing."""
    pairs = set()
    for f in faces:
        for i in range(len(f)):
            a, b = int(f[i]), int(f[(i + 1) % len(f)])
            pairs.add((a, b))
            pairs.add((b, a))
    return np.array(sorted(pairs), dtype=np.int64)


def smooth(values, pairs, rounds=1, amount=0.5, hold=None):
    """Laplacian smoothing of any per-vertex array; `hold` marks vertices that stay."""
    values = np.asarray(values, float)
    count = np.bincount(pairs[:, 0], minlength=len(values)).astype(float)
    for _ in range(rounds):
        total = np.zeros_like(values)
        np.add.at(total, pairs[:, 0], values[pairs[:, 1]])
        mean = total / np.maximum(count, 1).reshape((-1,) + (1,) * (values.ndim - 1))
        moved = values + (mean - values) * amount
        moved[count == 0] = values[count == 0]
        if hold is not None:
            moved[hold] = values[hold]
        values = moved
    return values
