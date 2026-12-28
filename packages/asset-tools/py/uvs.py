"""Inside Blender: no two places of a surface may share a spot of its picture. Blender's projection keeps a sleeve and the chest behind it in
one piece when they join at the armpit, folded over each other; here such pieces are cut where they fold."""

import heapq

import numpy as np


def unfold(me, size=2048):
    """Pieces of the active layout that lie over themselves are cut apart. Pack the pieces again afterwards. Returns how many cuts it took."""
    layer = me.uv_layers.active.uv
    uv = np.empty(len(me.loops) * 2, np.float32)
    layer.foreach_get("vector", uv)
    uv = uv.reshape(-1, 2).astype(float)
    corner = np.empty(len(me.loops), int)
    me.loops.foreach_get("vertex_index", corner)
    start = np.empty(len(me.polygons), int)
    me.polygons.foreach_get("loop_start", start)
    count = np.empty(len(me.polygons), int)
    me.polygons.foreach_get("loop_total", count)
    mid = np.empty(len(me.polygons) * 3, np.float32)
    me.polygons.foreach_get("center", mid)
    mid = mid.reshape(-1, 3)
    n = len(count)
    # neighbours: faces that share an edge both in space and in the layout
    first = {}
    near = [[] for _ in range(n)]
    key = np.round(uv * 1e5).astype(int)
    for f in range(n):
        ids = np.arange(start[f], start[f] + count[f])
        for a, b in zip(ids, np.roll(ids, -1)):
            p, q = (corner[a], *key[a]), (corner[b], *key[b])
            k = (p, q) if p < q else (q, p)
            for o in first.setdefault(k, []):
                near[f].append(o)
                near[o].append(f)
            first[k].append(f)
    # the dots each face covers
    dots = []
    lo = uv.min(0)
    scale = size / max((uv.max(0) - lo).max(), 1e-9)
    at = (uv - lo) * scale
    for f in range(n):
        p = at[start[f] : start[f] + count[f]]
        a, b = np.floor(p.min(0)).astype(int), np.ceil(p.max(0)).astype(int)
        x, y = np.meshgrid(np.arange(a[0], b[0] + 1), np.arange(a[1], b[1] + 1))
        g = np.stack([x.ravel() + 0.5, y.ravel() + 0.5], 1)
        hit = np.zeros(len(g), bool)
        for j in range(1, len(p) - 1):
            t = p[[0, j, j + 1]]
            s = [(t[(k + 1) % 3][0] - t[k][0]) * (g[:, 1] - t[k][1]) - (t[(k + 1) % 3][1] - t[k][1]) * (g[:, 0] - t[k][0]) for k in range(3)]
            hit |= (np.min(s, 0) > 0) | (np.max(s, 0) < 0)
        dots.append((g[hit, 1].astype(int) * (size + 2) + g[hit, 0].astype(int)))
    area = np.array([len(d) for d in dots])
    group = np.full(n, -1)
    owner = np.full((size + 2) ** 2, -1)
    owner_piece = np.full((size + 2) ** 2, -1)
    made = 0
    for seed in np.argsort(-area):
        if group[seed] >= 0:
            continue
        queue = [(0.0, int(seed))]
        while queue:
            far, f = heapq.heappop(queue)
            if group[f] >= 0:
                continue
            d = dots[f]
            if len(d) and (owner_piece[d] == made).sum() > max(1, 0.04 * len(d)):
                continue  # something of this piece lies here already
            group[f] = made
            owner_piece[d] = made
            for o in near[f]:
                if group[o] < 0:
                    heapq.heappush(queue, (far + float(np.linalg.norm(mid[f] - mid[o])), o))
        made += 1
    del owner
    # pieces that were one are moved apart, so that the packing sees them as two
    wide = 1.5 * size / scale
    loops = np.repeat(group, count)
    side = int(np.ceil(np.sqrt(made)))
    order = np.concatenate([np.arange(s, s + c) for s, c in zip(start, count)])
    shift = np.zeros_like(uv)
    shift[order, 0], shift[order, 1] = (loops % side) * wide, (loops // side) * wide
    layer.foreach_set("vector", (uv + shift).astype(np.float32).ravel())
    me.update()
    return made


def overlap(uv, faces, size=2048):
    """How much of the used picture is used twice, 0..1. `uv`: one row per corner of `faces` (triangles)."""
    seen = np.zeros((size + 2, size + 2), int)
    for t in (uv * size).reshape(-1, 3, 2):
        a, b = np.maximum(np.floor(t.min(0)).astype(int), 0), np.minimum(np.ceil(t.max(0)).astype(int), size)
        x, y = np.meshgrid(np.arange(a[0], b[0] + 1), np.arange(a[1], b[1] + 1))
        s = [(t[(k + 1) % 3][0] - t[k][0]) * (y + 0.5 - t[k][1]) - (t[(k + 1) % 3][1] - t[k][1]) * (x + 0.5 - t[k][0]) for k in range(3)]
        seen[a[1] : b[1] + 1, a[0] : b[0] + 1] += (np.min(s, 0) > 0) | (np.max(s, 0) < 0)
    return float((seen > 1).sum() / max((seen > 0).sum(), 1))
