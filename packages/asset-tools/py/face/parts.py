# SPDX-License-Identifier: GPL-3.0-or-later
"""The parts of a face that are not skin: eyes, the wet corners of the eyes, teeth, gums, tongue, lashes and brows.

Each function gives a Part in the head's millimetres. Pictures are painted for the same texture places in skin.py."""

import math

import numpy as np

from .lips import CORNEA_CENTRE, EYE_RADIUS, IRIS, MOUTH, globe
from .maths import Cubic, bell, chord, smoothstep


class Part:
    def __init__(self, name, verts, faces, tex, material):
        self.name, self.material = name, material
        self.verts = np.asarray(verts, float)
        self.faces = [list(map(int, f)) for f in faces]
        self.tex = [np.asarray(t, float) for t in tex]
        self.shapes = {}  # blend shape name -> (verts, 3) offsets
        self.weights = {}  # bone name -> per vertex
        self.normals = None

    def triangles(self):
        return sum(len(f) - 2 for f in self.faces)


def join(name, parts):
    verts, faces, tex, base = [], [], [], 0
    for p in parts:
        verts.append(p.verts)
        faces += [[v + base for v in f] for f in p.faces]
        tex += p.tex
        base += len(p.verts)
    out = Part(name, np.concatenate(verts), faces, tex, parts[0].material)
    for shape in sorted({s for p in parts for s in p.shapes}):
        out.shapes[shape] = np.concatenate([p.shapes.get(shape, np.zeros_like(p.verts)) for p in parts])
    for bone in sorted({b for p in parts for b in p.weights}):
        out.weights[bone] = np.concatenate([p.weights.get(bone, np.zeros(len(p.verts))) for p in parts])
    return out


def outward(part):
    c = part.verts.mean(axis=0)
    volume = sum(float(np.dot(part.verts[f[0]] - c, np.cross(part.verts[f[i]] - c, part.verts[f[i + 1]] - c))) for f in part.faces for i in range(1, len(f) - 1))
    if volume < 0:
        part.faces = [f[::-1] for f in part.faces]
        part.tex = [t[::-1] for t in part.tex]
    return part


def tube(rings, box, material, name, ends=(True, True)):
    """Quads through equal closed rings of points, with its texture in `box` = (u0, v0, u1, v1)."""
    count = len(rings[0])
    verts = np.concatenate(rings)
    u0, v0, u1, v1 = box
    place = lambda i, k: (u0 + (u1 - u0) * i / count, v0 + (v1 - v0) * k / (len(rings) - 1))  # noqa: E731
    faces, tex = [], []
    for k in range(len(rings) - 1):
        for i in range(count):
            j = (i + 1) % count
            faces.append([k * count + i, k * count + j, (k + 1) * count + j, (k + 1) * count + i])
            tex.append([place(i, k), place(i + 1, k), place(i + 1, k + 1), place(i, k + 1)])
    extra = []
    for end, k in zip(ends, (0, len(rings) - 1)):
        if not end:
            continue
        c = len(verts) + len(extra)
        extra.append(np.mean(rings[k], axis=0))
        for i in range(count):
            j = (i + 1) % count
            face = [k * count + j, k * count + i, c] if k == 0 else [k * count + i, k * count + j, c]
            faces.append(face)
            spot = [place(i + 1, k), place(i, k), place(i + 0.5, k)]
            tex.append(spot if k == 0 else [spot[1], spot[0], spot[2]])
    if extra:
        verts = np.concatenate([verts, np.array(extra)])
    return outward(Part(name, verts, faces, tex, material))


# --- eyes ------------------------------------------------------------------------------------------------------------

IRIS_ANGLE = math.asin(IRIS / 12.35)
IRIS_SHARE = 0.32  # the iris's radius in the eye's picture


def eyeball(side, eye):
    """One eye looking along +Z. The clear front stands off the ball; the iris is painted, with its depth in the normal map."""
    angles = np.concatenate([np.linspace(0, IRIS_ANGLE * 1.12, 9)[1:], np.linspace(IRIS_ANGLE * 1.12, math.radians(80), 8)[1:], np.linspace(math.radians(80), math.pi, 6)[1:-1]])
    cols = 40
    phi = np.linspace(0, 2 * math.pi, cols, endpoint=False)
    share = lambda a: np.interp(a, [0, IRIS_ANGLE, math.pi], [0, IRIS_SHARE, 0.499])  # noqa: E731
    d = np.array([(math.sin(a) * math.cos(p), math.sin(a) * math.sin(p), math.cos(a)) for a in angles for p in phi])
    d = np.concatenate([[(0, 0, 1)], d, [(0, 0, -1)]])
    verts = d * globe(d)[:, None]
    place = lambda a, i: (0.5 + share(a) * math.cos(2 * math.pi * i / cols), 0.5 + share(a) * math.sin(2 * math.pi * i / cols))  # noqa: E731
    faces, tex = [], []
    last = len(verts) - 1
    for i in range(cols):
        j = (i + 1) % cols
        faces.append([0, 1 + i, 1 + j])
        tex.append([(0.5, 0.5), place(angles[0], i), place(angles[0], i + 1)])
        for k in range(len(angles) - 1):
            a, b = 1 + k * cols, 1 + (k + 1) * cols
            faces.append([a + i, b + i, b + j, a + j])
            tex.append([place(angles[k], i), place(angles[k + 1], i), place(angles[k + 1], i + 1), place(angles[k], i + 1)])
        a = 1 + (len(angles) - 1) * cols
        faces.append([a + i, last, a + j])
        tex.append([place(angles[-1], i), place(math.pi, i + 0.5), place(angles[-1], i + 1)])
    return outward(Part("eye", verts + np.array(eye) * (side, 1, 1), faces, tex, "eye"))


