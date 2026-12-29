"""Fewer polygons on anything that bends, by taking out whole strips of quads: the loops round eyes, lips and joints stay loops, only fewer
of them. Every corner of the result is a plain average of corners of the original, so texture places, face shapes and skin weights follow
exactly and need no guessing. (The idea is known as polychord collapse; this is our own code.)"""

import numpy as np


def _edges(faces):
    e = {}
    for fi, f in enumerate(faces):
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            e.setdefault((a, b) if a < b else (b, a), []).append(fi)
    return e


def strips(faces):
    """Edges that go together: opposite sides of a quad, on and on. {strip: [edges]} and the edge table."""
    e = _edges(faces)
    up = {k: k for k in e}

    def top(k):
        while up[k] != k:
            up[k] = up[up[k]]
            k = up[k]
        return k

    key = lambda a, b: (a, b) if a < b else (b, a)  # noqa: E731
    crossed = set()
    for f in faces:
        if len(f) == 4:
            a, b, c, d = f
            for p, q in ((key(a, b), key(c, d)), (key(b, c), key(d, a))):
                up[top(p)] = top(q)
    for f in faces:
        if len(f) == 4 and top(key(f[0], f[1])) == top(key(f[1], f[2])):
            crossed.add(top(key(f[0], f[1])))
    out = {}
    for k in e:
        out.setdefault(top(k), []).append(k)
    return {k: v for k, v in out.items() if k not in crossed}, e


def _planes(verts, faces):
    """Each corner's planes as a quadric, weighted by area."""
    Q = np.zeros((len(verts), 4, 4))
    tri = np.array([(f[0], f[i], f[i + 1]) for f in faces for i in range(1, len(f) - 1)])
    n = np.cross(verts[tri[:, 1]] - verts[tri[:, 0]], verts[tri[:, 2]] - verts[tri[:, 0]])
    area = np.linalg.norm(n, axis=1)
    n = n / np.maximum(area, 1e-12)[:, None]
    p = np.concatenate([n, -(n * verts[tri[:, 0]]).sum(1, keepdims=True)], 1)
    q = p[:, :, None] * p[:, None, :] * (area / 2)[:, None, None]
    for k in range(3):
        np.add.at(Q, tri[:, k], q)
    return Q


