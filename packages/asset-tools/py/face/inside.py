# SPDX-License-Identifier: GPL-3.0-or-later
"""Do the tongue, the teeth and the gums stay behind the lips? A test of the finished meshes, whatever made them: in every pose, no edge of
theirs may go through the skin or the lips, and none of theirs may stand in front of them. The tongue may leave the mouth only between the lips.

The poses are made by adding the shapes up, as a game does, so what a player can see is what is tested."""

import numpy as np

from .contract import SIDED, SINGLE
from .maths import triangles

SKIN = ("face", "skin", "muzzle", "lip", "lips", "mouth line")  # what may not be gone through, by the names in Part.what
TEETH = ("upper teeth", "lower teeth")
POKES = "the tongue or the teeth go through the lips"
SOFT = 0.35  # how much of its thickness a tongue gives way where it lies against a tooth
PRESS = 0.2  # mm more than that which still count as lying against it, out of sight behind the lips
NEVER = 0.02  # mm: a touch shorter than this is rounding


def poses():
    """{name: weights}: every shape alone, half and whole, and those that move the mouth together with an open jaw, a tongue put out, or both."""
    out = {"rest": {}}
    pairs = {n: {f"{n}Left": 1.0, f"{n}Right": 1.0} for n in SIDED if n[:5] in ("mouth", "cheek", "noseS")}
    alone = {n: {n: 1.0} for n in SINGLE if n != "mouthClose"}
    alone.update({f"{n}{s}": {f"{n}{s}": 1.0} for n in SIDED for s in ("Left", "Right")})
    mouths = {n: w for n, w in {**alone, **pairs}.items() if n[:5] in ("mouth", "cheek") or n[:3] == "jaw" and n != "jawOpen"}
    half = lambda w, by: {n: v * by for n, v in w.items()}  # noqa: E731
    for n, w in {**alone, **pairs}.items():
        for by in (0.5, 1.0):
            out[f"{n} {by:g}"] = half(w, by)
    for jaw in (0.0, 0.5, 1.0):
        for tongue in (0.0, 0.5, 1.0):
            both = {k: v for k, v in (("jawOpen", jaw), ("tongueOut", tongue)) if v}
            name = " + ".join(f"{k} {v:g}" for k, v in both.items())
            if both:
                out[name] = both
                for n, w in mouths.items():
                    for by in (0.5, 1.0):
                        out[f"{name} + {n} {by:g}"] = {**both, **half(w, by)}
            # the lips close over a jaw that is open: closing them further than it is open is not a face
            for shut in (0.5, 1.0):
                if shut <= jaw:
                    out[f"{name} + mouthClose {shut:g}"] = {**both, "mouthClose": shut}
    return out


