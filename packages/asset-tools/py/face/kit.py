# SPDX-License-Identifier: GPL-3.0-or-later
"""Tools for building a head in a style of its own. All of them give the same mesh layout however the face is posed, which is what lets the
face shapes be worked out from the pose alone. See docs/face-styles.md."""

import math

import numpy as np

from .contract import Part
from .maths import Cubic, chord, curve, edges, relax, smoothstep


def rgb(hex_):
    """Linear colour from "#rrggbb"."""
    c = np.array([int(hex_.lstrip("#")[i : i + 2], 16) / 255 for i in (0, 2, 4)])
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def mix(a, b, t):
    return np.asarray(a, float) * (1 - t) + np.asarray(b, float) * t


# --- surfaces ----------------------------------------------------------------------------------------------------------


class Form:
    """A closed form from level slices, top to bottom. Each row: (height, half width, front, back, where it is widest front to back,
    squareness, how much higher its back edge is, middle across, how much higher its +X side is). Squareness 2 is an ellipse, 3 boxier.
    `u` runs round it from -1 to 1 with 0 in front, `v` from 0 at the top to 1 at the bottom. `straight` joins the rows with straight lines
    instead of smooth ones. `bumps`: functions of (x, y) saying how far the front is pushed out there."""

    def __init__(self, rows, straight=False, bumps=()):
        rows = np.array(rows, float)
        self.rows = np.pad(rows, ((0, 0), (0, 9 - rows.shape[1])))
        size = np.concatenate([self.rows[:, :1], self.rows[:, 1:2], self.rows[:, 2:4] * 0.5], axis=1)
        t = chord(size, 1.0)
        self.t, self.straight, self.bumps = t / t[-1], straight, list(bumps)
        self.line = None if straight else Cubic(self.t, self.rows)

    @classmethod
    def outlined(cls, front, side=None, depth=0.9, mid=0.0, square=2.0, count=26, straight=False, bumps=()):
        """The form whose outline from the front is `front` (closed, (x, y) points) and from the side is `side` (closed, (z, y) points). Without
        a side view its depth is `depth` times its width, a little rounder than its front."""
        left, right = halves(front, count)
        half = np.maximum((left[:, 0] - right[:, 0]) / 2, 0)
        y = (left[:, 1] + right[:, 1]) / 2
        if side is not None:
            fore, aft = halves(side, 200)
            look = lambda c, e: np.interp(-y, -np.maximum.accumulate(c[::-1, 1])[::-1], c[:, 0])  # noqa: E731, ARG005
            front_z, back_z = look(fore, 1), look(aft, -1)
        else:
            top = max(half.max(), 1e-6)
            tall = np.sqrt(np.clip(1 - ((y - y.mean()) / max(np.ptp(y) / 2, 1e-6)) ** 2, 0, 1))
            deep = depth * top * (0.65 * half / top + 0.35 * tall)
            deep[[0, -1]] = depth * half[[0, -1]]
            front_z, back_z = mid + deep, mid - deep
        rows = np.stack([y, half, front_z, back_z, (front_z + back_z) / 2, np.full(count, float(square)), 0 * y, (left[:, 0] + right[:, 0]) / 2, (left[:, 1] - right[:, 1]) / 2], axis=1)
        return cls(rows, straight, bumps)

    def slice(self, v):
        v = np.clip(np.asarray(v, float), 0, 1)
        return np.stack([np.interp(v, self.t, self.rows[:, k]) for k in range(9)], axis=-1) if self.straight else self.line(v)

    def at(self, u, v):
        y, half, front, back, mid, square, lift, across, tilt = np.moveaxis(self.slice(v), -1, 0)
        a = np.asarray(u, float) * math.pi
        power = 2 / np.maximum(square, 1.05)
        x, z = np.sin(a), np.cos(a)
        x, z = np.sign(x) * np.abs(x) ** power, np.sign(z) * np.abs(z) ** power
        p = np.stack([across + np.maximum(half, 0) * x, y + lift * (1 - z) / 2 + tilt * x, mid + np.where(z > 0, front - mid, mid - back) * z], axis=-1)
        if self.bumps:
            ahead = smoothstep(0.0, 0.35, z)
            flat = p.reshape(-1, 3)
            p[..., 2] += ahead * sum(b(flat[:, :2]) for b in self.bumps).reshape(ahead.shape)
        return p

    def locate(self, xy):
        """(u, v) of points on the front given by (x, y)."""
        if not hasattr(self, "_grid"):
            g = np.stack(np.meshgrid(np.linspace(-0.49, 0.49, 71), np.linspace(0.015, 0.985, 90)), axis=-1).reshape(-1, 2)
            self._grid = g, self.at(g[:, 0], g[:, 1])[:, :2]
        grid, flat = self._grid
        xy = np.asarray(xy, float).reshape(-1, 2)
        out = np.concatenate([grid[((flat[None, :, 0] - q[:, None, 0]) ** 2 + (flat[None, :, 1] - q[:, None, 1]) ** 2).argmin(1)] for q in np.array_split(xy, max(1, len(xy) // 64))])
        for _ in range(9):
            e = 1e-4
            here = self.at(out[:, 0], out[:, 1])[:, :2]
            du, dv = (self.at(out[:, 0] + e, out[:, 1])[:, :2] - here) / e, (self.at(out[:, 0], out[:, 1] + e)[:, :2] - here) / e
            det = du[:, 0] * dv[:, 1] - du[:, 1] * dv[:, 0]
            r = xy - here
            det = np.where(np.abs(det) < 1e-3, np.inf, det)
            step = np.stack([(r[:, 0] * dv[:, 1] - r[:, 1] * dv[:, 0]) / det, (du[:, 0] * r[:, 1] - du[:, 1] * r[:, 0]) / det], axis=1)
            out = out + np.clip(step, -0.012, 0.012)
            out[:, 0] = np.clip(out[:, 0], -0.5, 0.5)
        return out

    def on(self, xy, out=0.0):
        """Points on the front above (x, y), `out` further forward. Beyond the outline it is the height of the edge."""
        xy = np.asarray(xy, float).reshape(-1, 2)
        uv = self.locate(xy)
        p = self.at(uv[:, 0], uv[:, 1])
        p[:, :2] = xy
        p[:, 2] += out
        return p

    def solid(self, cols, rows, name, material, box=(0, 0, 1, 1), flat=False):
        """The form as a mesh of its own."""
        v = (np.arange(1, rows) / rows)
        u = np.arange(cols) / cols * 2 - 1
        rings = [self.at(u, np.full(cols, x)) for x in v]
        part = _tube(rings, name, material, box, (True, True), flat)
        part.verts[-2], part.verts[-1] = self.at(0.0, 0.0), self.at(0.0, 1.0)
        for v0, v1 in ((-2, 0.0), (-1, 1.0)):
            part.verts[v0, [0, 2]] = self.at(np.array([0.0, 1.0]), np.full(2, v1))[:, [0, 2]].mean(0)
        return _outward(part)


def halves(outline, count):
    """A closed outline as two lines of `count` even steps from its top to its bottom: the +X one and the other."""
    p = np.asarray(outline, float)
    if area(p) < 0:
        p = p[::-1]
    cx = (p[:, 0].max() + p[:, 0].min()) / 2
    reach = np.ptp(p[:, 1])
    # the top and bottom nearest the middle, so that a flat top is split in its middle
    p = np.concatenate([p, p[:1]])
    fine = np.concatenate([a + (b - a) * np.linspace(0, 1, max(2, int(np.linalg.norm(b - a) / reach * 160)) + 1)[:-1, None] for a, b in zip(p[:-1], p[1:])])
    near = np.abs(fine[:, 0] - cx) / max(np.ptp(p[:, 0]), 1e-9) * reach * 0.02
    top, low = int((fine[:, 1] - near).argmax()), int((fine[:, 1] + near).argmin())
    ring = np.roll(fine, -top, axis=0)
    k = (low - top) % len(fine)
    other, own = ring[: k + 1], np.concatenate([ring[k:], ring[:1]])[::-1]  # anticlockwise from the top goes to -X first
    # steps are finer at both ends, where a rounded form closes
    want = (1 - np.cos(np.linspace(0, math.pi, count))) / 2 * 0.5 + np.linspace(0, 1, count) * 0.5
    run = lambda c, across: np.concatenate([[0], np.cumsum(np.hypot(np.diff(c[:, 0]) * across, np.diff(c[:, 1])))])  # noqa: E731
    at = lambda where, along, c: np.stack([np.interp(where, along, c[:, i]) for i in (0, 1)], axis=1)  # noqa: E731
    # no drawing is quite even: the two sides are paired by how far down they are, so that the slices stay level
    level = [run(c, 0.12) for c in (own, other)]
    level = [v / max(v[-1], 1e-9) for v in level]
    arc = [run(c, 1.0) for c in (own, other)]
    spots = [np.interp(want * r[-1], r, v) for r, v in zip(arc, level)]
    both = (spots[0] + spots[1]) / 2
    return at(both, level[0], own), at(both, level[1], other)


def area(p):
    q = np.roll(p, -1, axis=0)
    return float((p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1]).sum() / 2)


class Shell:
    """The skin: a grid over a Form with loops of edges round each opening, so that skin follows a lid or a lip the way it should.

    `columns`: places round the head from 0 (front) to 1 (back), for the left half; crowd them where the face is. `rows`: places from top to
    bottom. `openings`: {name: edge}, where edge(s, top) gives the opening's edge at rest: s from -1 (its end at the character's right) to 1, on its
    upper (top true) or lower side. `margin`: how far the loops reach round an opening, in mm. `rings`: how many loops."""

    def __init__(self, form, columns, rows, openings, margin=9.0, rings=4):
        self.form = form
        us = np.array(sorted({round(float(c), 6) for c in columns} | {0.0}))
        us = np.concatenate([-us[::-1][:-1], us]) if us[-1] < 1 else np.concatenate([-us[::-1][1:-1], us])
        vs = np.array(rows, float)
        nc, nr = len(us), len(vs)
        grid = np.arange(nc * nr).reshape(nr, nc)
        uv = [np.array((u, v)) for v in vs for u in us]
        flat = form.at(*np.meshgrid(us, vs))[..., :2]
        faces, tex_of = [], []
        gone = np.zeros((nr - 1, nc), bool)
        front = np.abs(us) < 0.5
        blocks = {}
        reach = margin if isinstance(margin, dict) else {n: margin for n in openings}
        for name, edge in openings.items():
            s = np.linspace(-1, 1, 41)
            p = np.concatenate([edge(s, np.ones(41, bool)), edge(s, np.zeros(41, bool))])
            lo, hi = p[:, :2].min(0) - reach[name], p[:, :2].max(0) + reach[name]
            middle = (lo + hi) / 2
            mid_row = int(np.abs(flat[:, nc // 2, 1] - middle[1]).argmin())
            across = np.where(front, flat[mid_row, :, 0], 1e9)
            c0, c1 = int(np.abs(across - lo[0]).argmin()), int(np.abs(across - hi[0]).argmin())
            c1 = max(c1, c0 + 2)
            c = (c0 + c1) // 2
            r0, r1 = int(np.abs(flat[:, c, 1] - hi[1]).argmin()), int(np.abs(flat[:, c, 1] - lo[1]).argmin())
            r1 = max(r1, r0 + 2)
            # the block must hold the whole opening, with some room, at every one of its columns and rows
            room = reach[name] * 0.35
            for _ in range(12):
                rows_, cols_ = flat[r0 : r1 + 1], np.arange(c0, c1 + 1)
                top_edge, low_edge = flat[r0, cols_], flat[r1, cols_]
                before = (c0, c1, r0, r1)
                if r0 > 0 and (np.interp(p[:, 0], top_edge[:, 0], top_edge[:, 1]) < p[:, 1] + room).any():
                    r0 -= 1
                if r1 < nr - 1 and (np.interp(p[:, 0], low_edge[:, 0], low_edge[:, 1]) > p[:, 1] - room).any():
                    r1 += 1
                if front[c0 - 1] and (rows_[:, c0, 0] > p[:, 0].min() - room).any():
                    c0 -= 1
                if front[c1 + 1] and (rows_[:, c1, 0] < p[:, 0].max() + room).any():
                    c1 += 1
                if before == (c0, c1, r0, r1):
                    break
            while gone[r0:r1, c0:c1].any():  # two openings may not share cells
                r0 += 1
                if r1 - r0 < 2:
                    raise ValueError(f"the loops round {name} run into another opening: give it a smaller margin or more rows")
            gone[r0:r1, c0:c1] = True
            blocks[name] = (c0, c1, r0, r1)
        for j in range(nr - 1):
            for i in range(nc):
                if not gone[j, i]:
                    k = (i + 1) % nc
                    faces.append([grid[j + 1, i], grid[j + 1, k], grid[j, k], grid[j, i]])
        for v, j in ((0.0, 0), (1.0, nr - 1)):
            pole = len(uv)
            uv.append(np.array((0.0, v)))
            for i in range(nc):
                a, b = grid[j, i], grid[j, (i + 1) % nc]
                faces.append([a, b, pole] if v == 0 else [b, a, pole])
        self.hole = np.array([-1] * len(uv))
        hole, ease, along, upper, target = [-1] * len(uv), [0.0] * len(uv), [0.0] * len(uv), [False] * len(uv), [np.zeros(2)] * len(uv)
        self.names, self.loops = list(openings), {}
        for h, (name, edge) in enumerate(openings.items()):
            c0, c1, r0, r1 = blocks[name]
            loop = [grid[r1, c] for c in range(c0, c1)] + [grid[r, c1] for r in range(r1, r0, -1)] + [grid[r0, c] for c in range(c1, c0, -1)] + [grid[r, c0] for r in range(r0, r1)]
            s, top = self._spread(np.array([flat[i // nc, i % nc] for i in loop]), edge)
            at = edge(s, top)
            goal = form.locate(at[:, :2])
            start = np.array([uv[i] for i in loop])
            for k in range(1, rings + 1):
                t = k / rings
                q = 1 - (1 - t) ** 1.25
                ring = []
                for i in range(len(loop)):
                    ring.append(len(uv))
                    uv.append(start[i] * (1 - q) + goal[i] * q)
                    hole.append(h)
                    ease.append(float(smoothstep(0, 1, t) ** 0.8))
                    along.append(s[i])
                    upper.append(top[i])
                    target.append(goal[i])
                for i in range(len(loop)):
                    j = (i + 1) % len(loop)
                    faces.append([loop[i], loop[j], ring[j], ring[i]])
                loop = ring
            self.loops[name] = np.array(loop)
        self.uv, self.faces = np.array(uv), [list(map(int, f)) for f in faces]
        self.hole, self.ease, self.s, self.top, self.goal = np.array(hole), np.array(ease), np.array(along), np.array(upper), np.array(target)
        # even the layout out over the form; the outline of each opening stays
        cells = np.stack([np.interp(self.uv[:, 0], us, np.arange(nc)), np.interp(self.uv[:, 1], vs, np.arange(nr))], axis=1)
        free = np.where(self.ease >= 1, 0.0, np.where((np.abs(self.uv[:, 0]) < 0.6) & (self.uv[:, 1] > vs[1]) & (self.uv[:, 1] < vs[-2]), 0.7 * (1 - self.ease) ** 0.6, 0.0))  # hardly at all beside an edge: it could cross it
        middle = np.abs(self.uv[:, 0]) < 1e-9
        cells = relax(cells, edges(self.faces), 8, 0.5, free)
        self.uv[free > 0] = np.stack([np.interp(cells[:, 0], np.arange(nc), us), np.interp(cells[:, 1], np.arange(nr), vs)], axis=1)[free > 0]
        self.uv[middle, 0] = 0
        self.rest = form.at(self.uv[:, 0], self.uv[:, 1])
        self.under = form.at(self.goal[:, 0], self.goal[:, 1])
        self.tex = []
        for f in self.faces:
            t = self.uv[f].copy()
            if t[:, 0].max() - t[:, 0].min() > 1:
                t[t[:, 0] < 0, 0] += 2
            self.tex.append(np.stack([t[:, 0] / 2 + 0.5, 1 - t[:, 1]], axis=1))

    @staticmethod
    def _spread(rim, edge):
        """Which place on the opening's edge each vertex of the block's rim goes to."""
        count = len(rim)
        ends = edge(np.array([-1.0, 1.0]), np.array([True, True]))[:, :2]
        # each end of the opening goes to the vertex of the rim that lies straight out from it
        before = (edge(np.array([-0.75, 0.75]), np.array([True, True])) + edge(np.array([-0.75, 0.75]), np.array([False, False])))[:, :2] / 2
        out = ends - before
        out = out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
        away = rim[:, None] - ends
        far = np.linalg.norm(away, axis=2)
        angle = np.arccos(np.clip((away * out).sum(2) / np.maximum(far * np.linalg.norm(out, axis=1), 1e-9), -1, 1))
        right, left = (int((angle[:, k] + 0.02 * far[:, k] / max(far[:, k].min(), 1e-9)).argmin()) for k in (0, 1))
        s, top = np.zeros(count), np.zeros(count, bool)
        for step in (1, -1):
            arc = [right]
            while arc[-1] != left:
                arc.append((arc[-1] + step) % count)
            up = rim[arc[len(arc) // 2], 1] > ends[:, 1].mean()
            fine = np.linspace(-1, 1, 200)
            p = edge(fine, np.full(200, up))
            length = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
            for i, q in zip(arc, np.interp(np.linspace(0, length[-1], len(arc)), length, fine)):
                s[i], top[i] = q, up
        top[right] = top[left] = True
        s[right], s[left] = -1, 1
        return s, top

    def place(self, skin, opened):
        """Where the vertices are in a pose. `skin(p, hole, top)`: how the face moves its skin; `hole` is the number of the opening a point
        belongs to (-1 for none), `top` whether it is on that one's upper side. `opened`: {name: edge}, each opening's edge in this pose."""
        p, under = skin(self.rest, self.hole, self.top), skin(self.under, self.hole, self.top)
        for h, name in enumerate(self.names):
            who = self.hole == h
            go = opened[name](self.s[who], self.top[who]) - under[who]
            p[who] += go * self.ease[who][:, None]
        return p

    def edge(self, name, verts):
        return verts[self.loops[name]]


def pocket(rim, steps, name, material, box=(0, 0, 1, 1)):
    """What is seen through an opening: a bag from its edge (a loop of points) inwards. `steps`: (how far in, how wide against the opening)."""
    middle = (rim.max(0) + rim.min(0)) / 2
    rings = [rim] + [np.stack([middle[0] + (rim[:, 0] - middle[0]) * w, middle[1] + (rim[:, 1] - middle[1]) * w + rise, rim[:, 2] - back], axis=1) for back, w, rise in (tuple(q) + (0,) * (3 - len(q)) for q in steps)]
    return _tube(rings, name, material, box, (False, True))


# --- solid pieces ------------------------------------------------------------------------------------------------------


def _tube(rings, name, material, box=(0, 0, 1, 1), ends=(True, True), flat=False):
    n, m = len(rings[0]), len(rings)
    u0, v0, u1, v1 = box
    spot = lambda i, k: (u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * k / (m - 1))  # noqa: E731
    verts, faces, tex = np.concatenate(rings), [], []
    for k in range(m - 1):
        for i in range(n):
            j = (i + 1) % n
            faces.append([k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i])
            tex.append([spot(i, k), spot(i + 1, k), spot(i + 1, k + 1), spot(i, k + 1)])
    extra = []
    for closed, k in zip(ends, (0, m - 1)):
        if closed:
            c = len(verts) + len(extra)
            extra.append(rings[k].mean(0))
            for i in range(n):
                j = (i + 1) % n
                faces.append([k * n + j, k * n + i, c] if k == 0 else [k * n + i, k * n + j, c])
                tex.append([spot(i + 1, k), spot(i, k), spot(i + 0.5, k)] if k == 0 else [spot(i, k), spot(i + 1, k), spot(i + 0.5, k)])
    return Part(name, np.concatenate([verts, np.array(extra)]) if extra else verts, faces, tex, material, flat)


def rope(path, wide, thick, name, material, facing=(0, 0, 1), sides=6, flat=False, turn=0.0):
    """A solid strand along `path` (n, 3): brows, lashes, lip lines, locks of hair. `wide` across the strand and `thick` towards `facing`, each a
    number or one per point; let them reach 0 for a pointed end. `facing` may be one direction or one per point."""
    path = np.asarray(path, float)
    n = len(path)
    run = np.gradient(path, axis=0)
    run /= np.maximum(np.linalg.norm(run, axis=1, keepdims=True), 1e-9)
    face = np.broadcast_to(np.asarray(facing, float), (n, 3))
    side = np.cross(run, face)
    side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
    out = np.cross(side, run)
    a = 2 * math.pi * np.arange(sides) / sides + turn
    w, t = np.broadcast_to(wide, (n,)), np.broadcast_to(thick, (n,))
    rings = [path[k] + np.outer(np.cos(a), side[k]) * w[k] / 2 + np.outer(np.sin(a), out[k]) * t[k] / 2 for k in range(n)]
    return _outward(_tube(rings, name, material, (0, 0, 1, 1), (True, True), flat))


def ball(centre, size, name, material, cols=24, rows=12, flat=False, turn=None):
    """A ball or an egg whose pole looks forward, so a picture of an iris lies on it as painted: its middle is the middle of the picture and
    the picture's edge is at the back. `size`: a radius or three. `turn`: a 3x3 matrix it is turned by."""
    rings = []
    for k in range(1, rows):
        a = math.pi * k / rows
        p = 2 * math.pi * np.arange(cols) / cols
        rings.append(np.stack([np.sin(a) * np.cos(p), np.sin(a) * np.sin(p), np.full(cols, math.cos(a))], axis=1))
    d = np.concatenate([[(0, 0, 1)]] + rings + [[(0, 0, -1)]]) * np.broadcast_to(np.asarray(size, float), (3,))
    if turn is not None:
        d = d @ np.asarray(turn).T
    spot = lambda k, i: (0.5 + 0.5 * k / rows * math.cos(2 * math.pi * i / cols), 0.5 + 0.5 * k / rows * math.sin(2 * math.pi * i / cols))  # noqa: E731
    faces, tex, last = [], [], len(d) - 1
    for i in range(cols):
        j = (i + 1) % cols
        faces.append([0, 1 + i, 1 + j])
        tex.append([(0.5, 0.5), spot(1, i), spot(1, i + 1)])
        for k in range(rows - 2):
            a, b = 1 + k * cols, 1 + (k + 1) * cols
            faces.append([a + i, b + i, b + j, a + j])
            tex.append([spot(k + 1, i), spot(k + 2, i), spot(k + 2, i + 1), spot(k + 1, i + 1)])
        a = 1 + (rows - 2) * cols
        faces.append([a + i, last, a + j])
        tex.append([spot(rows - 1, i), spot(rows, i + 0.5), spot(rows - 1, i + 1)])
    return Part(name, d + np.asarray(centre, float), faces, tex, material, flat)


def visor(centre, radius, start, stop, name, material, cols=20, rows=6, thick=1.2, tilt=0.0, flat=False):
    """A lid that slides over a ball: a shell from angle `start` to `stop` (radians above straight ahead), hinged at the ball's two sides.
    `tilt` slopes its edge: how much higher the edge is at the +X side, in radians."""
    def sheet(r):
        out = []
        for k in range(rows + 1):
            for i in range(cols + 1):
                b = math.pi * (i / cols - 0.5)  # from the -X hinge to the +X one
                a = start + (stop + tilt * math.sin(b) - start) * k / rows
                out.append((math.sin(b), math.cos(b) * math.sin(a), math.cos(b) * math.cos(a)))
        return np.array(out) * r + np.asarray(centre, float)
    n = (rows + 1) * (cols + 1)
    verts = np.concatenate([sheet(radius + thick), sheet(radius)])
    at = lambda k, i: k * (cols + 1) + i  # noqa: E731
    faces, tex = [], []
    for k in range(rows):
        for i in range(cols):
            q = [at(k, i), at(k, i + 1), at(k + 1, i + 1), at(k + 1, i)]
            t = [(i / cols, k / rows), ((i + 1) / cols, k / rows), ((i + 1) / cols, (k + 1) / rows), (i / cols, (k + 1) / rows)]
            faces += [q, [v + n for v in q[::-1]]]
            tex += [t, t[::-1]]
    for i in range(cols):
        for k, turned in ((0, True), (rows, False)):
            q = [at(k, i), at(k, i + 1), at(k, i + 1) + n, at(k, i) + n]
            faces.append(q[::-1] if turned else q)
            tex.append([(i / cols, 0), ((i + 1) / cols, 0), ((i + 1) / cols, 0.05), (i / cols, 0.05)])
    part = Part(name, verts, faces, tex, material, flat)
    probe = part.faces[(rows // 2) * cols * 2 + cols]
    c = verts[probe]
    if np.dot(np.cross(c[1] - c[0], c[2] - c[0]), c.mean(0) - np.asarray(centre)) < 0:
        part.faces, part.tex = [f[::-1] for f in part.faces], [t[::-1] for t in part.tex]
    return part


def ear(outline, thick, bowl, name, material, flat=False, rings=3):
    """A plain ear. `outline`: (n, 3) points round its rim. It is a cushion `thick` deep whose front is hollowed by `bowl` in the middle."""
    outline = np.asarray(outline, float)
    c = outline.mean(0)
    n = np.cross(outline - c, np.roll(outline, -1, 0) - c).sum(0)
    n /= np.linalg.norm(n)
    if n[0] * np.sign(c[0]) + n[2] < 0:
        n = -n
    front = [c + (outline - c) * (1 - 0.86 * k / rings) + n * (thick / 2 * (0.4 if k == 0 else 1.0 if k == 1 else 1.0) - (bowl * smoothstep(0.25, 1, k / rings))) for k in range(rings, -1, -1)]
    back = [c + (outline - c) * w - n * thick * d for w, d in ((0.97, 0.3), (0.7, 0.6))]
    return _outward(_tube([np.asarray(r) for r in front + back], name, material, (0, 0, 1, 1), (True, True), flat))


def join(name, parts):
    """Several pieces of one material as one mesh."""
    verts, faces, tex, base = [], [], [], 0
    for p in parts:
        verts.append(p.verts)
        faces += [[v + base for v in f] for f in p.faces]
        tex += p.tex
        base += len(p.verts)
    out = Part(name, np.concatenate(verts), faces, tex, parts[0].material, parts[0].flat)
    out.what = np.concatenate([p.names() for p in parts])
    return out


def mirrored(part, name=None):
    """The same piece on the other side."""
    return Part(name or part.name, part.verts * (-1, 1, 1), [f[::-1] for f in part.faces], [t[::-1] for t in part.tex], part.material, part.flat)


def _outward(part):
    c = part.verts.mean(0)
    size = sum(float(np.dot(part.verts[f[0]] - c, np.cross(part.verts[f[i]] - c, part.verts[f[i + 1]] - c))) for f in part.faces for i in range(1, len(f) - 1))
    if size < 0:
        part.faces, part.tex = [f[::-1] for f in part.faces], [t[::-1] for t in part.tex]
    return part


def bend(points, count=12):
    """A smooth path through a few points."""
    return curve(points, count)


def turned(yaw, pitch):
    """The matrix that turns something looking forward to `yaw` (towards +X) and `pitch` (up), in radians."""
    cy, sy, cp, sp = math.cos(yaw), math.sin(yaw), math.cos(pitch), math.sin(pitch)
    return np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]) @ np.array([[1, 0, 0], [0, cp, sp], [0, -sp, cp]])


# --- a solid from any outline ------------------------------------------------------------------------------------------


def inside(points, outline):
    x, y = points[:, 0][:, None], points[:, 1][:, None]
    a, b = outline, np.roll(outline, -1, axis=0)
    cross = ((a[:, 1] > y) != (b[:, 1] > y)) & (x < (b[:, 0] - a[:, 0]) * (y - a[:, 1]) / np.where(b[:, 1] == a[:, 1], 1e-12, b[:, 1] - a[:, 1]) + a[:, 0])
    return cross.sum(1) % 2 == 1


def _delaunay(points):
    """Triangles of a flat set of points (Bowyer and Watson's way)."""
    c, r = points.mean(0), np.ptp(points, axis=0).max() * 20 + 1
    p = np.concatenate([points, c + r * np.array([(-1.7, -1), (1.7, -1), (0, 1.9)])])
    n = len(points)
    tri, circle = np.array([[n, n + 1, n + 2]]), None

    def round_(t):
        a, b, d = p[t[:, 0]], p[t[:, 1]], p[t[:, 2]]
        b, d = b - a, d - a
        k = 2 * (b[:, 0] * d[:, 1] - b[:, 1] * d[:, 0])
        k = np.where(np.abs(k) < 1e-12, 1e-12, k)
        bb, dd = (b**2).sum(1), (d**2).sum(1)
        o = np.stack([(d[:, 1] * bb - b[:, 1] * dd) / k, (b[:, 0] * dd - d[:, 0] * bb) / k], axis=1)
        return np.column_stack([a + o, (o**2).sum(1)])

    circle = round_(tri)
    for i in range(n):
        bad = ((circle[:, :2] - p[i]) ** 2).sum(1) < circle[:, 2] * (1 + 1e-12)
        sides = np.concatenate([tri[bad][:, k] for k in ([0, 1], [1, 2], [2, 0])])
        keys = {}
        for a, b in sides.tolist():
            if (b, a) in keys:
                del keys[(b, a)]
            else:
                keys[(a, b)] = True
        fresh = np.array([[a, b, i] for a, b in keys])
        tri, circle = np.concatenate([tri[~bad], fresh]), np.concatenate([circle[~bad], round_(fresh)])
    return tri[(tri < n).all(1)]


def sheet(outline, step):
    """A flat mesh filling a closed outline: (points, triangles, how many of the points are the outline). `step`: the size of its cells."""
    p = np.asarray(outline, float)
    if area(p) < 0:
        p = p[::-1]
    lo, hi = p.min(0), p.max(0)
    rng = np.random.default_rng(3)
    rows = np.arange(lo[1] + step / 2, hi[1], step * 0.866)
    g = np.array([(x + (step / 2 if k % 2 else 0), y) for k, y in enumerate(rows) for x in np.arange(lo[0] + step / 2, hi[0], step)]).reshape(-1, 2)
    if len(g):
        g = g[inside(g, p)]
    if len(g):
        a, ab = p, np.roll(p, -1, axis=0) - p
        t = np.clip(((g[:, None] - a) * ab).sum(2) / np.maximum((ab**2).sum(1), 1e-12), 0, 1)
        g = g[np.linalg.norm(g[:, None] - (a + ab * t[..., None]), axis=2).min(1) > step * 0.45]
    g = g + (rng.random(g.shape) - 0.5) * step * 0.04
    pts = np.concatenate([p, g])
    tri = _delaunay(pts + (rng.random(pts.shape) - 0.5) * step * 1e-4)
    tri = tri[inside(pts[tri].mean(1), p)]
    a, b, c = pts[tri[:, 0]], pts[tri[:, 1]], pts[tri[:, 2]]
    size = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    tri = np.where(size[:, None] < 0, tri[:, ::-1], tri)[np.abs(size) > step * step * 1e-5]
    # an edge straight across a thin place would leave it no thickness: give each such edge a point of its own to swell by
    n, extra, out = len(p), {}, []
    for f in tri.tolist():
        ring = []
        for i in range(3):
            a, b = f[i], f[(i + 1) % 3]
            ring.append(a)
            if a < n and b < n and (a - b) % n not in (1, n - 1):
                key = (min(a, b), max(a, b))
                if key not in extra:
                    extra[key] = len(pts) + len(extra)
                ring.append(extra[key])
        if len(ring) == 3:
            out.append(ring)
        else:  # fan from an added point, so that no piece is flat
            k = next(i for i, v in enumerate(ring) if v >= len(pts))
            ring = ring[k:] + ring[:k]
            out += [[ring[0], ring[i], ring[i + 1]] for i in range(1, len(ring) - 1)]
    if extra:
        pts = np.concatenate([pts, [(pts[a] + pts[b]) / 2 for a, b in extra]])
    return pts, np.array(out), n


def swell(points, tris, rim):
    """How high a blown-up skin over a flat mesh stands, 0 at its rim to 1: over a circle it is half a ball."""
    pairs = edges(tris.tolist())
    a, b = pairs[:, 0], pairs[:, 1]
    d2 = ((points[a] - points[b]) ** 2).sum(1)
    count = np.maximum(np.bincount(a, minlength=len(points)), 1)
    free = np.arange(len(points)) >= rim
    if not free.any():
        return np.zeros(len(points))
    m = np.zeros((len(points), len(points)))
    m[a, b] = 1.0 / count[a]
    m[~free] = 0
    source = np.where(free, np.bincount(a, weights=d2, minlength=len(points)) / count, 0)
    h = np.linalg.solve(np.eye(len(points)) - m, source)
    return np.sqrt(np.maximum(h, 0) / max(h.max(), 1e-12))


def cushion(outline, thick, name, material, plump=1.0, step=None, back=1.0, flat=False, surface=None):
    """A solid with this outline, blown up like a cushion: `thick` through its middle. `plump` 1 is round, 0 a plate with a rounded edge.
    `back`: how much of the swelling its back has. `surface(xy)`: the height its middle plane follows; without one it is level."""
    outline = np.asarray(outline, float)
    step = step or max(np.ptp(outline, axis=0).max() / 12, 0.5)
    # short enough edges, or the mesh inside would cut across the outline
    outline = np.concatenate([a + (b - a) * np.linspace(0, 1, max(1, math.ceil(np.linalg.norm(b - a) / step)) + 1)[:-1, None] for a, b in zip(outline, np.roll(outline, -1, axis=0))])
    pts, tris, rim = sheet(outline, step)
    h = swell(pts, tris, rim)
    if plump < 1:
        h = np.maximum(h ** (0.25 + 0.75 * plump), 0)
    under = np.zeros(len(pts)) if surface is None else surface(pts)
    n = len(pts)
    front = np.column_stack([pts, under + h * thick / 2])
    rear = np.column_stack([pts, under - h * thick / 2 * back])[rim:]
    other = np.concatenate([np.arange(rim), np.arange(rim, n) + n - rim])
    lo, size = pts.min(0), max(np.ptp(pts, axis=0).max(), 1e-9)
    t = (pts - lo) / size
    faces = [list(map(int, f)) for f in tris] + [[int(other[v]) for v in f[::-1]] for f in tris]
    tex = [t[f] for f in tris] + [t[f[::-1]] for f in tris]
    return Part(name, np.concatenate([front, rear]), faces, tex, material, flat)


def cap(form, edge, thick, name, material, cols=48, rows=10, flat=False, tips=None):
    """A layer `thick` over the top of a form: hair, a hood, a helmet, moss. `edge(u)`: the place (v) it reaches down to at each `u` round the
    form. `tips`: a function of u giving how far its edge is pulled out into points, or None."""
    u = np.arange(cols) / cols * 2 - 1
    stop = np.array([float(edge(x)) for x in u])
    outer, inner = [], []
    for k in range(1, rows + 1):
        t = k / rows
        v = stop * t
        p = form.at(u, v)
        e = 1e-3
        n = np.cross(form.at(u, v + e) - p, form.at(u + e, v) - p)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        n *= np.where((n * (p - form.at(np.zeros(1), np.full(1, 0.5))[0] * (1, 1, 0))).sum(1, keepdims=True) < 0, -1, 1)
        swellings = thick * (1 - 0.75 * smoothstep(0.75, 1.0, t))
        out = p + n * swellings
        if tips is not None:
            out = out + (0, -1, 0) * (np.array([tips(x) for x in u]) * smoothstep(0.55, 1, t) ** 1.5)[:, None]
        outer.append(out)
        inner.append(p - n * 0.6)
    rings = outer + [inner[-1] + (outer[-1] - inner[-1]) * 0.2 - 0] + inner[-2:-4:-1]
    part = _tube(rings, name, material, (0, 0, 1, 1), (True, True), flat)
    crown = form.at(0.0, 0.0)
    part.verts[-2] = crown + (0, thick, 0)
    return _outward(part)


def band(form, low, high, thick, name, material, cols=48, flat=False):
    """A ring `thick` proud of a form, between two edges: a headband, a crown's hoop, the band of a hat. `low(u)`, `high(u)`: the places (v)
    of its edges at each `u` round the form."""
    u = np.arange(cols) / cols * 2 - 1
    a, b = (np.array([float(f(x)) for x in u]) for f in (low, high))
    rings = []
    for t, out in ((0.0, -0.5), (0.0, 0.8), (0.12, 1.0), (0.5, 1.0), (0.88, 1.0), (1.0, 0.8), (1.0, -0.5)):
        p = form.at(u, a + (b - a) * t)
        run = np.roll(p, -1, axis=0) - np.roll(p, 1, axis=0)
        n = np.stack([run[:, 2], 0 * u, -run[:, 0]], axis=1)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        c = p.mean(0)
        n *= np.where((n * (p - c)).sum(1, keepdims=True) < 0, -1, 1)
        rings.append(p + n * thick * out)
    m, verts, faces, tex = len(rings), np.concatenate(rings), [], []
    for k in range(m):
        for i in range(cols):
            j, l = (i + 1) % cols, (k + 1) % m
            faces.append([k * cols + i, k * cols + j, l * cols + j, l * cols + i])
            tex.append([(i / cols, k / m), ((i + 1) / cols, k / m), ((i + 1) / cols, (k + 1) / m), (i / cols, (k + 1) / m)])
    return _outward(Part(name, verts, faces, tex, material, flat))


# --- pictures ----------------------------------------------------------------------------------------------------------


class Canvas:
    """A small picture painted with plain shapes. `x` and `y` run from -1 to 1, +Y up; colours are linear."""

    def __init__(self, size, colour):
        g = (np.arange(size) + 0.5) / size * 2 - 1
        self.x, self.y = np.meshgrid(g, g)
        self.soft = 2.5 / size
        self.data = np.tile(np.asarray(colour, float), (size, size, 1))

    def paint(self, cover, colour):
        """Lay `colour` (one, or a whole picture) on by `cover` 0..1."""
        cover = np.clip(np.asarray(cover, float), 0, 1)[..., None]
        self.data = self.data * (1 - cover) + np.asarray(colour, float) * cover
        return self

    def disc(self, cx, cy, rx, ry=None, soft=None):
        """Cover of an ellipse, with a clean edge."""
        ry = rx if ry is None else ry
        r = np.hypot((self.x - cx) / rx, (self.y - cy) / ry)
        w = (soft or self.soft) / min(rx, ry)
        return smoothstep(1 + w, 1 - w, r)

    def picture(self):
        c = np.clip(self.data, 0, 1)
        return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055).astype(np.float32)