def _blob(centre, size, material, cols=16, rows=9, turn=0.0):
    rings = []
    for k in range(rows):
        a = math.pi * (k + 0.5) / rows
        p = 2 * math.pi * np.arange(cols) / cols
        q = np.stack([np.sin(a) * np.cos(p), np.sin(a) * np.sin(p), np.full(cols, math.cos(a))], axis=1) * size
        c, s = math.cos(turn), math.sin(turn)
        rings.append(np.stack([q[:, 0] * c + q[:, 2] * s, q[:, 1], q[:, 2] * c - q[:, 0] * s], axis=1) + centre)
    return tube(rings, (0, 0, 1, 1), material, "corner")


def eye_corners(side, eye, lids):
    """What fills the corners of the opening, where the round eye does not reach: the pink flesh by the nose, and the lining outside."""
    x0, y0 = lids.xs[0], lids.up[0]
    x1, y1 = lids.xs[-1], lids.up[-1]
    parts = [
        _blob((x0 + 2.0, y0 - 0.1, 3.2), (2.5, 2.3, 2.6), "corner"),
        _blob((x0 + 4.6, y0 - 0.2, 2.2), (2.7, 4.2, 3.9), "corner"),
        _blob((x1 - 2.0, y1 - 0.4, 0.5), (2.9, 3.6, 3.4), "corner"),
    ]
    for p in parts:
        p.verts = (p.verts + eye) * (side, 1, 1)
        outward(p)
    return join("corners", parts)


# --- inside the mouth --------------------------------------------------------------------------------------------------

# the mouth's picture: teeth on the left half, gums at the top right, tongue at the bottom right
TEETH_BOX, GUM_BOX, TONGUE_BOX = (0.0, 0.0, 0.5, 1.0), (0.5, 0.5, 1.0, 1.0), (0.5, 0.0, 1.0, 0.5)

# from the middle outwards: width, crown height, depth, how pointed, and how square its section is (Wheeler's average crowns, mm)
UPPER = [(8.5, 10.4, 6.4, 0.0, 3.2), (6.6, 9.2, 5.6, 0.04, 2.9), (7.6, 10.0, 7.4, 0.6, 2.3), (7.0, 8.4, 8.6, 0.42, 2.5), (6.8, 8.0, 8.6, 0.32, 2.5), (10.0, 7.4, 10.4, 0.12, 3.4), (9.2, 7.0, 10.2, 0.12, 3.4)]
LOWER = [(5.3, 8.8, 5.4, 0.0, 3.0), (5.9, 9.2, 5.8, 0.03, 2.9), (6.9, 10.2, 7.2, 0.55, 2.3), (7.0, 8.6, 7.6, 0.42, 2.4), (7.0, 8.0, 8.0, 0.3, 2.6), (10.8, 7.4, 10.2, 0.12, 3.4), (10.2, 7.0, 10.0, 0.12, 3.4)]


def _arch(front, half, depth):
    x = np.linspace(0, half * 1.02, 400)
    z = front - depth * (x / half) ** 2.6
    s = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(z)))])

    def at(d):
        a = abs(d)
        px, pz = np.interp(a, s, x), np.interp(a, s, z)
        slope = -depth * 2.6 / half * (px / half) ** 1.6
        n = np.array([-slope, 0, 1.0]) / math.hypot(slope, 1)
        if d < 0:
            px, n[0] = -px, -n[0]
        return np.array([px, 0, pz]), n

    return at