def _near(lo, hi, lo2, hi2, cell):
    """Pairs (i, j) of boxes that touch, each once: found in the cells of a grid."""
    def key(a):
        return ((a[:, 0] + 512) << 20) + ((a[:, 1] + 512) << 10) + a[:, 2] + 512

    def cells(a, b):
        a, b = np.floor(a / cell).astype(np.int64), np.floor(b / cell).astype(np.int64)
        n = b - a + 1
        count = n.prod(1)
        who = np.repeat(np.arange(len(a)), count)
        k = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
        n, a = n[who], a[who]
        return who, key(np.stack([a[:, 0] + k % n[:, 0], a[:, 1] + k // n[:, 0] % n[:, 1], a[:, 2] + k // (n[:, 0] * n[:, 1])], 1))
    i, ki = cells(lo, hi)
    j, kj = cells(lo2, hi2)
    order = np.argsort(kj)
    j, kj = j[order], kj[order]
    a, b = np.searchsorted(kj, ki), np.searchsorted(kj, ki, "right")
    n = b - a
    left = np.repeat(i, n)
    right = j[np.repeat(a, n) + np.arange(n.sum()) - np.repeat(np.cumsum(n) - n, n)]
    low = np.maximum(lo[left], lo2[right])
    ok = (low <= np.minimum(hi[left], hi2[right])).all(1)
    # two boxes can share many cells: they count in the one where what they share begins
    ok[ok] = key(np.floor(low[ok] / cell).astype(np.int64)) == np.repeat(ki, n)[ok]
    return left[ok], right[ok]


def _edges(tris):
    return np.unique(np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1), axis=0)


def crossings(p, edges, q, tris, cell=3.0):
    """Where edges (pairs of `p`) go through triangles (of `q`): (which edge, which triangle, the point, how much of the edge is past it)."""
    none = np.zeros(0, int), np.zeros(0, int), np.zeros((0, 3)), np.zeros(0)
    if not len(edges) or not len(tris):
        return none
    a, b, t = p[edges[:, 0]], p[edges[:, 1]], q[tris]
    lo, hi, lo2, hi2 = np.minimum(a, b), np.maximum(a, b), t.min(1), t.max(1)
    keep, keep2 = ((lo <= hi2.max(0)) & (hi >= lo2.min(0))).all(1), ((lo2 <= hi.max(0)) & (hi2 >= lo.min(0))).all(1)
    if not keep.any() or not keep2.any():
        return none
    w, w2 = np.nonzero(keep)[0], np.nonzero(keep2)[0]
    i, j = _near(lo[w], hi[w], lo2[w2], hi2[w2], cell)
    i, j = w[i], w2[j]
    o, d = a[i], b[i] - a[i]
    e, f = t[j, 1] - t[j, 0], t[j, 2] - t[j, 0]
    h = np.cross(d, f)
    det = (e * h).sum(1)
    with np.errstate(divide="ignore", invalid="ignore"):
        s = o - t[j, 0]
        u = (s * h).sum(1) / det
        c = np.cross(s, e)
        v = (d * c).sum(1) / det
        k = (f * c).sum(1) / det
    long = np.linalg.norm(d, axis=1)
    hit = (np.abs(det) > 1e-12) & (u >= 0) & (v >= 0) & (u + v <= 1) & (k > 0) & (k < 1)
    past = np.minimum(k, 1 - k) * long
    hit &= past > NEVER
    return i[hit], j[hit], (o + d * k[:, None])[hit], past[hit]


def pierce(points, q, tris, axis):
    """Where the lines through points along an axis (0, 1, 2) go through triangles: (which point, how far along the axis), any number for each."""
    u, v = [i for i in (0, 1, 2) if i != axis]
    none = np.zeros(0, int), np.zeros(0)
    if not len(points) or not len(tris):
        return none
    t = q[tris]
    lo, hi = t.min(1), t.max(1)
    near = (hi[:, u] >= points[:, u].min()) & (lo[:, u] <= points[:, u].max()) & (hi[:, v] >= points[:, v].min()) & (lo[:, v] <= points[:, v].max())
    t, lo, hi = t[near], lo[near], hi[near]
    flat = np.array([i != axis for i in range(3)], float)
    i, j = _near(points * flat, points * flat, lo * flat, hi * flat, 3.0)
    p, (a, b, c) = points[i], (t[j, n] for n in range(3))
    area = lambda x, y, z: (y[:, u] - x[:, u]) * (z[:, v] - x[:, v]) - (y[:, v] - x[:, v]) * (z[:, u] - x[:, u])  # noqa: E731
    whole = area(a, b, c)
    with np.errstate(divide="ignore", invalid="ignore"):
        wa, wb = area(p, b, c) / whole, area(a, p, c) / whole
        wc = 1 - wa - wb
        ok = (np.abs(whole) > 1e-9) & (wa >= 0) & (wb >= 0) & (wc >= 0)
        return i[ok], (wa * a[:, axis] + wb * b[:, axis] + wc * c[:, axis])[ok]


def in_front(points, q, tris):
    """How far each point stands before skin that faces the viewer, with no such skin before it; 0 for those that do not. (Teeth in a wide open
    jaw have the neck behind them, and are still inside.)"""
    t = q[tris]
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    i, z = pierce(points, q, tris[n[:, 2] > 0.2 * np.linalg.norm(n, axis=1)], 2)
    out, covered = np.zeros(len(points)), np.zeros(len(points), bool)
    np.maximum.at(out, i, points[i, 2] - z)
    covered[i[z > points[i, 2] + NEVER]] = True
    return np.where((out > NEVER) & ~covered, out, 0)


class Mouth:
    """The pieces of a finished character that meet at the mouth, and where they are in any pose."""

    def __init__(self, parts, teeth=True):
        verts, tris, what, base = [], [], [], 0
        names = {n for p in parts for n in p.shapes}
        for p in parts:
            verts.append(p.verts)
            tris.append(triangles(p.faces) + base)
            what.append(p.names())
            base += len(p.verts)
        self.verts, tris, self.what = np.concatenate(verts), np.concatenate(tris), np.concatenate(what)
        kind = np.where(self.what == "tongue", 1, np.where(np.isin(self.what.astype(str), TEETH), 2, np.where(np.isin(self.what.astype(str), SKIN), 3, 0)))
        of = lambda k: tris[(kind[tris] == k).all(1)]  # noqa: E731
        self.tongue, self.teeth, skin = of(1), of(2), of(3)
        jaw = [tris[(self.what[tris] == n).all(1)] for n in ("upper teeth", "lower teeth")] if teeth else [tris[:0]] * 2
        self.upper, self.lower = jaw
        inner = np.concatenate([self.tongue, self.teeth])
        if not len(inner):
            self.skin, self.shapes = skin[:0], {}
            return
        # only the skin that anything of the mouth can come near
        mid = self.verts[inner].mean((0, 1))
        self.skin = skin[np.linalg.norm(self.verts[skin].mean(1) - mid, axis=1) < 3.0 * np.linalg.norm(self.verts[inner].reshape(-1, 3) - mid, axis=1).max()]
        self.shapes = {n: np.concatenate([p.shapes.get(n, np.zeros_like(p.verts)) for p in parts]) for n in names}
        self.used, self.now = np.arange(len(self.verts)), None
        self.keep(np.concatenate([inner, self.skin]))
        new = self.now
        self.tongue, self.teeth, self.skin, self.upper, self.lower = (new[t] for t in (self.tongue, self.teeth, self.skin, self.upper, self.lower))

        self.edges = {}
        # the front teeth: those the tongue comes between; the back ones stand beside it
        t = self.teeth
        z = self.verts[t][:, :, 2] if len(t) else np.zeros((0, 3))
        self.front = t[z.min(1) > z.max() - 0.25 * np.ptp(z)] if len(t) else t

    def keep(self, tris):
        """Go on with only the points these triangles use, so that a pose costs little. `now`: old number -> new number."""
        used = np.unique(tris)
        self.now = np.full(len(self.verts), -1)
        self.now[used] = np.arange(len(used))
        self.verts, self.what, self.used = self.verts[used], self.what[used], self.used[used]
        self.shapes = {n: d[used] for n, d in self.shapes.items()}

    def again(self, parts):
        """Read the tongueOut of the parts again after it was changed."""
        self.shapes["tongueOut"] = np.concatenate([p.shapes.get("tongueOut", np.zeros_like(p.verts)) for p in parts])[self.used]

    def at(self, weights):
        q = self.verts.copy()
        for n, w in weights.items():
            if n in self.shapes:
                q += w * self.shapes[n]
        return q

    def poking(self, weights):
        """[(what, how far in mm, where)] of all that goes through the skin or stands before it in this pose."""
        q, out = self.at(weights), []
        for name, tris in (("tongue", self.tongue), ("teeth", self.teeth)):
            if not len(tris) or name == "teeth" and weights.get("tongueOut") == 0.5:  # to teeth that is only a jaw a little further open
                continue
            far, where = 0.0, None
            for key, a, b in (((name, 0), tris, self.skin), ((name, 1), self.skin, tris)):
                if key not in self.edges:
                    self.edges[key] = _edges(a)
                edges = self.edges[key]
                _, _, at, past = crossings(q, edges, q, b)
                if len(past) and past.max() > far:
                    far, where = float(past.max()), at[past.argmax()]
            if name == "teeth" or not weights.get("tongueOut"):
                who = np.unique(tris)
                skin = self.skin[q[self.skin][:, :, 2].max(1) > q[who, 2].min()]  # what lies behind the last tooth is the neck
                deep = in_front(q[who], q, skin)
                if deep.max() > far:
                    far, where = float(deep.max()), q[who[deep.argmax()]]
            if far:
                out.append((name, far, np.round(where, 1).tolist()))
        if len(self.front) and weights.get("tongueOut") != 0.5 and len(self.tongue) and not out:  # half out, it does lie against them
            who = np.unique(self.front)
            i, y = pierce(q[who], q, self.tongue, 1)
            above, below = np.full(len(who), -np.inf), np.full(len(who), np.inf)
            np.maximum.at(above, i, y)
            np.minimum.at(below, i, y)
            who, above, below = (v[np.isfinite(above)] for v in (who, above, below))
            deep = np.minimum(above - q[who, 1], q[who, 1] - below) - SOFT * (above - below)
            if deep.max(initial=0) > PRESS:
                out.append(("tongue through the teeth", float(deep.max()), np.round(q[who[deep.argmax()]], 1).tolist()))
        return out


def check(parts, which=None):
    """What to put in a head's checks: in how many poses something pokes out, the worst of them, and the complaint under "wrong"."""
    found = pokes(parts, which)
    out = {"mouthPoses": len(which or poses()), "mouthPokes": len(found), "wrong": []}
    if found:
        pose, (what, far, where) = max(((n, max(l, key=lambda h: h[1])) for n, l in found.items()), key=lambda h: h[1][1])
        out["mouthWorst"] = f"{what}, {far:.1f} mm, at {where} in the pose {pose or 'rest'}"
        out["wrong"].append(f"{POKES} in {len(found)} of {out['mouthPoses']} poses. Worst: {out['mouthWorst']}")
    return out


def refuse(checks):
    """A face with its tongue or teeth through its lips is not a finished face: say what to change instead of making it."""
    for w in checks.get("wrong", []):
        if w.startswith(POKES):
            raise ValueError(f"{w}. Give the mouth more room (open it further, make the teeth shorter or the lips thinner), or leave the tongue out")


def pokes(parts, which=None):
    """{pose: [(what, how far in mm, where)]} for every pose in which something of the mouth is not inside it."""
    mouth, found = Mouth(parts), {}
    if len(mouth.skin):
        for name, weights in (which or poses()).items():
            hit = mouth.poking(weights)
            if hit:
                found[name] = hit
    return found
