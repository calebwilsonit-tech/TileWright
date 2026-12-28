# SPDX-License-Identifier: GPL-3.0-or-later
"""The clothed body: a jacket open over a crew-neck shirt, belted jeans, laced boots, and bare hands. Each piece is
shaped in code to fit the skeleton, given folds, cut open where a garment is open, reduced to its triangle budget,
unwrapped and weighted. Millimetres, floor origin."""

import math

import bpy
import numpy as np

from . import geometry as g
from . import sdf
from . import skeleton as sk

S = lambda a, b, x: g.smoothstep(a, b, x)  # noqa: E731


def reduce(verts, faces, triangles):
    """Blender's decimate modifier, down to about `triangles`."""
    mesh = bpy.data.meshes.new("reduce")
    mesh.from_pydata([tuple(v) for v in verts], [], [list(map(int, f)) for f in faces])
    obj = bpy.data.objects.new("reduce", mesh)
    bpy.context.scene.collection.objects.link(obj)
    modifier = obj.modifiers.new("d", "DECIMATE")
    now = sum(len(f) - 2 for f in faces)
    modifier.ratio = min(1.0, triangles / max(now, 1))
    modifier.use_collapse_triangulate = True
    done = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    out_verts = np.array([tuple(v.co) for v in done.vertices])
    out_faces = [list(p.vertices) for p in done.polygons]
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(mesh)
    bpy.data.meshes.remove(done)
    return out_verts, out_faces


def outline_field(rows, centre_z=-5.0):
    """A torso: superellipse cross-sections given at heights (y, half width, front z, back z, squareness)."""
    r = np.array(rows, float)
    ys = r[:, 0]

    def field(p):
        a, front, back, n = (np.interp(p[:, 1], ys, r[:, i]) for i in (1, 2, 3, 4))
        dz = p[:, 2] - centre_z
        depth = np.where(dz >= 0, front - centre_z, centre_z - back)
        norm = ((np.abs(p[:, 0]) / a) ** n + (np.abs(dz) / depth) ** n) ** (1 / n)
        value = (norm - 1) * np.minimum(a, depth)
        return np.maximum(np.maximum(value, p[:, 1] - ys[-1]), ys[0] - p[:, 1])

    return field


def _boundary(faces):
    """Edges used by one face only, keeping that face's direction."""
    edges = {}
    for f in faces:
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            edges.setdefault((min(a, b), max(a, b)), []).append((a, b))
    return [e[0] for e in edges.values() if len(e) == 1]


def _cut(verts, faces, removed, settle):
    """Drop what `removed(points)` names, then slide the ragged edge onto the true line with `settle(point)`."""
    gone = removed(verts)
    faces = [f for f in faces if not all(gone[v] for v in f)]
    ids = sorted({v for e in _boundary(faces) for v in e})
    verts = verts.copy()
    if ids:
        verts[ids] = settle(verts[ids])
    used = np.zeros(len(verts), bool)
    for f in faces:
        used[f] = True
    index = np.cumsum(used) - 1
    faces = [[int(index[v]) for v in f] for f in faces]
    verts = verts[used]
    # even the edge out along itself
    edges = _boundary(faces)
    if edges:
        pairs = np.array([[a, b] for a, b in edges] + [[b, a] for a, b in edges])
        hold = np.ones(len(verts), bool)
        hold[pairs[:, 0]] = False
        verts = sdf.smooth(verts, pairs, 4, 0.5, hold=hold)
    return verts, faces


def _rim(verts, faces, depth):
    """Turn every open edge inwards, so a garment shows a hem with some thickness instead of a paper edge."""
    edges = _boundary(faces)
    if not edges:
        return verts, faces
    normals = g.vertex_normals(verts, faces)
    ids = sorted({v for e in edges for v in e})
    new = {v: len(verts) + i for i, v in enumerate(ids)}
    verts = np.vstack([verts, verts[ids] - normals[ids] * depth])
    faces = faces + [[b, a, new[a], new[b]] for a, b in edges]
    return verts, faces


def _fold(verts, faces, centre, axis, reach, spread, waves, depth, seed):
    """Creases bunched round a joint: ridges across `axis`, fading over `reach` along it."""
    d = verts - centre
    along = d @ axis
    away = np.linalg.norm(d - np.outer(along, axis), axis=1)
    near = np.exp(-((along / reach) ** 2)) * np.exp(-((away / spread) ** 4))
    if not near.any():
        return verts
    warp = g.value_noise(verts / 38.0, seed) * 4.0 + g.value_noise(verts / 17.0, seed + 1) * 1.6
    ridge = np.sin(along / waves * 2 * math.pi + warp * 2.0)
    ridge = np.sign(ridge) * np.abs(ridge) ** 0.7
    return verts + g.vertex_normals(verts, faces) * (near * ridge * depth)[:, None]


def _wrap_uv(part, box, angle, along):
    """Cylinder unwrap into `box`, from per-vertex angle (in turns) and height (0..1)."""
    u0, v0, u1, v1 = box
    uvs = []
    for f in part.faces:
        a = angle[f].copy()
        if a.max() - a.min() > 0.5:
            a[a < 0.5] += 1
        uvs.append(np.stack([u0 + (u1 - u0) * a, v0 + (v1 - v0) * np.clip(along[f], 0, 1)], axis=1))
    return uvs


