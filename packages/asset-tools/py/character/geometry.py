# SPDX-License-Identifier: GPL-3.0-or-later
"""Mesh maths the character recipe needs: normals, subdivision, UV rasterising, noise and ambient occlusion."""

import math

import numpy as np


class Part:
    """One mesh of the character before it becomes a Blender object."""

    def __init__(self, name, verts, faces, uvs):
        self.name = name
        self.verts = np.asarray(verts, dtype=np.float64)
        self.faces = [list(f) for f in faces]
        self.uvs = [np.asarray(u, dtype=np.float64) for u in uvs]  # one (corners, 2) array per face
        self.morphs = {}  # name -> (verts, 3) offsets
        self.weights = None  # (verts, bones)
        self.material = None
        self.normals = None  # optional custom normals per vertex

    def compact(self):
        """Drop vertices no face uses."""
        used = np.zeros(len(self.verts), dtype=bool)
        for f in self.faces:
            used[f] = True
        index = np.cumsum(used) - 1
        self.faces = [[int(index[v]) for v in f] for f in self.faces]
        self.verts = self.verts[used]
        self.morphs = {k: v[used] for k, v in self.morphs.items()}
        if self.weights is not None:
            self.weights = self.weights[used]
        if self.normals is not None:
            self.normals = self.normals[used]

    def triangles(self):
        return sum(len(f) - 2 for f in self.faces)


def mesh_from_obj(name, obj, verts=None, keep=None):
    """A Part from an Obj, with only the faces `keep` accepts."""
    ids = [i for i in range(len(obj.faces)) if keep is None or keep(i)]
    part = Part(name, obj.verts if verts is None else verts, [obj.faces[i] for i in ids], [obj.uvs[obj.face_uvs[i]] for i in ids])
    return part


def vertex_normals(verts, faces):
    normals = np.zeros((len(verts), 3))
    for size in {len(f) for f in faces}:
        f = np.array([f for f in faces if len(f) == size])
        p = verts[f]
        n = np.cross(p, np.roll(p, -1, axis=1)).sum(1)
        for i in range(size):
            for axis in range(3):
                normals[:, axis] += np.bincount(f[:, i], n[:, axis], len(verts))
    return normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)


def subdivide(part):
    """One level of Catmull-Clark. Every step is a weighted sum, so shapes and bone weights go through the same operator."""
    faces, n = part.faces, len(part.verts)
    edges, edge_faces, face_edges = {}, [], []
    for fi, f in enumerate(faces):
        ids = []
        for i in range(len(f)):
            key = tuple(sorted((f[i], f[(i + 1) % len(f)])))
            e = edges.get(key)
            if e is None:
                e = edges[key] = len(edge_faces)
                edge_faces.append([])
            edge_faces[e].append(fi)
            ids.append(e)
        face_edges.append(ids)
    ends = np.array(list(edges.keys()), dtype=np.int64)
    boundary = np.array([len(ef) != 2 for ef in edge_faces])
    f_index = np.concatenate([np.full(len(f), i) for i, f in enumerate(faces)])
    f_vert = np.concatenate([np.array(f) for f in faces])
    f_count = np.bincount(f_index, minlength=len(faces)).astype(np.float64)
    pairs = [(e, fi) for e, ef in enumerate(edge_faces) if len(ef) == 2 for fi in ef]
    ef_edge = np.array([p[0] for p in pairs], dtype=np.int64)
    ef_face = np.array([p[1] for p in pairs], dtype=np.int64)

    valence_e = np.bincount(ends.ravel(), minlength=n).astype(np.float64)
    valence_f = np.bincount(f_vert, minlength=n).astype(np.float64)
    on_boundary = np.zeros(n, dtype=bool)
    on_boundary[ends[boundary].ravel()] = True

    def apply(x):
        x = np.asarray(x, dtype=np.float64)
        shape = x.shape[1:]
        x = x.reshape(n, -1)
        k = x.shape[1]
        face = np.zeros((len(faces), k))
        np.add.at(face, f_index, x[f_vert])
        face /= f_count[:, None]
        mid = (x[ends[:, 0]] + x[ends[:, 1]]) / 2
        edge = mid.copy()
        inner = ~boundary
        acc = np.zeros((len(ends), k))
        np.add.at(acc, ef_edge, face[ef_face])
        edge[inner] = (x[ends[inner, 0]] + x[ends[inner, 1]] + acc[inner]) / 4

        favg = np.zeros((n, k))
        np.add.at(favg, f_vert, face[f_index])
        favg /= np.maximum(valence_f, 1)[:, None]
        ravg = np.zeros((n, k))
        np.add.at(ravg, ends[:, 0], mid)
        np.add.at(ravg, ends[:, 1], mid)
        ravg /= np.maximum(valence_e, 1)[:, None]
        val = np.maximum(valence_e, 3)[:, None]
        vert = (favg + 2 * ravg + (val - 3) * x) / val
        # open edges keep their own curve, so holes (neck, wrists) do not shrink
        bsum, bcount = np.zeros((n, k)), np.zeros(n)
        for a, b in ((0, 1), (1, 0)):
            np.add.at(bsum, ends[boundary, a], x[ends[boundary, b]])
            np.add.at(bcount, ends[boundary, a], 1)
        two = on_boundary & (bcount == 2)
        vert[two] = 0.75 * x[two] + 0.125 * bsum[two]
        vert[on_boundary & ~two] = x[on_boundary & ~two]
        vert[valence_e == 0] = x[valence_e == 0]
        return np.concatenate([vert, edge, face]).reshape((-1,) + shape)

    new_faces, new_uvs = [], []
    for fi, f in enumerate(faces):
        uv = part.uvs[fi]
        centre = uv.mean(axis=0)
        m = len(f)
        for i in range(m):
            new_faces.append([f[i], n + face_edges[fi][i], n + len(ends) + fi, n + face_edges[fi][i - 1]])
            new_uvs.append(np.array([uv[i], (uv[i] + uv[(i + 1) % m]) / 2, centre, (uv[i] + uv[i - 1]) / 2]))
    out = Part(part.name, apply(part.verts), new_faces, new_uvs)
    out.morphs = {name: apply(d) for name, d in part.morphs.items()}
    if part.weights is not None:
        out.weights = apply(part.weights)
    out.material = part.material
    return out


