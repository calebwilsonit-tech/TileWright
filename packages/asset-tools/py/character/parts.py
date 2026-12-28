# SPDX-License-Identifier: GPL-3.0-or-later
"""The pieces of a face that are not skin: eyeballs, teeth, gums, tongue and ears. Millimetres, head space."""

import math

import numpy as np

from . import geometry as g
from . import head
from . import sdf


def _grid_faces(rows, cols, wrap=True, base=0):
    """Quads of a rows x cols vertex grid; `wrap` closes the columns."""
    faces = []
    for j in range(rows - 1):
        for i in range(cols if wrap else cols - 1):
            a, b = base + j * cols + i, base + j * cols + (i + 1) % cols
            faces.append([a, b, b + cols, a + cols])
    return faces


def _grid_uvs(rows, cols, box, wrap=True):
    u0, v0, u1, v1 = box
    out = []
    span = cols if wrap else cols - 1
    for j in range(rows - 1):
        for i in range(span):
            corners = ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))
            out.append(np.array([(u0 + (u1 - u0) * c / span, v0 + (v1 - v0) * r / (rows - 1)) for c, r in corners]))
    return out


def _outward(part):
    """Turn every face the same way, out of the solid."""
    centre = part.verts.mean(axis=0)
    volume = 0.0
    for f in part.faces:
        p = part.verts[f] - centre
        for i in range(1, len(f) - 1):
            volume += float(np.dot(p[0], np.cross(p[i], p[i + 1])))
    if volume < 0:
        part.faces = [f[::-1] for f in part.faces]
        part.uvs = [u[::-1] for u in part.uvs]
    return part


def join(name, parts):
    verts, faces, uvs, kinds, offset = [], [], [], [], 0
    for p in parts:
        verts.append(p.verts)
        faces += [[v + offset for v in f] for f in p.faces]
        uvs += p.uvs
        kinds.append(getattr(p, "kind", np.zeros(len(p.verts), int)))
        offset += len(p.verts)
    out = g.Part(name, np.concatenate(verts), faces, uvs)
    out.kind = np.concatenate(kinds)
    return out


# --- eyes -----------------------------------------------------------------------------------------------------------

IRIS_ANGLE = math.asin(5.9 / head.EYE_RADIUS)
IRIS_UV = 0.3  # the iris's radius in the eye texture, so that it gets most of the texels


def eyeball(side, ex):
    """One eye looking along +Z, with the cornea standing off the front."""
    alphas = np.concatenate([np.linspace(0, IRIS_ANGLE, 7)[1:], np.linspace(IRIS_ANGLE, math.radians(75), 7)[1:], np.linspace(math.radians(75), math.pi, 7)[1:-1]])
    cols = 40
    phi = np.linspace(0, 2 * math.pi, cols, endpoint=False)

    def radius(alpha):
        cornea = 5.4 * np.cos(alpha) + np.sqrt(np.maximum(7.8**2 - (5.4 * np.sin(alpha)) ** 2, 0))
        return np.where(alpha < math.radians(34), sdf.smin(-cornea, np.full_like(cornea, -head.EYE_RADIUS), 0.35) * -1, head.EYE_RADIUS)

    def spread(alpha):
        return np.interp(alpha, [0, IRIS_ANGLE, math.pi], [0, IRIS_UV, 0.5])

    verts, uvs, faces = [], [], []
    verts.append((0, 0, head.CORNEA))
    for a in alphas:
        r = float(radius(np.array(a)))
        for p in phi:
            verts.append((r * math.sin(a) * math.cos(p), r * math.sin(a) * math.sin(p), r * math.cos(a)))
    back = len(verts)
    verts.append((0, 0, -head.EYE_RADIUS))

    def uv(a, p):
        s = float(spread(a))
        return (0.5 + s * math.cos(p), 0.5 + s * math.sin(p))

    step = 2 * math.pi / cols
    for i in range(cols):
        j = (i + 1) % cols
        faces.append([0, 1 + i, 1 + j])
        uvs.append(np.array([(0.5, 0.5), uv(alphas[0], i * step), uv(alphas[0], (i + 1) * step)]))
    for k in range(len(alphas) - 1):
        a, b = 1 + k * cols, 1 + (k + 1) * cols
        for i in range(cols):
            j = (i + 1) % cols
            faces.append([a + i, b + i, b + j, a + j])
            uvs.append(np.array([uv(alphas[k], i * step), uv(alphas[k + 1], i * step), uv(alphas[k + 1], (i + 1) * step), uv(alphas[k], (i + 1) * step)]))
    last = 1 + (len(alphas) - 1) * cols
    for i in range(cols):
        j = (i + 1) % cols
        faces.append([last + i, back, last + j])
        uvs.append(np.array([uv(alphas[-1], i * step), uv(math.pi, (i + 0.5) * step), uv(alphas[-1], (i + 1) * step)]))
    part = g.Part("eye", np.array(verts) + (side * ex, 0, 0), faces, uvs)
    part.side = side
    return _outward(part)