def reduce(verts, faces, tex, extra, care, target, limit=None, poses=(), say=print):
    """Take strips out until `target` triangles are left, or the next one would move the surface by more than `limit`.
    `extra`: arrays with a row a vertex (shapes, weights) that are averaged alike. `care`: how much each vertex matters (1 = plain skin).
    `poses`: offsets of poses that must stay true too. Returns (verts, faces, tex, extra, came_from, worst error)."""
    v, faces, tex = np.asarray(verts, float).copy(), [tuple(f) for f in faces], [np.asarray(t, float).copy() for t in tex]
    extra, care = {k: np.asarray(x, float).copy() for k, x in extra.items()}, np.asarray(care, float).copy()
    poses = [np.asarray(p, float).copy() for p in poses]
    own = np.arange(len(v))
    count = lambda: sum(len(f) - 2 for f in faces)  # noqa: E731
    Qs = [_planes(v, faces)] + [_planes(v + p, faces) for p in poses]
    mass = np.maximum(np.einsum("nii->n", Qs[0][:, :3, :3]), 1e-9)
    worst, start = 0.0, count()
    while count() > target:
        table, e = strips(faces)
        rim = {a for k, fs in e.items() if len(fs) == 1 for a in k}
        tries = []
        for name, group in table.items():
            g = np.array(group)
            if len(np.unique(g)) != 2 * len(g):  # a corner in two of its edges: the strip lies against itself
                continue
            if any((a in rim and b in rim and len(e[(a, b)]) == 2) for a, b in group):  # would pinch two rims together
                continue
            a, b = g.T
            err = np.zeros(len(g))
            best = None
            # an open edge (a neck, a sleeve's end) stays where it is, or what it goes into would show beside it
            one, other = np.array([k in rim for k in a]), np.array([k in rim for k in b])
            one, other = (one & ~other).any(), (other & ~one).any()
            if one and other:
                continue
            for t in (0.0,) if one else (1.0,) if other else (0.5, 0.0, 1.0):
                cost = np.zeros(len(g))
                for Q, off in zip(Qs, [0] + poses):
                    p = v + off
                    m = np.column_stack([p[a] * (1 - t) + p[b] * t, np.ones(len(g))])
                    cost = np.maximum(cost, np.sqrt(np.maximum(np.einsum("ni,nij,nj->n", m, Q[a] + Q[b], m), 0) / (mass[a] + mass[b])))
                cost = cost * np.maximum(care[a], care[b])
                if best is None or cost.max() < best[1].max():
                    best = (t, cost)
            err = best[1]
            length = np.linalg.norm(v[a] - v[b], axis=1) * np.maximum(care[a], care[b])
            # the surface error rules; the edge's length keeps corners even where it is flat
            tries.append(((err.max() * 0.6 + np.sqrt((err**2).mean()) * 0.4 + 0.02 * np.sqrt((length**2).mean())), float(err.max()), best[0], group))
        tries.sort(key=lambda x: x[0])
        done = False
        most, spare = max(1, len(tries) // 12), count() - target
        batch, busy, removed = [], set(), 0
        for score, bad, t, group in tries:
            if limit and bad > limit:
                continue
            corners = {c for k in group for c in k}
            size = 2 * sum(len(e[k]) for k in group) // 2
            if batch and (corners & busy or removed + size > spare * 1.1 or len(batch) >= most or score > 2 * batch[0][0] + 1e-6):
                continue
            if _collapse(faces, tex, e, group, t) is None:
                continue
            batch.append((score, bad, t, group))
            busy |= corners
            removed += size
            if len(batch) >= most:
                break
        while batch:
            made = _collapse(faces, tex, e, [k for b in batch for k in b[3]], {k[0]: b[2] for b in batch for k in b[3]})
            if made is not None:
                break
            batch = batch[: len(batch) // 2]
        if batch:
            faces, tex, _ = made
            for _, bad, t, group in batch:
                a, b = np.array(group).T
                for x in [v, *poses, *extra.values()]:
                    x[a] = x[a] * (1 - t) + x[b] * t
                care[a] = np.maximum(care[a], care[b])
                for Q in Qs:
                    Q[a] += Q[b]
                mass[a] += mass[b]
                if t > 0.5:
                    own[a] = own[b]
                worst = max(worst, bad)
            done = True
        if not done:
            break
    used = np.unique(np.concatenate([np.array(f) for f in faces]))
    new = np.full(len(v), -1)
    new[used] = np.arange(len(used))
    say(f"strips: {start} -> {count()} triangles, the surface moved by {worst:.2f} at most")
    return v[used], [[int(new[i]) for i in f] for f in faces], tex, {k: x[used] for k, x in extra.items()}, own[used], worst


def _collapse(faces, tex, e, group, t):
    """The mesh with every edge of the strip drawn together, or None if that would fold or join what must stay apart."""
    at = t if isinstance(t, dict) else {a: t for a, _ in group}
    into = {b: a for a, b in group}
    if len(into) != len(group) or into.keys() & at.keys():
        return None
    pair = {a: b for a, b in group}
    strip = {fi for k in group for fi in e[k]}
    # texture places: how far each corner's place moves, told by the faces of the strip on its own side of any cut
    shift = {}
    for fi in strip:
        f, u = faces[fi], tex[fi]
        for i in range(len(f)):
            j = (i + 1) % len(f)
            for p, q, up, uq in ((f[i], f[j], u[i], u[j]), (f[j], f[i], u[j], u[i])):
                if pair.get(p) == q:  # p is the corner that stays
                    shift[(p, round(up[0], 5), round(up[1], 5))] = (uq - up) * at[p]
                elif into.get(p) == q:
                    shift[(p, round(up[0], 5), round(up[1], 5))] = (uq - up) * (1 - at[q])
    out, out_tex, seen = [], [], set()
    for fi, (f, u) in enumerate(zip(faces, tex)):
        if not any(i in into or i in pair for i in f):
            out.append(f), out_tex.append(u)
            continue
        g = [into.get(i, i) for i in f]
        w = u + np.array([shift.get((i, round(p[0], 5), round(p[1], 5)), (0.0, 0.0)) for i, p in zip(f, u)])
        keep = [i for i in range(len(g)) if g[i] != g[i - 1]]
        h = tuple(g[i] for i in keep)
        if len(set(h)) != len(h):
            return None
        if len(h) < 3:
            if fi not in strip:
                return None
            continue
        if fi not in strip and len(h) != len(f):
            return None
        s = frozenset(h)
        if s in seen:
            return None
        seen.add(s)
        out.append(h), out_tex.append(w[keep])
    # no edge may end up with more than two faces, nor with two faces going the same way
    count = {}
    for f in out:
        for i in range(len(f)):
            k = (f[i], f[(i + 1) % len(f)])
            if k in count:
                return None
            count[k] = 1
    return out, out_tex, None


def part(p, target, care=None, limit=None, poses=("jawOpen", "eyeBlinkLeft", "eyeBlinkRight", "mouthSmileLeft", "mouthPucker"), say=print):
    """A face.contract.Part with fewer triangles: shapes, weights and names all follow. Returns (the part, which old vertex each new one is)."""
    import copy

    extra = {("s", k): d for k, d in p.shapes.items()}
    extra.update({("w", k): np.asarray(w)[:, None] for k, w in p.weights.items()})
    v, f, t, x, own, _ = reduce(p.verts, p.faces, p.tex, extra, np.ones(len(p.verts)) if care is None else care, target, limit, [p.shapes[n] for n in poses if n in p.shapes], say)
    q = copy.copy(p)
    q.verts, q.faces, q.tex = v, f, t
    q.shapes = {k[1]: d for k, d in x.items() if k[0] == "s"}
    q.weights = {k[1]: d[:, 0] for k, d in x.items() if k[0] == "w"}
    q.what = None if p.what is None else np.asarray(p.what, dtype=object)[own]
    return q, own
