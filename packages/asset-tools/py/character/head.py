# SPDX-License-Identifier: GPL-3.0-or-later
"""The head: an anatomical field sculpted in code, meshed with a layout made for animating a face.

Everything here is in millimetres with the origin midway between the eyeball centres; +Y up, +Z forward, and the
character's left at +X. The numbers are standard adult facial measurements, and the face settings move them.

Topology: a grid that wraps the head, denser at the front, with three patches cut out of it. Each eye is a set of
loops running from the grid to the lid edge, which rolls in against the eyeball. The mouth is a set of loops running
from the grid over the lip border to the closed lip line, then back into a mouth cavity."""

import math

import numpy as np

from . import geometry as g
from . import sdf
from . import skull

EYE_RADIUS = 12.0
CORNEA = 13.2  # how far the front of the cornea is from the eyeball's centre
LID_INNER = 13.5  # the back of the lid: clear of the cornea, so a closing lid never cuts the eye
LID_EDGE = 1.15
MOUTH_LINE = -68.0
HEAD_V = 0.22  # the head takes the skin atlas above this
CAVITY_U = 0.24
EAR_BOX = (0.25, 0.0, 0.47, 0.21)

FACE = {
    "width": 1.0, "jawWidth": 1.0, "jawAngle": 1.0, "chinWidth": 1.0, "chinForward": 0.0, "cheekbones": 1.0, "cheekFullness": 1.0,
    "browRidge": 1.0, "noseWidth": 1.0, "noseLength": 1.0, "noseProjection": 1.0, "noseBridge": 1.0, "mouthWidth": 1.0,
    "lipFullness": 1.0, "eyeSpacing": 63.0, "eyeOpen": 1.0, "eyeTilt": 2.0, "neck": 1.0, "asymmetry": 1.0,
}


def face_settings(overrides):
    out = dict(FACE)
    out.update(overrides or {})
    return out


def _adjust(f):
    """The face settings, as changes to the cross-sections before they are lofted."""

    def move(y, pts):
        x, z = pts[:, 0].copy(), pts[:, 1].copy()
        front = g.smoothstep(-40, 0, z)
        low = g.smoothstep(-40, -85, np.array(float(y)))
        chin = g.smoothstep(-80, -100, np.array(float(y)))
        x *= f["width"] * (1 + (f["jawWidth"] - 1) * float(low)) * (1 + (f["chinWidth"] - 1) * float(chin) * front)
        z += f["chinForward"] * float(chin) * front
        if -40 <= y <= 0:
            x *= 1 + (f["cheekbones"] - 1) * 0.5
        if -68 <= y <= -22:
            x *= 1 + (f["cheekFullness"] - 1) * 0.5
        if 8 <= y <= 30:
            z += (f["browRidge"] - 1) * 3.5 * g.smoothstep(-20, 5, z)
        return np.stack([x, z], axis=1)

    return move