class Body:
    def __init__(self, skeleton, seed=1, polygons=1.0):
        self.sk, self.seed, self.polygons = skeleton, seed, float(polygons)

    def lighter(self, verts, faces, floor):
        """Fold a finished piece down to the style's share of triangles."""
        if self.polygons >= 1:
            return verts, faces
        now = sum(len(f) - 2 for f in faces)
        return reduce(verts, faces, max(floor, int(now * self.polygons)))

    # --- shared measures of a point against the arms ---------------------------------------------------------------

    def arm_coords(self, points, side):
        """(distance along the arm from the shoulder, distance from its axis, turn round it) for one side."""
        arm = self.sk.arm[side]
        sh, el, wr = arm["shoulder"], arm["elbow"], arm["wrist"]
        best_s, best_d, best_a = None, None, None
        for start, end, offset in ((sh, el, 0.0), (el, wr, np.linalg.norm(el - sh))):
            axis = (end - start) / np.linalg.norm(end - start)
            d = points - start
            along = d @ axis
            length = np.linalg.norm(end - start)
            clamped = np.clip(along, -60 if offset == 0 else 0, length + (90 if offset else 0))
            radial = d - np.outer(clamped, axis)
            distance = np.linalg.norm(radial, axis=1)
            front = np.array([0.0, 0.0, 1.0]) - axis * axis[2]
            front /= np.linalg.norm(front)
            other = np.cross(axis, front)
            turn = (np.arctan2(radial @ other, radial @ front) / (2 * math.pi)) % 1.0
            s = offset + along
            if best_d is None:
                best_s, best_d, best_a = s, distance, turn
            else:
                pick = distance < best_d
                best_s, best_d, best_a = np.where(pick, s, best_s), np.where(pick, distance, best_d), np.where(pick, turn, best_a)
        return best_s, best_d, best_a

    def armness(self, points, side):
        """0 on the trunk, 1 on the sleeve, blending over the shoulder."""
        arm = self.sk.arm[side]
        sign = 1 if side == "left" else -1
        s, d, _ = self.arm_coords(points, side)
        axis = arm["elbow"] - arm["shoulder"]
        axis = axis / np.linalg.norm(axis)
        past = (points - arm["shoulder"]) @ axis
        return S(-55, 70, past) * S(108, 72, d) * S(100, 170, points[:, 0] * sign / self.sk.build)

    # --- the jacket, shirt and collar --------------------------------------------------------------------------------

    def torso_rows(self, shrink=0.0):
        k, w = self.sk.scale, self.sk.build
        rows = ((930, 180, 116, -127, 2.4), (1000, 170, 111, -121, 2.4), (1095, 155, 98, -108, 2.4), (1200, 168, 114, -118, 2.5),
                (1300, 184, 122, -127, 2.6), (1370, 192, 112, -124, 2.6), (1405, 184, 94, -115, 2.4),
                (1440, 164, 74, -103, 2.2), (1470, 126, 62, -92, 2.0), (1494, 98, 56, -86, 2.0), (1513, 80, 52, -83, 2.0), (1528, 72, 48, -80, 2.0))
        return [(y * k, (a - shrink) * w, f - shrink, b + shrink, n) for y, a, f, b, n in rows]

    def neck_hole(self, points, radius):
        return (np.hypot(points[:, 0], (points[:, 2] + 8) * 1.05) < radius) & (points[:, 1] > 1420 * self.sk.scale)

    def jacket(self, triangles=13000):
        k, w = self.sk.scale, self.sk.build
        field = sdf.Sculpt().add(outline_field(self.torso_rows()), 0.01)
        cuffs = {}
        for side, sign in (("left", 1), ("right", -1)):
            arm = self.sk.arm[side]
            sh, el, wr = arm["shoulder"], arm["elbow"], arm["wrist"]
            end = wr + (el - wr) / np.linalg.norm(el - wr) * 6
            points = [sh + (-sign * 40, -4, 0), sh + (el - sh) * 0.25 + (0, 0, 0), sh + (el - sh) * 0.62, el, el + (wr - el) * 0.35, end]
            radii = [52 * w, 57 * w, 50 * w, 45 * w, 45 * w, 36 * w]
            field.add(sdf.chain(points, radii), 30)
            cuffs[side] = end
        lo, hi = np.array([-520 * k, 915 * k, -175]), np.array([520 * k, 1545 * k, 165])
        verts, quads = sdf.surface_nets(field, lo, hi, 6.5)
        faces = [list(map(int, q)) for q in quads]
        verts = sdf.smooth(verts, sdf.neighbours(faces, len(verts)), 4, 0.5)
        for i, side in enumerate(("left", "right")):
            arm = self.sk.arm[side]
            el, wr, sh = arm["elbow"], arm["wrist"], arm["shoulder"]
            fore = (wr - el) / np.linalg.norm(wr - el)
            upper = (el - sh) / np.linalg.norm(el - sh)
            bend = (fore + upper) / np.linalg.norm(fore + upper)
            verts = _fold(verts, faces, el, bend, 70, 85, 34, 3.6, self.seed + 40 + i)
            verts = _fold(verts, faces, wr - fore * 55, fore, 40, 70, 24, 2.4, self.seed + 42 + i)
            verts = _fold(verts, faces, sh + (sh * 0 + (-(1 if i == 0 else -1) * 30, -75, 10)), upper, 55, 70, 42, 1.8, self.seed + 44 + i)
        verts = _fold(verts, faces, np.array([0, 1060 * k, 0]), np.array([0, 1.0, 0]), 75, 240, 52, 3.2, self.seed + 46)
        verts += g.vertex_normals(verts, faces) * ((g.value_noise(verts / 70.0, self.seed + 47) - 0.5) * 2.2)[:, None]

        hem = 948 * k
        opening_y = np.array([940, 1150, 1290, 1380, 1450, 1540]) * k
        opening_x = np.array([27, 33, 46, 64, 80, 92]) * w

        def beyond_cuff(p, side):
            arm = self.sk.arm[side]
            fore = (arm["wrist"] - arm["elbow"]) / np.linalg.norm(arm["wrist"] - arm["elbow"])
            past = (p - cuffs[side]) @ fore
            sign = 1 if side == "left" else -1
            return past, fore, (p[:, 0] * sign > 200 * w)

        def removed(p):
            out = p[:, 1] < hem
            for side in ("left", "right"):
                past, _, mine = beyond_cuff(p, side)
                out |= mine & (past > 0)
            out |= self.neck_hole(p, 72)
            out |= (p[:, 2] > 25) & (np.abs(p[:, 0]) < np.interp(p[:, 1], opening_y, opening_x))
            return out

        def settle(p):
            q = p.copy()
            on_sleeve = np.zeros(len(p), bool)
            for side in ("left", "right"):
                past, fore, mine = beyond_cuff(p, side)
                m = mine & (past > -16)
                q[m] -= np.outer(past[m], fore)
                on_sleeve |= m
            m = ~on_sleeve & (q[:, 1] < hem + 12)
            q[m, 1] = hem
            radial = np.hypot(q[:, 0], (q[:, 2] + 8) * 1.05)
            m = (radial < 84) & (q[:, 1] > 1420 * k)
            scale = 72 / np.maximum(radial[m], 1)
            q[m, 0] *= scale
            q[m, 2] = (q[m, 2] + 8) * scale - 8
            edge = np.interp(q[:, 1], opening_y, opening_x)
            m = (q[:, 2] > 20) & (np.abs(np.abs(q[:, 0]) - edge) < 14) & ~on_sleeve
            q[m, 0] = np.copysign(edge[m], q[m, 0])
            return q

        verts, faces = reduce(verts, faces, triangles)
        verts, faces = _cut(verts, faces, removed, settle)
        verts, faces = _rim(verts, faces, 6.0)
        verts, faces = self.lighter(verts, faces, 1100)
        part = g.Part("jacket", verts, faces, [np.zeros((len(f), 2)) for f in faces])
        self._unwrap_upper(part, hem, 1535 * k)
        part.weights = self.upper_weights(verts)
        return part

    def _unwrap_upper(self, part, bottom, top):
        """Trunk and each sleeve as their own cylinders."""
        v = part.verts
        arms = {side: self.arm_coords(v, side) for side in ("left", "right")}
        armness = {side: self.armness(v, side) for side in ("left", "right")}
        trunk_angle = (np.arctan2(v[:, 0], v[:, 2] + 5) / (2 * math.pi) + 0.5) % 1.0
        trunk_along = (v[:, 1] - bottom) / (top - bottom)
        length = sk.UPPER_ARM + sk.FOREARM
        region = []
        for f in part.faces:
            a = {s: armness[s][f].mean() for s in armness}
            side = max(a, key=a.get)
            region.append(side if a[side] > 0.5 else "trunk")
        boxes = {"trunk": (0.0, 0.0, 0.97, 0.6), "left": (0.0, 0.62, 0.47, 1.0), "right": (0.5, 0.62, 0.97, 1.0)}
        uvs = []
        for f, name in zip(part.faces, region):
            if name == "trunk":
                angle, along = trunk_angle, trunk_along
            else:
                s, _, turn = arms[name]
                angle, along = (turn + 0.5) % 1.0, (s + 70) / (length + 80)
            one = g.Part("x", v, [f], [np.zeros((len(f), 2))])
            uvs.append(_wrap_uv(one, boxes[name], angle, along)[0])
        part.uvs = uvs

    def shirt(self, triangles=2800):
        k = self.sk.scale
        field = outline_field(self.torso_rows(11.0))
        verts, quads = sdf.surface_nets(field, np.array([-240 * self.sk.build, 940 * k, -40]), np.array([240 * self.sk.build, 1545 * k, 150]), 7.0)
        faces = [list(map(int, q)) for q in quads]
        verts = sdf.smooth(verts, sdf.neighbours(faces, len(verts)), 4, 0.5)
        verts = _fold(verts, faces, np.array([0, 1070 * k, 90]), np.array([0, 1.0, 0]), 90, 200, 46, 2.4, self.seed + 60)
        verts, faces = reduce(verts, faces, triangles * 2)
        low = 975 * k

        def removed(p):
            return (p[:, 1] < low) | (p[:, 2] < -5) | (np.abs(p[:, 0]) > 130 * self.sk.build) | self.neck_hole(p, 66)

        def settle(p):
            q = p.copy()
            radial = np.hypot(q[:, 0], (q[:, 2] + 8) * 1.05)
            m = (radial < 80) & (q[:, 1] > 1420 * k)
            scale = 66 / np.maximum(radial[m], 1)
            q[m, 0] *= scale
            q[m, 2] = (q[m, 2] + 8) * scale - 8
            q[q[:, 1] < low + 10, 1] = low
            return q

        verts, faces = _cut(verts, faces, removed, settle)
        verts, faces = self.lighter(verts, faces, 260)
        part = g.Part("shirt", verts, faces, [np.zeros((len(f), 2)) for f in faces])
        u = verts[:, 0] / (270 * self.sk.build) + 0.5
        v = (verts[:, 1] - low) / (1545 * k - low)
        part.uvs = [np.stack([u[f], v[f] * 0.9], axis=1) for f in faces]
        part.weights = self.upper_weights(verts)
        return part

    def collar(self):
        """A turned-down collar standing round the neck, open at the front."""
        cols, k = max(22, int(56 * min(1.0, self.polygons * 2.5))), self.sk.scale
        angles = np.linspace(math.radians(46), math.radians(314), cols)
        # up from the neckline, over the fold, down to the point: (out from the neck, up)
        profile = ((72, -12), (70, 8), (71, 24), (79, 29), (90, 20), (102, 2), (112, -14))
        layers = []
        for thick in (0.0, 4.5):
            rows = []
            for j, (radius, up) in enumerate(profile):
                row = []
                for a in angles:
                    front = max(0.0, math.cos(a)) ** 2
                    r = radius + thick + (14 * front if j >= 4 else 0)
                    y = (1511 - 40 * front) * k + up * (1 - 0.25 * front) - (thick if j >= 3 else 0) - (10 * front if j >= 5 else 0)
                    row.append((r * math.sin(a), y, -8 + r * math.cos(a) / 1.04))
                rows.append(row)
            layers.append(np.array(rows))
        rows = len(profile)
        verts = np.vstack([layers[0].reshape(-1, 3), layers[1].reshape(-1, 3)])
        faces, uvs = [], []
        for layer, flip in ((0, True), (1, False)):
            base = layer * rows * cols
            for j in range(rows - 1):
                for i in range(cols - 1):
                    f = [base + j * cols + i, base + j * cols + i + 1, base + (j + 1) * cols + i + 1, base + (j + 1) * cols + i]
                    uv = [(i / (cols - 1), (j + layer * rows) / (2 * rows)), ((i + 1) / (cols - 1), (j + layer * rows) / (2 * rows)),
                          ((i + 1) / (cols - 1), (j + 1 + layer * rows) / (2 * rows)), (i / (cols - 1), (j + 1 + layer * rows) / (2 * rows))]
                    if flip:
                        f, uv = f[::-1], uv[::-1]
                    faces.append(f)
                    uvs.append(np.array(uv))
        outer, inner = rows * cols, 0
        border = [i for i in range(cols)] + [j * cols + cols - 1 for j in range(1, rows)] + [(rows - 1) * cols + i for i in range(cols - 2, -1, -1)] + [j * cols for j in range(rows - 2, 0, -1)]
        for i in range(len(border)):
            a, b = border[i], border[(i + 1) % len(border)]
            faces.append([inner + a, inner + b, outer + b, outer + a])
            uvs.append(np.array([(0.01, 0.99), (0.02, 0.99), (0.02, 0.995), (0.01, 0.995)]))
        part = g.Part("collar", verts, faces, uvs)
        part.weights = self.upper_weights(verts)
        return part

    # --- legs ---------------------------------------------------------------------------------------------------------

    def jeans(self, tucked=0.0, triangles=9000):
        """`tucked`: they go into a boot that ends at this height."""
        k, w = self.sk.scale, self.sk.build
        rows = ((842, 44, 30, -46, 2.0), (862, 104, 62, -80, 2.1), (882, 142, 84, -104, 2.2), (905, 158, 92, -116, 2.3), (955, 160, 94, -114, 2.3), (1015, 150, 92, -100, 2.3))
        field = sdf.Sculpt().add(outline_field([(y * k, a * w, f, b, n) for y, a, f, b, n in rows]), 0.01)
        # the leg inside gives them thighs, knees and calves; cloth hangs a little straighter than that
        ease = lambda y: np.interp(y, [90, 250, 420, 520, 700, 900], [23, 17, 12, 13, 11, 9]) if not tucked else np.interp(y, [tucked, tucked + 60, 520, 900], [3, 12, 13, 9])  # noqa: E731
        for side in ("left", "right"):
            field.add(lambda p, side=side: np.maximum(self.flesh.leg[side](p) - ease(p[:, 1]), 58 - p[:, 1]), 16)
        verts, quads = sdf.surface_nets(field, np.array([-220 * w, 60 * k, -160]), np.array([220 * w, 1030 * k, 140]), 6.5)
        faces = [list(map(int, q)) for q in quads]
        verts = sdf.smooth(verts, sdf.neighbours(faces, len(verts)), 4, 0.5)
        for i, side in enumerate(("left", "right")):
            knee = self.sk.head[f"{side}LowerLeg"]
            ankle = self.sk.head[f"{side}Foot"]
            verts = _fold(verts, faces, knee, np.array([0, 1.0, 0]), 75, 90, 36, 3.2, self.seed + 70 + i)
            verts = _fold(verts, faces, ankle + (0, 75, 0), np.array([0, 1.0, 0]), 48, 80, 27, 4.0, self.seed + 72 + i)
            sign = 1 if i == 0 else -1
            slant = np.array([sign * 0.6, 0.8, 0.0])
            verts = _fold(verts, faces, np.array([sign * 60 * w, 890 * k, 50]), slant, 50, 90, 30, 3.0, self.seed + 74 + i)
        verts += g.vertex_normals(verts, faces) * ((g.value_noise(verts / 55.0, self.seed + 76) - 0.5) * 2.6)[:, None]
        top, bottom = 1008 * k, 108 * k

        def removed(p):
            return (p[:, 1] > top) | (p[:, 1] < bottom)

        def settle(p):
            q = p.copy()
            q[q[:, 1] > top - 14, 1] = top
            q[q[:, 1] < bottom + 14, 1] = bottom
            return q

        verts, faces = reduce(verts, faces, triangles)
        verts, faces = _cut(verts, faces, removed, settle)
        verts, faces = _rim(verts, faces, 5.0)
        verts, faces = self.lighter(verts, faces, 800)
        part = g.Part("jeans", verts, faces, [np.zeros((len(f), 2)) for f in faces])
        uvs = []
        for f in faces:
            side = 1 if verts[f, 0].mean() >= 0 else -1
            centre = side * 89 * w
            angle = (np.arctan2((verts[f, 0] - centre) * side, verts[f, 2]) / (2 * math.pi) + 0.5) % 1.0
            if angle.max() - angle.min() > 0.5:
                angle[angle < 0.5] += 1
            u0 = 0.0 if side > 0 else 0.5
            uvs.append(np.stack([u0 + 0.47 * angle, (verts[f, 1] - bottom + 10) / (top - bottom + 20)], axis=1))
        part.uvs = uvs
        part.weights = self.leg_weights(verts)
        return part

    def belt(self):
        """A leather band round the waist with a metal buckle."""
        k, w = self.sk.scale, self.sk.build
        cols = max(24, int(72 * min(1.0, self.polygons * 2.5)))
        angles = np.linspace(0, 2 * math.pi, cols, endpoint=False)
        y0 = 970 * k
        rows = ((0, -1.0), (0, 4.0), (8, 5.0), (30, 5.0), (38, 4.0), (38, -1.0))
        field = outline_field([(y * k, a * w, f, b, n) for y, a, f, b, n in ((940, 160, 94, -114, 2.3), (955, 160, 94, -114, 2.3), (1015, 150, 92, -100, 2.3))])
        verts = []
        for up, out in rows:
            y = y0 + up
            origin = np.tile((0.0, y, -5.0), (cols, 1))
            direction = np.stack([np.sin(angles), np.zeros(cols), np.cos(angles)], axis=1)
            on = sdf.cast(field, origin, direction, 320.0)
            verts.append(on + direction * out)
        verts = np.vstack(verts)
        faces, uvs = [], []
        for j in range(len(rows) - 1):
            for i in range(cols):
                n = (i + 1) % cols
                faces.append([j * cols + i, j * cols + n, (j + 1) * cols + n, (j + 1) * cols + i])
                uvs.append(np.array([(i / cols * 0.98, j / 5 * 0.5), ((i + 1) / cols * 0.98, j / 5 * 0.5), ((i + 1) / cols * 0.98, (j + 1) / 5 * 0.5), (i / cols * 0.98, (j + 1) / 5 * 0.5)]))
        # the buckle: a rectangular frame standing off the front
        front = verts[2 * cols][2] + 2
        cy = y0 + 19
        outer, inner = ((-31, -23), (31, -23), (31, 23), (-31, 23)), ((-21, -13), (21, -13), (21, 13), (-21, 13))
        start = len(verts)
        frame = [(x, cy + y, front) for x, y in outer] + [(x, cy + y, front + 7) for x, y in outer] + [(x, cy + y, front + 7) for x, y in inner] + [(x, cy + y, front) for x, y in inner]
        verts = np.vstack([verts, np.array(frame, float)])
        for ring in range(3):
            for i in range(4):
                n = (i + 1) % 4
                faces.append([start + ring * 4 + i, start + ring * 4 + n, start + (ring + 1) * 4 + n, start + (ring + 1) * 4 + i])
                uvs.append(np.array([(0.05, 0.75), (0.45, 0.75), (0.45, 0.95), (0.05, 0.95)]))
        part = g.Part("belt", verts, faces, uvs)
        part.metal = np.zeros(len(verts))
        part.metal[start:] = 1
        part.weights = self.leg_weights(verts)
        return part

    # --- boots ----------------------------------------------------------------------------------------------------------

    def boot(self, side, triangles=3200):
        k = self.sk.scale
        ankle = self.sk.head[f"{side}Foot"]
        centre = np.array([ankle[0] + (3 if side == "left" else -3), 0.0, ankle[2]])
        el, chain, cone = sdf.ellipsoid, sdf.chain, sdf.cone

        def sole(p):
            q = p - centre
            z = q[:, 2]
            half = np.interp(z, [-72, -55, -10, 40, 100, 160, 196], [20, 44, 40, 47, 55, 46, 20])
            flat = np.hypot(np.maximum(np.abs(q[:, 0]) - half + 16, 0), np.maximum(np.maximum(-52 - z, z - 172), 0) * 1.0) - 16
            rocker = 9 * S(110, 196, z)
            tall = np.maximum(q[:, 1] - (27 + rocker * 0.7), rocker - q[:, 1])
            return sdf.smax(np.maximum(flat, np.maximum(-76 - z, z - 196)), tall, 7)

        upper = sdf.Sculpt()
        upper.add(chain([centre + (0, 62, -30), centre + (0, 60, 35), centre + (0, 42, 105), centre + (0, 37, 150)], [47, 46, 40, 31]), 0.01)
        upper.add(cone(centre + (0, 50, -40), centre + (0, 40, 122), 42, 31), 24)
        upper.add(el(centre + (0, 50, -38), (45, 42, 42)), 20)
        upper.add(cone(centre + (0, 62, -18), centre + (0, 172, -12), 50, 53), 30)
        upper.add(cone(centre + (0, 120, 18), centre + (0, 66, 80), 27, 27), 18)  # the laced throat
        top = 168 * k

        def field(p):
            body = np.maximum(upper(p), 20 - p[:, 1])
            return np.minimum(body, sole(p))

        lo = centre + (-72, -4, -92)
        hi = centre + (72, 185, 212)
        verts, quads = sdf.surface_nets(field, lo, hi, 4.0)
        faces = [list(map(int, q)) for q in quads]
        verts = sdf.smooth(verts, sdf.neighbours(faces, len(verts)), 3, 0.45)
        verts, faces = reduce(verts, faces, triangles)

        def settle(p):
            q = p.copy()
            q[q[:, 1] > top - 10, 1] = top
            return q

        verts, faces = _cut(verts, faces, lambda p: p[:, 1] > top, settle)
        verts, faces = _rim(verts, faces, 5.0)
        verts, faces = self.lighter(verts, faces, 280)
        part = g.Part(f"boot_{side}", verts, faces, [np.zeros((len(f), 2)) for f in faces])
        rel = verts - centre
        normals = g.vertex_normals(verts, faces)
        uvs = []
        half = 0.5 if side == "right" else 0.0
        for f in faces:
            n = normals[f].mean(axis=0)
            z = (rel[f, 2] + 80) / 285
            if abs(n[1]) > 0.62:
                u, v = z, 0.68 + 0.3 * (rel[f, 0] + 65) / 130
                if n[1] < 0:
                    v = 0.02 + 0.28 * (rel[f, 0] + 65) / 130
                    z = z * 0.5
                    u = z
            elif n[0] >= 0:
                u, v = z, 0.34 + 0.32 * rel[f, 1] / 175
            else:
                u, v = z * 0.5 + 0.5, 0.02 + 0.3 * rel[f, 1] / 175
            uvs.append(np.stack([half + 0.49 * np.clip(u, 0, 1), np.asarray(v)], axis=1))
        part.uvs = uvs
        part.weights = self.foot_weights(verts, side)
        part.centre = centre
        part.field = field
        return part

    def laces(self, boot, side):
        """Crossed laces over the throat of a boot, lying on its leather."""
        k = self.sk.scale
        rows = 6
        path = np.array([(0, 150, -12), (0, 76, 92)], float)
        points = {}
        for x in (-17.0, 17.0):
            t = np.linspace(0, 1, rows)[:, None]
            origin = boot.centre + (x, 0, 0) + (path[0] + (path[1] - path[0]) * t) * (1, 1, 1) - (0, 62, 40)
            out = np.array([0.0, 0.66, 0.75])
            points[x] = sdf.cast(boot.field, origin, np.tile(out, (rows, 1)), 170.0) + out * 1.8
        runs = [(points[-17.0][i], points[17.0][i]) for i in range(rows)]
        for i in range(rows - 1):
            runs += [(points[-17.0][i], points[17.0][i + 1]), (points[17.0][i], points[-17.0][i + 1])]
        verts, faces, uvs, sides, steps = [], [], [], 5, 7
        for a, b in runs:
            line = a + (b - a) * np.linspace(0, 1, steps)[:, None]
            middle = sdf.project(boot.field, line.copy(), 3)
            lift = sdf.gradient(boot.field, middle)
            line = middle + lift * (1.6 + 1.6 * np.sin(np.linspace(0, math.pi, steps)))[:, None]
            along = (b - a) / np.linalg.norm(b - a)
            start = len(verts)
            for i in range(steps):
                up = lift[i] - along * (lift[i] @ along)
                up /= np.linalg.norm(up)
                across = np.cross(along, up)
                for j in range(sides):
                    angle = j / sides * 2 * math.pi
                    verts.append(line[i] + (across * math.cos(angle) * 2.6 + up * math.sin(angle) * 1.6))
            for i in range(steps - 1):
                for j in range(sides):
                    n = (j + 1) % sides
                    faces.append([start + i * sides + j, start + i * sides + n, start + (i + 1) * sides + n, start + (i + 1) * sides + j])
                    uvs.append(np.array([(j, i), (j + 1, i), (j + 1, i + 1), (j, i + 1)], float) / (sides, steps) * (0.2, 0.2) + (0.02, 0.02))
        part = g.Part(f"laces_{side}", np.array(verts), faces, uvs)
        part.weights = self.foot_weights(part.verts, side)
        return part

    # --- hands -------------------------------------------------------------------------------------------------------

    def hand(self, side, triangles=3800):
        k = self.sk.scale
        arm = self.sk.arm[side]
        u, t, n, wrist = arm["u"], arm["t"], arm["n"], arm["wrist"]
        segments = []  # (bone, start, end, radius at start, radius at end), in the hand's own axes

        def local(p):
            d = (p - wrist) / k
            return np.stack([d @ u, d @ t, d @ n], axis=1)

        def joint(name, end=False):
            return local((self.sk.tail if end else self.sk.head)[name][None])[0]

        s = sdf.Sculpt()
        squash = ((0, 0, 1), 0.66)
        s.add(sdf.chain([(-75, 0, 0), (-10, 0, 0), (22, 0, 1)], [28, 26, 30], squash=squash), 0.01)
        s.add(sdf.ellipsoid((50, -4, 1), (48, 40, 15)), 14)
        segments.append((f"{side}LowerArm", np.array((-75.0, 0, 0)), np.array((-22.0, 0, 0)), 27, 26))
        segments.append((f"{side}Hand", np.array((-5.0, 0, 0)), np.array((35.0, 0, 0)), 29, 30))
        for finger, (_, _, _, radius) in sk.FINGERS.items():
            names = [f"{side}{finger}{j}" for j in ("Proximal", "Intermediate", "Distal")]
            points = [joint(x) for x in names] + [joint(names[-1], True)]
            radii = [radius, radius * 0.9, radius * 0.82, radius * 0.7]
            s.add(sdf.chain([(14, points[0][1] * 0.6, 0), points[0]], [15, radius * 1.18]), 7)
            segments.append((f"{side}Hand", np.array((14.0, points[0][1] * 0.6, 0)), points[0], 15, radius * 1.18))
            s.add(sdf.chain(points, radii), 2.6)
            for i, name in enumerate(names):
                segments.append((name, points[i], points[i + 1], radii[i], radii[i + 1]))
                if i:  # the knuckle stands a little proud
                    s.add(sdf.ellipsoid(points[i] + (0, 0, -0.8), (radii[i] * 1.0, radii[i] * 1.04, radii[i] * 1.02)), 2)
            tip = (points[2] + points[3]) / 2
            s.add(sdf.ellipsoid(tip + (2.0, 0, -radius * 0.55), (radius * 1.0, radius * 0.66, radius * 0.34)), 0.8)
        names = [f"{side}Thumb{j}" for j in ("Metacarpal", "Proximal", "Distal")]
        points = [joint(x) for x in names] + [joint(names[-1], True)]
        radii = [17.0, 12.4, 10.8, 8.8]
        s.add(sdf.chain(points, radii), 9)
        s.add(sdf.ellipsoid((32, 22, 9), (30, 17, 13)), 12)  # the ball of the thumb
        for i, name in enumerate(names):
            segments.append((name, points[i], points[i + 1], radii[i], radii[i + 1]))
        verts, quads = sdf.surface_nets(s.__call__, np.array([-82, -55, -30]), np.array([205, 90, 45]), 1.7)
        faces = [list(map(int, q)) for q in quads]
        verts = sdf.smooth(verts, sdf.neighbours(faces, len(verts)), 3, 0.45)
        verts, faces = reduce(verts, faces, triangles)
        verts, faces = _cut(verts, faces, lambda p: p[:, 0] < -68, lambda p: p)

        verts, faces = self.lighter(verts, faces, 750)

        # weights: the nearest bone's flesh, blending where two are as close
        w = self.sk.weights(len(verts))
        raw = []
        for bone, a, b, ra, rb in segments:
            d = verts - a
            ab = b - a
            along = np.clip((d @ ab) / max(float(ab @ ab), 1e-9), 0, 1)
            raw.append((bone, np.linalg.norm(d - np.outer(along, ab), axis=1) - (ra + (rb - ra) * along)))
        nearest = np.min([r for _, r in raw], axis=0)
        for bone, distance in raw:
            w[:, self.sk.index[bone]] += np.exp(-(distance - nearest) / 2.2)
        w /= w.sum(axis=1, keepdims=True)

        world = wrist + (np.outer(verts[:, 0], u) + np.outer(verts[:, 1], t) + np.outer(verts[:, 2], n)) * k
        # the axes are mirrored on one side: keep faces pointing out
        flip = np.dot(np.cross(u, t), n) < 0
        normals_local = g.vertex_normals(verts, faces)
        uvs = []
        for f in faces:
            back = normals_local[f, 2].mean() < 0
            cu = (verts[f, 0] + 80) / 290
            cv = (verts[f, 1] + 55) / 150
            uvs.append(np.stack([(0.0 if back else 0.5) + 0.49 * cu, 0.02 + 0.96 * cv], axis=1))
        if flip:
            faces = [f[::-1] for f in faces]
            uvs = [x[::-1] for x in uvs]
        part = g.Part(f"hand_{side}", world, faces, uvs)
        part.weights = w
        part.local = verts
        part.side = side
        return part

    # --- weights ------------------------------------------------------------------------------------------------------

    def spine_weights(self, points):
        """The trunk's bones, shared out by height."""
        y = points[:, 1]
        w = self.sk.weights(len(points))
        joints = [self.sk.head[name][1] for name in ("spine", "chest", "upperChest", "neck")]
        steps = [S(j - 55, j + 55, y) for j in joints]
        steps[3] = S(joints[3] - 15, joints[3] + 45, y)
        chain = ("hips", "spine", "chest", "upperChest", "neck")
        for i, name in enumerate(chain):
            low = steps[i - 1] if i else 1.0
            high = steps[i] if i < 4 else 0.0
            w[:, self.sk.index[name]] = np.clip(low - high, 0, 1)
        return w

    def upper_weights(self, points):
        w = self.spine_weights(points)
        for side, sign in (("left", 1), ("right", -1)):
            x = points[:, 0] * sign / self.sk.build
            # the top of the shoulder rides the collar bone
            top = S(55, 185, x) * S(1330 * self.sk.scale, 1440 * self.sk.scale, points[:, 1]) * 0.75
            w *= (1 - top)[:, None]
            w[:, self.sk.index[f"{side}Shoulder"]] += top
            a = self.armness(points, side)
            s, _, _ = self.arm_coords(points, side)
            lower = S(sk.UPPER_ARM * self.sk.scale - 55, sk.UPPER_ARM * self.sk.scale + 55, s)
            hand = S((sk.UPPER_ARM + sk.FOREARM) * self.sk.scale - 30, (sk.UPPER_ARM + sk.FOREARM) * self.sk.scale + 20, s) * 0.3
            w *= (1 - a)[:, None]
            w[:, self.sk.index[f"{side}UpperArm"]] += a * (1 - lower)
            w[:, self.sk.index[f"{side}LowerArm"]] += a * lower * (1 - hand)
            w[:, self.sk.index[f"{side}Hand"]] += a * lower * hand
        return w / w.sum(axis=1, keepdims=True)

    def leg_weights(self, points):
        k = self.sk.scale
        x, y = points[:, 0], points[:, 1]
        w = self.sk.weights(len(points))
        leg = S(975 * k, 840 * k, y)
        leftness = S(-28, 28, x)
        spine = S(990 * k, 1100 * k, y)
        w[:, self.sk.index["hips"]] = (1 - leg) * (1 - spine)
        w[:, self.sk.index["spine"]] = (1 - leg) * spine
        for side, share in (("left", leftness), ("right", 1 - leftness)):
            knee = self.sk.head[f"{side}LowerLeg"][1]
            ankle = self.sk.head[f"{side}Foot"][1]
            lower = S(knee + 55, knee - 55, y)
            foot = S(ankle + 50, ankle - 5, y) * 0.5
            w[:, self.sk.index[f"{side}UpperLeg"]] = leg * share * (1 - lower)
            w[:, self.sk.index[f"{side}LowerLeg"]] = leg * share * lower * (1 - foot)
            w[:, self.sk.index[f"{side}Foot"]] = leg * share * lower * foot
        return w / w.sum(axis=1, keepdims=True)

    def foot_weights(self, points, side):
        w = self.sk.weights(len(points))
        ankle = self.sk.head[f"{side}Foot"]
        ball = self.sk.head[f"{side}Toes"]
        shin = S(ankle[1] + 5, ankle[1] + 65, points[:, 1]) * S(ankle[2] + 75, ankle[2] + 20, points[:, 2])
        toes = S(ball[2] - 28, ball[2] + 22, points[:, 2]) * (1 - shin)
        w[:, self.sk.index[f"{side}LowerLeg"]] = shin
        w[:, self.sk.index[f"{side}Toes"]] = toes
        w[:, self.sk.index[f"{side}Foot"]] = np.clip(1 - shin - toes, 0, 1)
        return w