# --- mouth ----------------------------------------------------------------------------------------------------------

# mouth texture: teeth in the left half, gums top right, tongue bottom right
TOOTH_BOX = (0.0, 0.0, 0.5, 1.0)
GUM_BOX = (0.5, 0.5, 1.0, 1.0)
TONGUE_BOX = (0.5, 0.0, 1.0, 0.5)

# width, height, depth, tip taper, roundness for each tooth out from the middle
UPPER_TEETH = ((8.4, 10.0, 3.4, 0.0, 6), (6.6, 8.8, 3.2, 0.0, 5), (7.6, 9.8, 6.0, 0.75, 3), (7.0, 8.0, 7.5, 0.35, 3), (6.8, 7.4, 8.0, 0.2, 3), (9.8, 6.8, 9.5, 0.0, 4), (9.0, 6.4, 9.0, 0.0, 4))
LOWER_TEETH = ((5.4, 8.6, 3.0, 0.0, 6), (6.0, 8.8, 3.2, 0.0, 5), (6.8, 9.4, 5.5, 0.7, 3), (7.0, 8.0, 7.0, 0.3, 3), (7.0, 7.4, 7.8, 0.2, 3), (10.2, 6.6, 9.0, 0.0, 4), (9.6, 6.2, 8.8, 0.0, 4))


def arch(front, half=29.0, depth=34.0):
    """The dental arch: a point and the outward direction at distance `s` from the middle (signed)."""
    xs = np.linspace(0, half * 1.05, 200)
    zs = front - depth * (xs / half) ** 2.2
    length = np.concatenate([[0], np.cumsum(np.hypot(np.diff(xs), np.diff(zs)))])

    def at(s):
        a = abs(s)
        x = float(np.interp(a, length, xs))
        z = float(np.interp(a, length, zs))
        dz = -depth * 2.2 / half * (x / half) ** 1.2
        n = np.array([-dz, 0.0, 1.0])
        n /= np.linalg.norm(n)
        if s < 0:
            x, n[0] = -x, -n[0]
        return np.array([x, 0.0, z]), n

    return at


def _tooth(spec, origin, out, up, box=TOOTH_BOX):
    """A rounded block: `origin` is where it meets the gum, `up` points from gum to biting edge."""
    width, height, depth, taper, round_ = spec
    along = np.cross(out, (0.0, 1.0, 0.0))
    along /= np.linalg.norm(along)
    cols, rows = 12, 7
    verts = []
    for j in range(rows):
        v = j / (rows - 1)  # 0 under the gum, 1 the biting edge
        h = -1.8 + (height + 1.8) * min(v / 0.86, 1.0) if v <= 0.86 else height
        cap = 0.0 if v <= 0.86 else (v - 0.86) / 0.14
        swell = 0.86 + 0.14 * math.sin(math.pi * min(v, 0.8) / 1.6 + 0.2)
        for i in range(cols):
            a = 2 * math.pi * i / cols
            c, s = math.cos(a), math.sin(a)
            cx = math.copysign(abs(c) ** (2 / round_), c)
            cz = math.copysign(abs(s) ** (2 / round_), s)
            shrink = math.cos(cap * math.pi / 2 * 0.86)
            narrow = 1 - taper * max(0.0, v - 0.45) * 1.1
            tip = -taper * 1.6 * (abs(cx) ** 1.2) * cap if taper else 0.0
            p = origin + along * (cx * width / 2 * 0.96 * swell * shrink * narrow) + out * (cz * depth / 2 * swell * shrink * (1 - 0.35 * v * (1 - taper))) + up * (h + tip)
            verts.append(p)
    faces = _grid_faces(rows, cols)
    top = len(verts) - cols
    faces.append([top + i for i in range(cols)])
    u0, v0, u1, v1 = box
    uvs = _grid_uvs(rows, cols, box)
    uvs.append(np.array([(u0 + (u1 - u0) * i / cols, v1) for i in range(cols)]))
    # which way round depends on `up`
    if np.dot(np.cross(along, out), up) > 0:
        faces = [f[::-1] for f in faces]
        uvs = [u[::-1] for u in uvs]
    return g.Part("tooth", np.array(verts), faces, uvs)