def field(f):
    """The head and neck as a signed distance field: the lofted head, then the nose, the folds and the neck."""
    s = sdf.Sculpt()
    el, cone, chain = sdf.ellipsoid, sdf.cone, sdf.chain
    nw, np_, nl = f["noseWidth"], f["noseProjection"], f["noseLength"]
    s.add(skull.loft(_adjust(f)), 0.01)
    # neck
    n = f["neck"]
    s.add(chain([(0, -40, -84), (0, -112, -68), (0, -215, -76)], [50 * n, 57 * n, 61 * n]), 14)
    s.add(cone((32 * n, -66, -92), (13, -196, -36), 12 * n, 11 * n), 12)  # the muscle from behind the ear to the breastbone
    s.add(el((0, -143, -19 - 6 * (1 - n)), (9, 14, 8)), 13)  # larynx
    # nose: bridge, tip, wings, the post between the nostrils
    tip_y = -31 - 30 * (nl - 1)
    tip_z = 25 + 14 * np_
    base_y = tip_y - 11
    s.add(chain([(0, 7, 11.5), (0, -9, 16.5 + 12 * (f["noseBridge"] - 1)), (0, tip_y + 6, tip_z - 6)], [6.2, 7.6, 7.4], squash=((1, 0, 0), 0.85)), 7)
    s.add(el((0, tip_y, tip_z - 1.8), (10.6 * nw, 7.8, 9.2)), 7)
    s.add(cone((5, -4, 8), (11 * nw, tip_y - 4, tip_z - 17), 4.0, 7.0), 9)
    s.add(el((10.6 * nw, tip_y - 5.8, tip_z - 12.6), (7.4 * nw, 6.0, 9.2)), 6.5)
    s.add(cone((0, tip_y - 6, tip_z - 3), (0, base_y - 1.5, tip_z - 13), 3.6, 3.6), 3)
    s.cut(el((6.2 * nw, base_y - 1.2, tip_z - 9), (3.2 * nw, 3.0, 5.6)), 2.0)
    s.cut(chain([(15 * nw, tip_y, tip_z - 13), (19 * nw, tip_y - 8, tip_z - 15), (15.5 * nw, base_y - 3, tip_z - 14)], [0.2, 0.7, 0.2]), 2.6)
    # the groove under the nose
    s.cut(chain([(0, base_y - 5, 32.5), (0, -59, 33.5)], [0.5, 0.9]), 3.0)
    base = s.__call__

    def mirrored(p):
        q = p.copy()
        q[:, 0] = np.abs(q[:, 0])
        return base(q)

    return mirrored


def _columns():
    """Angles round the head, mirrored; fine at the front where the face is."""
    half = []
    for start, stop, count in ((0, 26, 13), (26, 58, 11), (58, 108, 9), (108, 180, 6)):
        half += list(np.linspace(start, stop, count + 1)[:-1])
    half.append(180.0)
    full = [-a for a in reversed(half[1:-1])] + half  # one column at 180, none at -180
    return np.radians(np.array(full))


def _rows():
    """Each row is a ray: (height of its origin on the head's axis, tilt up or down in degrees)."""
    rows = []
    for y, tilt in ((-206, 0), (-194, 0), (-182, 0), (-170, 0), (-158, -4), (-142, -12), (-122, -24), (-101, -38), (-85, -47)):
        rows.append((y, tilt))
    rows += [(-70, t) for t in np.linspace(-43, -2.2, 17)]
    rows += [(y, 0) for y in np.arange(-70, 30.1, 3.0)]
    rows += [(34, 0), (39, 0)]
    rows += [(40, t) for t in np.linspace(5, 82, 13)]
    return rows


class Mesh:
    def __init__(self):
        self.verts, self.faces, self.uvs, self.attr = [], [], [], []

    def add(self, position, **attr):
        self.verts.append(np.asarray(position, float))
        self.attr.append(attr)
        return len(self.verts) - 1


def _eye_outline(f):
    """The lid edge of a left eye, relative to the eyeball's centre, as functions of u (inner corner 0, outer 1)."""
    tilt, open_ = f["eyeTilt"], f["eyeOpen"]

    def base(u):
        return -0.8 + tilt * u

    def upper(u):
        u = np.clip(u, 0, 1)
        return base(u) + 4.1 * open_ * (u**0.8 * (1 - u) ** 0.95) / 0.2948

    def lower(u):
        u = np.clip(u, 0, 1)
        return base(u) - 4.8 * open_ * (u**1.15 * (1 - u) ** 0.85) / 0.2497

    def across(u):
        return -14.3 + 29.3 * u

    return across, upper, lower


def margin_point(f, u, y):
    """A point of the lid edge: on the lid's sphere over the eye, held forward at the two corners."""
    across, _, _ = _eye_outline(f)
    x = across(u)
    deep = np.sqrt(np.maximum(LID_INNER**2 - x**2 - y**2, 0.0))
    floor = 7.6 * (1 - u) + 5.0 * u
    return np.stack([x, y, np.maximum(deep, floor)], axis=-1)


