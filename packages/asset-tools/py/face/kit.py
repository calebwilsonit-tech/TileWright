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
    """A closed form from a table of level slices, top to bottom. Each row: (height, half width, front, back, where it is widest, squareness,
    how much higher its back edge is). Squareness 2 is an ellipse, 3 boxier, 1.6 nearer a diamond. `u` runs round it from -1 to 1 with 0
    in front, `v` from 0 at the top to 1 at the bottom. `straight` joins the rows with straight lines instead of smooth ones."""

    def __init__(self, rows, straight=False):
        self.rows = np.array(rows, float)
        size = np.concatenate([self.rows[:, :1], self.rows[:, 1:2], self.rows[:, 2:4]], axis=1)
        t = chord(size, 1.0 if straight else 0.7)
        self.t, self.straight = t / t[-1], straight
        self.line = None if straight else Cubic(self.t, self.rows)

    def slice(self, v):
        v = np.clip(np.asarray(v, float), 0, 1)
        return np.stack([np.interp(v, self.t, self.rows[:, k]) for k in range(7)], axis=-1) if self.straight else self.line(v)

    def at(self, u, v):
        y, half, front, back, mid, square, lift = np.moveaxis(self.slice(v), -1, 0)
        a = np.asarray(u, float) * math.pi
        power = 2 / np.maximum(square, 1.05)
        x, z = np.sin(a), np.cos(a)
        x, z = np.sign(x) * np.abs(x) ** power, np.sign(z) * np.abs(z) ** power
        return np.stack([np.maximum(half, 0) * x, y + lift * (1 - z) / 2, mid + np.where(z > 0, front - mid, mid - back) * z], axis=-1)

    def locate(self, xy):
        """(u, v) of points on the front given by (x, y)."""
        if not hasattr(self, "_grid"):
            g = np.stack(np.meshgrid(np.linspace(-0.49, 0.49, 199), np.linspace(0.02, 0.985, 260)), axis=-1).reshape(-1, 2)
            self._grid = g, self.at(g[:, 0], g[:, 1])[:, :2]
        grid, flat = self._grid
        xy = np.asarray(xy, float)
        out = np.array([grid[((flat - p) ** 2).sum(1).argmin()] for p in xy])
        for _ in range(6):
            e = 1e-4
            here = self.at(out[:, 0], out[:, 1])[:, :2]
            du, dv = (self.at(out[:, 0] + e, out[:, 1])[:, :2] - here) / e, (self.at(out[:, 0], out[:, 1] + e)[:, :2] - here) / e
            det = du[:, 0] * dv[:, 1] - du[:, 1] * dv[:, 0]
            r = xy - here
            det = np.where(np.abs(det) < 1e-3, np.inf, det)
            step = np.stack([(r[:, 0] * dv[:, 1] - r[:, 1] * dv[:, 0]) / det, (du[:, 0] * r[:, 1] - du[:, 1] * r[:, 0]) / det], axis=1)
            out = out + np.clip(step, -0.01, 0.01)
        return out

    def on(self, xy, out=0.0):
        """Points on the front above (x, y), `out` further forward."""
        uv = self.locate(xy)
        p = self.at(uv[:, 0], uv[:, 1])
        p[:, :2] = np.asarray(xy, float)
        p[:, 2] += out
        return p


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
            r = int(np.abs(flat[:, nc // 2, 1] - middle[1]).argmin())
            across = np.where(front, flat[r, :, 0], 1e9)
            c0, c1 = int(np.abs(across - lo[0]).argmin()), int(np.abs(across - hi[0]).argmin())
            c = (c0 + c1) // 2
            r0, r1 = int(np.abs(flat[:, c, 1] - hi[1]).argmin()), int(np.abs(flat[:, c, 1] - lo[1]).argmin())
            c1, r1 = max(c1, c0 + 2), max(r1, r0 + 2)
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
        free = np.where(self.ease >= 1, 0.0, np.where((np.abs(self.uv[:, 0]) < 0.6) & (self.uv[:, 1] > vs[1]) & (self.uv[:, 1] < vs[-2]), 0.7, 0.0))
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
        right, left = (int(np.argmin(np.abs(rim[:, 0] - (rim[:, 0].min() if k == 0 else rim[:, 0].max())) * 6 + np.abs(rim[:, 1] - ends[k, 1]))) for k in (0, 1))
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
        """Where the vertices are in a pose. `skin(p)`: how the face moves its skin. `opened`: {name: edge}, each opening's edge in this pose."""
        p, under = skin(self.rest), skin(self.under)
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
    return Part(name, np.concatenate(verts), faces, tex, parts[0].material, parts[0].flat)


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