def _gum(at, y, half_length, deep, tall, box):
    cols, rows = 14, 33
    verts = []
    for j in range(rows):
        s = -half_length + 2 * half_length * j / (rows - 1)
        p, n = at(s)
        end = min(1.0, (half_length - abs(s)) / 6 + 0.25)
        for i in range(cols):
            a = 2 * math.pi * i / cols
            scallop = 1 + 0.1 * math.cos(s / 7.6 * 2 * math.pi)
            verts.append(p + np.array([0, y, 0]) + n * (math.cos(a) * deep / 2 * end) + np.array([0, math.sin(a) * tall / 2 * end * scallop, 0]))
    faces = _grid_faces(rows, cols)
    uvs = _grid_uvs(rows, cols, box)
    faces += [[i for i in range(cols)][::-1], [(rows - 1) * cols + i for i in range(cols)]]
    u0, v0, u1, v1 = box
    for reverse in (True, False):
        ring = [(u0 + (u1 - u0) * i / cols, v0 if reverse else v1) for i in range(cols)]
        uvs.append(np.array(ring[::-1] if reverse else ring))
    return _outward(g.Part("gum", np.array(verts), faces, uvs))


def teeth(upper, width=1.0):
    """(teeth, gum) of one jaw."""
    spec = UPPER_TEETH if upper else LOWER_TEETH
    at = arch(19.0 if upper else 16.6, 28.5 * width, 34.0)
    edge = head.MOUTH_LINE - 2.4 if upper else head.MOUTH_LINE - 0.6
    gum_y = edge + (10.2 if upper else -9.0)
    crowns = []
    s = 0.0
    for number, tooth in enumerate(spec):
        column = min(3, max(0, number - 1) // 1) if number else 0
        box = (TOOTH_BOX[2] / 4 * column, 0.0, TOOTH_BOX[2] / 4 * (column + 1), 1.0)
        middle = s + tooth[0] / 2 * width
        s += tooth[0] * width * 0.985
        for side in (1, -1):
            p, n = at(side * middle)
            height = tooth[1]
            origin = np.array([p[0], edge + height if upper else edge - height, p[2]]) - n * 0.3
            crowns.append(_tooth(tooth, origin, n, np.array([0.0, -1.0 if upper else 1.0, 0.0]), box))
    gum = _gum(at, gum_y, s - 1, 7.5, 6.5, GUM_BOX)
    return join("teeth", crowns), gum


def tongue():
    rows, cols = 18, 20
    verts = []
    for j in range(rows):
        t = j / (rows - 1)  # 0 at the root, 1 at the tip
        z = -34 + 45 * t
        half = 17.5 * math.sin(math.pi * min(0.97, 0.3 + 0.7 * t)) ** 0.5 if t > 0.3 else 15.5 + 2 * t / 0.3
        thick = 5.4 * (1 - 0.62 * t**3)
        y = head.MOUTH_LINE - 9.5 + 2.6 * math.sin(math.pi * min(t, 0.8)) - 1.5 * t**3
        round_ = 1.0 if t < 0.999 else 0.12
        for i in range(cols):
            a = 2 * math.pi * i / cols
            c, s = math.cos(a), math.sin(a)
            x = half * math.copysign(abs(c) ** 0.8, c) * round_
            groove = -1.1 * math.exp(-((x / 2.6) ** 2)) if s > 0 else 0.0
            verts.append((x, y + (thick * s + groove * (1 - t * 0.5)) * round_, z))
    faces = _grid_faces(rows, cols)
    uvs = _grid_uvs(rows, cols, TONGUE_BOX)
    faces += [[i for i in range(cols)][::-1], [(rows - 1) * cols + i for i in range(cols)]]
    u0, v0, u1, v1 = TONGUE_BOX
    for first in (True, False):
        ring = [(u0 + (u1 - u0) * i / cols, v0 if first else v1) for i in range(cols)]
        uvs.append(np.array(ring[::-1] if first else ring))
    return _outward(g.Part("tongue", np.array(verts), faces, uvs))


# --- ears -----------------------------------------------------------------------------------------------------------


def ear(side, shape, box, size=1.0, flare=1.0):
    """A left or right ear standing on the head `shape`, its texture in `box`."""
    cols = 40
    phi = np.linspace(0, 2 * math.pi, cols, endpoint=False)  # 0 = back, 90 = up, 180 = front, 270 = down
    # front faces from the floor of the bowl to the rim, then round the edge and back to the head
    rings = [0.14, 0.3, 0.42, 0.5, 0.58, 0.66, 0.73, 0.8, 0.86, 0.92, 0.975, 1.0, 0.97, 0.86, 0.68, 0.5]
    behind = 11

    def outline(p):
        c, s = math.cos(p), math.sin(p)
        a = 16.5 * c * (1.0 if c > 0 else 0.82)
        b = 31.0 * s
        if s > 0:
            a *= 1.0 + 0.1 * s if c > 0 else 1.0
        else:
            a *= 1.0 - 0.27 * s * s  # the lobe is narrower than the top
        return np.array([a, b])

    def bump(x, at, width):
        return math.exp(-(((x - at) / width) ** 2))

    def angle_weight(p, at, width):
        d = math.atan2(math.sin(p - at), math.cos(p - at))
        return math.exp(-((d / width) ** 2))

    verts = []
    centre = np.array([-1.5, -5.0])  # the canal sits forward and low
    for k, r in enumerate(rings):
        for p in phi:
            rim = outline(p)
            ab = centre + (rim - centre) * r
            upper = angle_weight(p, math.radians(75), 1.5)
            lobe = angle_weight(p, math.radians(268), 0.7)
            front = angle_weight(p, math.pi, 0.55)
            back = angle_weight(p, 0.2, 1.3)
            if k <= behind:
                h = -5.0 * bump(r, 0.0, 0.42)  # the bowl
                h += (3.6 * bump(r, 0.6, 0.085) * max(upper, back)) * (1 - front) * (1 - lobe)  # inner ridge
                h += -1.6 * bump(r, 0.75, 0.07) * upper  # the groove inside the rim
                h += (4.4 if r < 0.99 else 3.0) * bump(r, 0.93, 0.095) * (1 - lobe) * (1 - 0.6 * front)  # rim
                h += 5.2 * bump(r, 0.46, 0.14) * front  # the flap before the canal
                h += 2.8 * bump(r, 0.52, 0.13) * angle_weight(p, math.radians(285), 0.45)
                h += 1.4 * lobe * r
            else:
                h = (-1.5, -5.0, -9.0, -12.0)[k - behind - 1]
            a, b = ab * size
            verts.append((a, b, h * size, r, k))
    verts = np.array(verts)
    a, b, h = verts[:, 0], verts[:, 1], verts[:, 2]
    # stand it on the head: tipped back, the front edge on the skin and the rear edge standing out
    tilt = math.radians(11)
    y = -20.0 + b * math.cos(tilt) - a * math.sin(tilt) * 0.2
    z = -93.0 - a * math.cos(tilt) - b * math.sin(tilt)
    origins = np.stack([np.zeros_like(y), y, z], axis=1)
    skin = sdf.cast(shape, origins, np.tile([1.0, 0.0, 0.0], (len(y), 1)), 110.0)[:, 0]
    skin = np.maximum(skin, 55.0)
    root = float(np.median(skin))
    out = np.clip((a + 8) / 24, 0, 1)
    stand = 3.0 + 13.0 * flare * out**1.2
    base = skin * (1 - out**0.5) + root * out**0.5
    x = base + stand + h
    last = verts[:, 4] >= len(rings) - 1
    x[last] = skin[last] - 2.5
    points = np.stack([side * x, y, z], axis=1)

    floor_point = points[:cols].mean(axis=0) - np.array([side * 1.2, 0, 0])
    points = np.vstack([points, floor_point])
    floor_index = len(points) - 1
    faces = _grid_faces(len(rings), cols)
    uvs = []
    u0, v0, u1, v1 = box
    du, dv = u1 - u0, v1 - v0

    def uv(k, i):
        # flat, as seen from the side; the back of the ear wraps round the outside
        p = 2 * math.pi * i / cols
        radius = (rings[k] * 0.72) if k <= behind else (1.0 - 0.72 * rings[k]) * 0.3 + 0.72
        radius = min(radius, 1.0)
        return (u0 + du * (0.5 - 0.49 * radius * math.cos(p)), v0 + dv * (0.5 + 0.49 * radius * math.sin(p)))

    for k in range(len(rings) - 1):
        for i in range(cols):
            uvs.append(np.array([uv(k, i), uv(k, i + 1), uv(k + 1, i + 1), uv(k + 1, i)]))
    for i in range(cols):
        j = (i + 1) % cols
        faces.append([floor_index, j, i])
        uvs.append(np.array([(u0 + du * 0.5, v0 + dv * 0.5), uv(0, i + 1), uv(0, i)]))
    # seen from outside, the left ear's rings run anticlockwise when its faces go the other way
    if side > 0:
        faces = [f[::-1] for f in faces]
        uvs = [u[::-1] for u in uvs]
    part = g.Part("ear", points, faces, uvs)
    part.depth = np.concatenate([np.clip(-h / 5, 0, 1), [1.0]])
    return part