def _eye_rings(f, boundary, ex, front):
    """Loops from the grid's cut-out (`boundary`, left eye, head coordinates) down to the lid edge and round it."""
    across, upper, lower = _eye_outline(f)
    n = len(boundary)
    local = boundary - np.array([ex, 0, 0])
    centre = np.array([0.4, 0.4])
    want = np.arctan2(local[:, 1] - centre[1], local[:, 0] - centre[0])
    # the lid edge sampled all the way round, anticlockwise from the outer corner
    u_up = np.linspace(1, 0, 200)
    u_low = np.linspace(0, 1, 200)[1:-1]
    us = np.concatenate([u_up, u_low])
    ys = np.concatenate([upper(u_up), lower(u_low)])
    top = np.concatenate([np.ones(200, bool), np.zeros(198, bool)])
    angle = np.arctan2(ys - centre[1], across(us) - centre[0])
    order = np.argsort(angle)
    table = np.concatenate([angle[order] - 2 * math.pi, angle[order], angle[order] + 2 * math.pi])
    u_of = np.interp(want, table, np.tile(us[order], 3))
    is_top = np.interp(want, table, np.tile(top[order].astype(float), 3)) >= 0.5
    # one vertex exactly on each corner
    for target, value in ((math.atan2(upper(1.0) - centre[1], across(1) - centre[0]), 1.0), (math.atan2(upper(0.0) - centre[1], across(0) - centre[0]), 0.0)):
        nearest = int(np.argmin(np.abs(np.angle(np.exp(1j * (want - target))))))
        u_of[nearest] = value
    y_of = np.where(is_top, upper(u_of), lower(u_of))
    edge = margin_point(f, u_of, y_of)
    outward = edge / np.linalg.norm(edge, axis=1, keepdims=True)
    lip = edge + outward * LID_EDGE

    rings = []  # (positions, lid weight, kind)
    for t, weight_up, weight_low in ((0.19, 0.0, 0.0), (0.37, 0.06, 0.02), (0.53, 0.22, 0.12), (0.67, 0.5, 0.3), (0.79, 0.74, 0.55), (0.89, 0.92, 0.8), (0.955, 1.0, 0.95), (1.0, 1.0, 1.0)):
        p = local * (1 - t) + lip * t
        # on the sculpted surface near the grid, easing off it towards the lid edge
        k = t * t * (3 - 2 * t)
        p[:, 2] = front(p[:, 0] + ex, p[:, 1]) + (lip[:, 2] - front(lip[:, 0] + ex, lip[:, 1])) * k
        bulge = math.sin(math.pi * t)
        # the hollow under the brow, the fold of the upper lid and the slight one under the eye
        p[:, 2] += np.where(is_top, -1.5 * bulge - 3.0 * math.exp(-(((t - 0.6) / 0.085) ** 2)) + 0.9 * math.exp(-(((t - 0.83) / 0.1) ** 2)), 0.3 * bulge - 0.7 * math.exp(-(((t - 0.55) / 0.12) ** 2)))
        p[:, 1] += np.where(is_top, 1.1 * math.exp(-(((t - 0.64) / 0.08) ** 2)), 0)
        # never inside the eye: the lid lies on a sphere over it
        need = (LID_INNER + LID_EDGE * min(1.0, t * 1.15)) ** 2 - p[:, 0] ** 2 - p[:, 1] ** 2
        over = np.where(need > 0, np.sqrt(np.maximum(need, 0)), -1e3)
        blend = 1.6
        h = np.maximum(blend - np.abs(p[:, 2] - over), 0) / blend
        p[:, 2] = np.where(need > 0, np.maximum(p[:, 2], over) + h * h * blend * 0.25 * (t < 0.9), p[:, 2])
        rings.append((p, np.where(is_top, weight_up, weight_low), "skin"))
    rings.append((edge + outward * 0.35, np.ones(n), "waterline"))
    under = edge.copy()
    under[:, 1] += np.where(is_top, 2.6, -2.6) * np.sin(math.pi * u_of) ** 0.5
    # hugging the ball towards the corners, clear of the cornea in the middle
    under = under / np.linalg.norm(under, axis=1, keepdims=True) * (EYE_RADIUS + 0.1 + (LID_INNER - EYE_RADIUS - 0.35) * np.sin(math.pi * u_of)[:, None] ** 0.6)
    rings.append((under, np.ones(n), "waterline"))
    offset = np.array([ex, 0, 0])
    return [(p + offset, w, kind) for p, w, kind in rings], u_of, is_top