def rasterise(part, attributes, size):
    """Per-vertex attributes (verts, k) drawn into texture space. Returns (size, size, k), a coverage mask and the
    size of one texel in model units. Row 0 is v = 0, as Blender stores pixels."""
    k = attributes.shape[1]
    out = np.zeros((size, size, k), dtype=np.float32)
    mask = np.zeros((size, size), dtype=bool)
    texel = np.zeros((size, size), dtype=np.float32)
    for f, uv in zip(part.faces, part.uvs):
        for i in range(1, len(f) - 1):
            ids = [f[0], f[i], f[i + 1]]
            p = uv[[0, i, i + 1]] * size - 0.5
            (x0, y0), (x1, y1), (x2, y2) = p
            det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
            if abs(det) < 1e-9:
                continue
            lo = np.maximum(np.floor(p.min(axis=0) - 0.6).astype(int), 0)
            hi = np.minimum(np.ceil(p.max(axis=0) + 0.6).astype(int), size - 1)
            if hi[0] < lo[0] or hi[1] < lo[1]:
                continue
            xs, ys = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
            a = ((y1 - y2) * (xs - x2) + (x2 - x1) * (ys - y2)) / det
            b = ((y2 - y0) * (xs - x2) + (x0 - x2) * (ys - y2)) / det
            c = 1 - a - b
            inside = (a >= -0.02) & (b >= -0.02) & (c >= -0.02)
            if not inside.any():
                continue
            xi, yi = xs[inside], ys[inside]
            bary = np.stack([a[inside], b[inside], c[inside]], axis=1)
            out[yi, xi] = bary @ attributes[ids]
            mask[yi, xi] = True
            world = part.verts[ids]
            area = np.linalg.norm(np.cross(world[1] - world[0], world[2] - world[0]))
            texel[yi, xi] = math.sqrt(area / abs(det))
    return out, mask, texel


def dilate(image, mask, steps=12):
    """Grow texture islands outwards so filtering never picks up the empty background."""
    image, mask = image.copy(), mask.copy()
    for _ in range(steps):
        total = np.zeros_like(image)
        count = np.zeros(mask.shape, dtype=np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            m = np.roll(mask, (dy, dx), (0, 1))
            shifted = np.roll(image, (dy, dx), (0, 1))
            total += shifted * (m[..., None] if image.ndim == 3 else m)
            count += m
        grow = ~mask & (count > 0)
        image[grow] = total[grow] / (count[grow][:, None] if image.ndim == 3 else count[grow])
        mask = mask | grow
    return image


def _hash(ix, iy, iz, seed):
    h = (ix * 374761393 + iy * 668265263 + iz * 1274126177 + seed * 1442695041) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1103515245) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFFFF) / float(0xFFFFFF)


def value_noise(points, seed=0):
    """Smooth 3D noise in 0..1 for an (n, 3) array."""
    cell = np.floor(points).astype(np.int64)
    f = points - cell
    f = f * f * (3 - 2 * f)
    out = np.zeros(len(points))
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                out += w * _hash(cell[:, 0] + dx, cell[:, 1] + dy, cell[:, 2] + dz, seed)
    return out


def cells(points, seed=0):
    """Worley noise: distance to the nearest random point, about 0 at a cell centre and 1 at its rim."""
    cell = np.floor(points).astype(np.int64)
    best = np.full(len(points), 9.0)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for dz in (-1, 0, 1):
                c = cell + (dx, dy, dz)
                p = c + np.stack([_hash(c[:, 0], c[:, 1], c[:, 2], seed + i) for i in (1, 2, 3)], axis=1)
                best = np.minimum(best, ((points - p) ** 2).sum(axis=1))
    return np.sqrt(best)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def occlusion(verts, faces, reach, rays=48, only=None, seed=1):
    """Ambient occlusion per vertex: the share of the hemisphere that sees nothing within `reach`."""
    from mathutils.bvhtree import BVHTree

    tree = BVHTree.FromPolygons([tuple(v) for v in verts], faces)
    normals = vertex_normals(verts, faces)
    rng = np.random.default_rng(seed)
    r1, r2 = rng.random(rays), rng.random(rays)
    radius = np.sqrt(r1)
    dirs = np.stack([radius * np.cos(2 * math.pi * r2), radius * np.sin(2 * math.pi * r2), np.sqrt(1 - r1)], axis=1)
    out = np.ones(len(verts))
    for i in range(len(verts)) if only is None else only:
        n = normals[i]
        t = np.cross(n, (0.0, 1.0, 0.0) if abs(n[1]) < 0.9 else (1.0, 0.0, 0.0))
        t /= np.linalg.norm(t) or 1
        world = dirs @ np.stack([t, np.cross(n, t), n])
        start = tuple(verts[i] + n * reach * 0.01)
        hits = 0.0
        for d in world:
            found = tree.ray_cast(start, tuple(d), reach)
            if found[0] is not None:
                hits += 1 - 0.5 * found[3] / reach
        out[i] = 1 - hits / rays
    return out
