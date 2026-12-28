# SPDX-License-Identifier: GPL-3.0-or-later
"""Fewer triangles without losing the face shapes: edges are folded onto one of their own ends, so every vertex that
stays keeps its exact shape offsets, weights and texture coordinates. Edges whose ends move differently in any shape
cost more, so lids and lips keep their detail longest."""

import heapq

import numpy as np


def simplify(part, target):
    """Reduce `part` in place to about `target` triangles."""
    tris, uvs = [], []
    for f, uv in zip(part.faces, part.uvs):
        for i in range(1, len(f) - 1):
            tris.append([f[0], f[i], f[i + 1]])
            uvs.append([uv[0], uv[i], uv[i + 1]])
    if len(tris) <= target:
        return part
    verts = part.verts
    count = len(verts)
    shapes = np.stack(list(part.morphs.values()), axis=1).reshape(count, -1) if part.morphs else np.zeros((count, 1))
    around = [set() for _ in range(count)]
    for t, tri in enumerate(tris):
        for v in tri:
            around[v].add(t)
    alive = [True] * len(tris)

    def normal(a, b, c):
        ax, ay, az = verts[b] - verts[a]
        bx, by, bz = verts[c] - verts[a]
        return np.array((ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx))

    quadric = np.zeros((count, 4, 4))
    for tri in tris:
        n = normal(*tri)
        length = np.linalg.norm(n)
        if length < 1e-12:
            continue
        n /= length
        plane = np.append(n, -n @ verts[tri[0]])
        q = np.outer(plane, plane) * np.sqrt(length)
        for v in tri:
            quadric[v] += q

    def neighbours(v):
        return {u for t in around[v] for u in tris[t]} - {v}

    def border(v):
        """Neighbours joined to v by an edge with one triangle only."""
        return {u for u in neighbours(v) if len(around[v] & around[u]) == 1}

    version = [0] * count

    def cost(u, v):
        p = np.append(verts[v], 1.0)
        moved = float(((shapes[u] - shapes[v]) ** 2).sum())
        length = float(((verts[u] - verts[v]) ** 2).sum())
        return float(p @ (quadric[u] + quadric[v]) @ p) + 0.6 * moved * np.sqrt(length) + 0.02 * length**2

    queue = []

    def push(u):
        for v in neighbours(u):
            heapq.heappush(queue, (cost(u, v), u, v, version[u], version[v]))

    for u in range(count):
        push(u)
    left = len(tris)
    while queue and left > target:
        _, u, v, vu, vv = heapq.heappop(queue)
        if version[u] != vu or version[v] != vv or not around[u] or not around[v]:
            continue
        shared = around[u] & around[v]
        if not shared:
            continue
        edge = border(u)
        if edge and v not in edge:
            continue  # an open edge only shrinks along itself
        if len(neighbours(u) & neighbours(v)) != len(shared):
            continue  # would pinch the surface
        # the texture coordinate v has on each side of the fold, keyed by the one u has there
        swaps = []
        for t in shared:
            swaps.append((uvs[t][tris[t].index(u)], uvs[t][tris[t].index(v)]))
        moved, good = [], True
        for t in around[u] - shared:
            corner = tris[t].index(u)
            uv = next((b for a, b in swaps if abs(a[0] - uvs[t][corner][0]) + abs(a[1] - uvs[t][corner][1]) < 1e-5), None)
            if uv is None:
                good = False
                break
            new = list(tris[t])
            new[corner] = v
            before, after = normal(*tris[t]), normal(*new)
            size = np.linalg.norm(before) * np.linalg.norm(after)
            if size < 1e-12 or before @ after < 0.25 * size:
                good = False
                break
            moved.append((t, new, corner, uv))
        if not good:
            continue
        for t in shared:
            alive[t] = False
            left -= 1
            for w in tris[t]:
                around[w].discard(t)
        for t, new, corner, uv in moved:
            tris[t] = new
            uvs[t][corner] = uv
            around[v].add(t)
        around[u] = set()
        quadric[v] += quadric[u]
        for w in neighbours(v) | {v}:
            version[w] += 1
        for w in neighbours(v) | {v}:
            push(w)

    part.faces = [list(tris[t]) for t in range(len(tris)) if alive[t]]
    part.uvs = [np.array(uvs[t]) for t in range(len(tris)) if alive[t]]
    used = np.zeros(count, bool)
    for f in part.faces:
        used[f] = True
    index = np.cumsum(used) - 1
    part.faces = [[int(index[v]) for v in f] for f in part.faces]
    part.verts = verts[used]
    part.morphs = {k: d[used] for k, d in part.morphs.items()}
    for name in ("weights", "normals", "jaw"):
        value = getattr(part, name, None)
        if value is not None:
            setattr(part, name, value[used])
    return part