def lip_curves(f):
    """The closed lip line and the outer borders of the two lips, for u from -1 (right corner) to 1 (left corner)."""
    half = 26.5 * f["mouthWidth"]
    full = f["lipFullness"]

    def seam(u):
        a = np.abs(u)
        y = MOUTH_LINE - 0.45 * np.exp(-((u / 0.16) ** 2)) + 0.4 * np.exp(-(((a - 0.3) / 0.16) ** 2)) - 0.35 * a**6
        z = 24.6 - 12.0 * a**2.1
        return np.stack([u * half, y, z], axis=-1)

    def upper(u):
        a = np.abs(u)
        height = 6.3 * full * (1 - a**2.3) * (1 + 0.14 * np.exp(-(((a - 0.23) / 0.11) ** 2)) - 0.15 * np.exp(-((u / 0.08) ** 2)))
        p = seam(u)
        p[..., 1] += height
        p[..., 2] += 1.9 * (1 - a**2)
        return p

    def lower(u):
        a = np.abs(u)
        p = seam(u)
        p[..., 1] -= 9.4 * full * np.clip(1 - a**2.5, 0, 1) ** 0.9
        p[..., 2] += 1.0 * (1 - a**2)
        return p

    return seam, upper, lower


def _mouth_rings(f, boundary, upper_arc, u_of, front):
    """Loops from the grid's cut-out over the lips to the closed lip line, then into the mouth."""
    seam, upper, lower = lip_curves(f)
    full = f["lipFullness"]
    border = np.where(upper_arc[:, None], upper(u_of), lower(u_of))
    line = seam(u_of)
    corner = np.abs(u_of) ** 6
    round_ = np.clip(1 - np.abs(u_of) ** 3, 0, 1)
    rings = []  # (positions, fraction of the way to the lip border, vermilion, inside)
    x = border[:, 0]
    for t in (0.3, 0.56, 0.77, 0.91, 1.0):
        p = boundary * (1 - t) + border * t
        k = t * t * (3 - 2 * t)
        p[:, 2] = front(p[:, 0], p[:, 1]) + (border[:, 2] - front(border[:, 0], border[:, 1])) * k
        mid = math.sin(math.pi * t)
        ridge = 0.55 * np.exp(-(((np.abs(x) - 5.2) / 2.0) ** 2)) - 0.9 * np.exp(-((x / 3.2) ** 2))
        groove = -2.4 * math.exp(-(((t - 0.62) / 0.24) ** 2)) * np.clip(1 - np.abs(x) / (30 * f["mouthWidth"]), 0, 1)
        p[:, 2] += np.where(upper_arc, ridge * min(1.0, mid + 0.25 * t) + 0.5 * mid * round_, groove + 0.4 * mid)
        if t == 1.0:
            p[:, 2] += 0.35 * round_
        rings.append((p, t, 1.0 if t == 1.0 else 0.0, 0.0))
    for t in (0.13, 0.3, 0.52, 0.74, 0.9, 1.0):
        p = border * (1 - t) + line * t
        bulge = np.where(upper_arc, 1.5, 2.4) * full * math.sin(math.pi * min(1.0, t * 0.93) ** 0.85)
        p[:, 2] += bulge * round_
        rings.append((p, 1.0, 1.0, 0.0))
    side = np.where(upper_arc, 1.0, -1.0)
    # inwards: the wet side of the lips, past the teeth, and round to the back of the mouth
    for back, rise, wide, depth in ((2.4, 0.7, 0.995, 0.2), (4.6, 4.5, 1.04, 0.45), (8.5, 10.0, 1.12, 0.65), (19.0, 13.5, 1.2, 0.85), (33.0, 12.0, 1.0, 0.95), (44.0, 5.0, 0.55, 1.0)):
        p = line.copy()
        p[:, 2] -= back
        p[:, 1] += side * rise * np.clip(1 - corner * 0.75, 0, 1)
        p[:, 0] *= wide
        rings.append((p, 1.0, 0.0, depth))
    return rings