def teeth(upper, width=1.0, seed=3):
    """One jaw's teeth and gum. The upper front teeth cover the edges of the lower ones a little, as a normal bite does."""
    rng = np.random.default_rng(seed + upper)
    spec = UPPER if upper else LOWER
    front, edge = (17.4, MOUTH - 2.0) if upper else (14.6, MOUTH - 0.6)
    at = _arch(front, 29.6 * width if upper else 27.4 * width, 38.0 if upper else 36.0)
    up = -1.0 if upper else 1.0  # from gum to biting edge
    crowns, s = [], 0.05
    cols = 12
    for k, (w, h, deep, point, square) in enumerate(spec):
        w *= width
        middle = s + w / 2
        s += w * 0.985
        rise = (0.0, 0.7, 0.1, 0.5, 0.7, 0.9, 1.1)[k] if upper else (0.2, 0.1, -0.2, 0.3, 0.7, 1.0, 1.2)[k]
        for side in (1, -1):
            p, n = at(side * middle)
            turn = rng.normal(0, 0.035)
            n = np.array([n[0] * math.cos(turn) + n[2] * math.sin(turn), 0, n[2] * math.cos(turn) - n[0] * math.sin(turn)])
            along = np.cross((0.0, 1.0, 0.0), n) * side  # away from the middle
            lift = edge - up * (rise + rng.normal(0, 0.12))
            rings = []
            a = 2 * math.pi * np.arange(cols) / cols
            c, q = np.cos(a), np.sin(a)
            c, q = np.sign(c) * np.abs(c) ** (2 / square), np.sign(q) * np.abs(q) ** (2 / square)
            # t: 0 above the gum line, 1 at the biting edge
            for t, wide, thick in ((-0.22, 0.70, 0.74), (0.0, 0.79, 0.86), (0.2, 0.89, 0.97), (0.45, 0.97, 0.94), (0.7, 1.0, 0.78), (0.9, 0.985, 0.56), (0.975, 0.93, 0.42), (1.0, 0.80, 0.26)):
                molar = k > 2
                if molar:
                    thick = min(1.0, thick + 0.38 * max(0, t))
                y = h * (t - 1)
                body = np.array([lift + up * y] * cols)
                # points: cusps drop away from the middle; front teeth have rounded outer corners
                tip = max(0.0, t - 0.6) / 0.4
                body -= up * tip * (point * 2.6 * np.abs(c) ** 1.4 + (0.55 * np.clip(c, 0, 1) ** 3 if not molar else 0) + (0.9 * (1 - np.abs(q)) if molar else 0))
                lean = -0.9 * (1 - t) if not molar else 0  # roots of the front teeth lie back
                pos = p + np.outer(c * w / 2 * wide * 0.985, along) + np.outer((q - 1) * deep / 2 * thick + (1 - thick) * -0.6 + lean * 0 , n)
                pos[:, 1] = body
                rings.append(pos)
            u0, v0, u1, v1 = TEETH_BOX
            crowns.append(tube(rings, (u0, v0, u1, v1), "mouth", "tooth", (False, True)))
    # the gum: a rounded band the crowns stand in, rising between them
    bounds = np.cumsum([0] + [t[0] * width * 0.985 for t in spec])
    middles = (bounds[1:] + bounds[:-1]) / 2
    rings = []
    length = bounds[-1] - 1.5
    for d in np.linspace(-length, length, 57):
        p, n = at(d)
        k = min(int(np.searchsorted(bounds, abs(d), side="right") - 1), len(spec) - 1)
        w, h, deep = spec[k][0] * width, spec[k][1], spec[k][2]
        between = min(1.0, abs(abs(d) - middles[k]) / (w / 2)) ** 2.2
        end = min(1.0, (length - abs(d)) / 5 + 0.3)
        a = 2 * math.pi * np.arange(12) / 12
        root = edge - up * h
        body = np.stack([np.cos(a), np.sin(a)], axis=1)
        y = root - up * 4.2 + up * np.where(body[:, 1] > 0, body[:, 1] * (5.0 + 2.2 * between), body[:, 1] * 5) * end
        out = (body[:, 0] * (deep / 2 + 0.6) * end * (1 - 0.18 * np.clip(body[:, 1], 0, 1))) - deep / 2 * 0.98
        q = p + np.outer(out, n)
        q[:, 1] = y
        rings.append(q)
    gum = tube(rings, GUM_BOX, "mouth", "gum")
    return join("upper teeth" if upper else "lower teeth", crowns + [gum])


def tongue():
    """The tongue at rest, its tip behind the lower front teeth. `along` (0 root, 1 tip) is kept for tongueOut."""
    rows, cols = 20, 18
    rings, along = [], []
    path = Cubic([0, 0.3, 0.6, 0.85, 1.0], np.array([[-34, -97], [-24, -80], [-8, -75.5], [4, -76.8], [9.2, -78.6]]))
    for k in range(rows):
        t = k / (rows - 1)
        z, y = path(np.array(t))
        half = float(np.interp(t, [0, 0.35, 0.7, 0.88, 0.96, 1], [15, 19, 16.5, 12.6, 8, 2.4]))
        thick = float(np.interp(t, [0, 0.35, 0.7, 0.88, 0.96, 1], [9, 8, 5.6, 3.6, 2.3, 0.7]))
        a = 2 * math.pi * np.arange(cols) / cols
        c, s = np.cos(a), np.sin(a)
        x = half * np.sign(c) * np.abs(c) ** 0.85
        groove = -1.3 * bell(x, 3.0) * (s > 0) * smoothstep(1, 0.8, t)
        rings.append(np.stack([x, y + thick * s * np.where(s > 0, 0.8, 1.0) + groove, np.full(cols, float(z))], axis=1))
        along += [t] * cols
    part = tube(rings, TONGUE_BOX, "mouth", "tongue")
    part.along = np.array(along + [0.0, 1.0])
    return part