def build(f, seed=1):
    """The head mesh with, per vertex, what each part of it is (for skin painting, face shapes and weights)."""
    shape = field(f)
    columns, rows = _columns(), _rows()
    nc, nr = len(columns), len(rows)
    axis_z = -68.0
    theta = np.tile(columns, nr)
    oy = np.repeat([r[0] for r in rows], nc)
    tilt = np.radians(np.repeat([r[1] for r in rows], nc))
    origins = np.stack([np.zeros(nc * nr), oy, np.full(nc * nr, axis_z)], axis=1)
    directions = np.stack([np.sin(theta) * np.cos(tilt), np.sin(tilt), np.cos(theta) * np.cos(tilt)], axis=1)
    points = sdf.cast(shape, origins, directions, 190.0)

    grid = np.arange(nc * nr).reshape(nr, nc)
    quads = [[grid[j, i], grid[j, (i + 1) % nc], grid[j + 1, (i + 1) % nc], grid[j + 1, i]] for j in range(nr - 1) for i in range(nc)]
    pairs = sdf.neighbours(quads, nc * nr)
    fixed = np.zeros(nc * nr, bool)
    fixed[grid[0]] = True
    fixed[grid[-1]] = True
    centre_column = np.abs(theta) < 1e-6
    for _ in range(7):
        moved = sdf.smooth(points, pairs, 1, 0.45, hold=fixed)
        normal = sdf.gradient(shape, points)
        step = moved - points
        step -= normal * np.sum(step * normal, axis=1, keepdims=True)
        points = sdf.project(shape, points + step, 3)
        points[centre_column, 0] = 0

    def front(x, y):
        """How far forward the sculpted surface is at (x, y)."""
        o = np.stack([x, y, np.full(len(x), -30.0)], axis=1)
        return sdf.cast(shape, o, np.tile([0.0, 0.0, 1.0], (len(x), 1)), 90.0)[:, 2]

    # --- the three cut-outs, chosen by where the grid's vertices landed ---
    def column_at(x, row):
        xs = points[grid[row], 0]
        front = np.nonzero(np.abs(columns) < math.radians(100))[0]
        return int(front[np.argmin(np.abs(xs[front] - x))])

    def row_at(y, col):
        return int(np.argmin(np.abs(points[grid[:, col], 1] - y) + 1e3 * (np.arange(nr) < 9)))

    ex = f["eyeSpacing"] / 2
    zero = int(np.argmin(np.abs(columns)))
    eye_row = row_at(0, zero)
    inner, outer = column_at(ex - 21.5, eye_row), column_at(ex + 23.5, eye_row)
    col_mid = column_at(ex, eye_row)
    low, high = row_at(-18.5, col_mid), row_at(14.5, col_mid)
    mirror = lambda c: 2 * zero - c  # noqa: E731
    eye_blocks = {1: (inner, outer, low, high), -1: (mirror(outer), mirror(inner), low, high)}
    mouth_row = row_at(MOUTH_LINE, zero)
    half_cols = column_at(34.5 * f["mouthWidth"], mouth_row) - zero
    top = row_at(-51.5, zero)
    mouth_block = (zero - half_cols, zero + half_cols, mouth_row - (top - mouth_row), top)

    removed = np.zeros((nr - 1, nc), bool)
    for c0, c1, r0, r1 in list(eye_blocks.values()) + [mouth_block]:
        removed[r0:r1, c0:c1] = True

    mesh = Mesh()
    for index in range(nc * nr):
        mesh.add(points[index], region="skin")
    vmin, vmax = HEAD_V, 1.0

    def uv(col, row):
        # by index, so the dense front of the grid gets the most of the texture
        return np.array([col / nc, vmin + (vmax - vmin) * row / nr])

    for j in range(nr - 1):
        for i in range(nc):
            if removed[j, i]:
                continue
            face = [grid[j, i], grid[j, (i + 1) % nc], grid[j + 1, (i + 1) % nc], grid[j + 1, i]]
            mesh.faces.append([int(v) for v in face])
            mesh.uvs.append(np.array([uv(i, j), uv(i + 1, j), uv(i + 1, j + 1), uv(i, j + 1)]))
    pole_at = sdf.cast(shape, np.array([[0.0, 40.0, -80.0]]), np.array([[0.0, 1.0, 0.0]]), 190.0)[0]
    pole = mesh.add(pole_at, region="skin")
    for i in range(nc):
        mesh.faces.append([int(grid[-1, i]), int(grid[-1, (i + 1) % nc]), pole])
        mesh.uvs.append(np.array([uv(i, nr - 1), uv(i + 1, nr - 1), uv(i + 0.5, nr)]))

    def perimeter(block):
        c0, c1, r0, r1 = block
        cells = [(c, r0) for c in range(c0, c1)] + [(c1, r) for r in range(r0, r1)] + [(c, r1) for c in range(c1, c0, -1)] + [(c0, r) for r in range(r1, r0, -1)]
        return [int(grid[r, c]) for c, r in cells], cells

    def projected_uv(block, p):
        """Where a point of a patch falls in the grid's texture space, by its x and y."""
        c0, c1, r0, r1 = block
        xs = points[grid[(r0 + r1) // 2, c0 : c1 + 1], 0].copy()
        ys = points[grid[r0 : r1 + 1, (c0 + c1) // 2], 1].copy()
        xs[0], xs[-1] = points[grid[r0:r1 + 1, c0], 0].mean(), points[grid[r0:r1 + 1, c1], 0].mean()
        col = np.interp(p[:, 0], np.maximum.accumulate(xs), np.arange(c0, c1 + 1))
        row = np.interp(p[:, 1], np.maximum.accumulate(ys), np.arange(r0, r1 + 1))
        return np.stack([col / nc, vmin + (vmax - vmin) * row / nr], axis=1)

    def stitch(first, first_uv, rings, flip):
        loop, loop_uv = first, first_uv
        n = len(first)
        for ids, ring_uv in rings:
            for i in range(n):
                j = (i + 1) % n
                face = [loop[i], loop[j], ids[j], ids[i]]
                coords = [loop_uv[i], loop_uv[j], ring_uv[j], ring_uv[i]]
                if flip:
                    face, coords = face[::-1], coords[::-1]
                mesh.faces.append(face)
                mesh.uvs.append(np.array(coords))
            loop, loop_uv = ids, ring_uv
        return loop, loop_uv

    # --- eyes: build the left one, mirror it for the right ---
    lids = {}
    for side, block in eye_blocks.items():
        ids, cells = perimeter(block)
        boundary = points[ids].copy()
        mirrored = boundary.copy()
        mirrored[:, 0] *= side
        rings, u_of, is_top = _eye_rings(f, mirrored, ex, front)
        first_uv = np.array([uv(c, r) for c, r in cells])
        # the block as seen on the left, for texture coordinates
        left = eye_blocks[1]
        made = []
        centre = np.array([ex, 0.4, 0])
        for k, (p, weight, kind) in enumerate(rings):
            flat = p.copy()
            if kind == "waterline":
                flat = rings[7][0] + (centre - rings[7][0]) * (0.1 if k == 8 else 0.18)
            coords = projected_uv(left, flat)
            world = p.copy()
            world[:, 0] *= side
            if side < 0:
                c0, c1, _, _ = left
                coords[:, 0] = 1 - coords[:, 0] + (2 * zero - nc) / nc
            ring_ids = [
                mesh.add(world[i], region="lid" if kind == "skin" else "waterline", lid=float(weight[i]), top=bool(is_top[i]), u=float(u_of[i]), side=side, ring=k)
                for i in range(len(ids))
            ]
            made.append((ring_ids, coords))
        stitch(ids, first_uv, made, flip=False)
        lids[side] = {"margin": made[7][0], "u": u_of, "top": is_top}

    # --- mouth ---
    ids, cells = perimeter(mouth_block)
    n = len(ids)
    boundary = points[ids].copy()
    c0, c1, r0, r1 = mouth_block
    corner_row = mouth_row
    right_corner = next(i for i, (c, r) in enumerate(cells) if c == c0 and r == corner_row)
    left_corner = next(i for i, (c, r) in enumerate(cells) if c == c1 and r == corner_row)
    u_of, upper_arc = np.zeros(n), np.zeros(n, bool)
    for start, stop, top_side in ((left_corner, right_corner, True), (right_corner, left_corner, False)):
        arc = [start]
        while arc[-1] != stop:
            arc.append((arc[-1] + 1) % n)
        # even steps along the lip line, a little closer towards the corners
        steps = np.linspace(0, 1, len(arc))
        steps = 0.72 * steps + 0.28 * (1 - np.cos(math.pi * steps)) / 2
        values = 1 - 2 * steps if top_side else 2 * steps - 1
        for i, u in zip(arc, values):
            u_of[i] = u
            if i not in (start, stop):
                upper_arc[i] = top_side
    upper_arc[left_corner], upper_arc[right_corner] = True, False
    rings = _mouth_rings(f, boundary, upper_arc, u_of, front)
    first_uv = np.array([uv(c, r) for c, r in cells])
    made, inner = [], []
    for k, (p, t, vermilion, depth) in enumerate(rings):
        if depth == 0:
            coords = projected_uv(mouth_block, p)
        else:
            coords = np.stack([np.arange(n) / n * CAVITY_U, np.full(n, depth * (HEAD_V - 0.03))], axis=1)
        ring_ids = [
            mesh.add(p[i], region="mouth" if depth else ("lip" if vermilion else "muzzle"), upper=bool(upper_arc[i]), u=float(u_of[i]),
                     t=float(t), depth=float(depth), ring=k)
            for i in range(n)
        ]
        (inner if depth else made).append((ring_ids, coords))
    end_loop, end_uv = stitch(ids, first_uv, made, flip=False)
    # the cavity has its own place in the texture
    start_uv = np.stack([np.arange(n) / n * CAVITY_U, np.zeros(n)], axis=1)
    cavity_start = len(mesh.faces)
    end_loop, end_uv = stitch(end_loop, start_uv, inner, flip=False)
    back = mesh.add(np.mean([mesh.verts[i] for i in end_loop], axis=0) + (0, 0, -3), region="mouth", depth=1.0, upper=False, u=0.0, t=1.0, ring=99)
    for i in range(n):
        j = (i + 1) % n
        mesh.faces.append([end_loop[i], end_loop[j], back])
        mesh.uvs.append(np.array([end_uv[i], end_uv[j], (end_uv[i] + end_uv[j]) / 2]))

    verts = np.array(mesh.verts)
    # the cut-outs' borders leave faint creases: relax the skin around each patch, leaving lids and lips as built
    loose = np.zeros(len(verts), bool)
    for i, a in enumerate(mesh.attr):
        x, y, z = verts[i]
        if a["region"] == "skin":
            near_eye = math.hypot(abs(x) - ex, y * 1.25) < 33 and z > -20
            near_mouth = abs(x) < 46 and abs(y - MOUTH_LINE) < 28 and y < -50 and z > -10
            loose[i] = near_eye or near_mouth
        elif a["region"] == "lid":
            loose[i] = a["ring"] <= 3
        elif a["region"] == "muzzle":
            loose[i] = a["ring"] <= 1
    verts = sdf.smooth(verts, sdf.neighbours(mesh.faces, len(verts)), 6, 0.5, hold=~loose)
    # nobody's face is exactly symmetrical
    if f["asymmetry"]:
        coarse = np.stack([g.value_noise(verts / 46.0, seed + s) - 0.5 for s in (31, 32, 33)], axis=1)
        keep = np.array([a["region"] not in ("lid", "waterline", "mouth") for a in mesh.attr])
        near_eye = np.minimum(np.linalg.norm(verts - (ex, 0, 13), axis=1), np.linalg.norm(verts - (-ex, 0, 13), axis=1))
        verts[keep] += coarse[keep] * (3.4 * f["asymmetry"]) * g.smoothstep(18, 34, near_eye[keep])[:, None]
    cavity = np.zeros(len(mesh.faces), bool)
    cavity[cavity_start:] = True
    info = {"ex": ex, "lids": lids, "nc": nc, "nr": nr, "pole": pole, "cavity": cavity, "boundary": [grid[0, i] for i in range(nc)]}
    return verts, mesh.faces, mesh.uvs, mesh.attr, info
