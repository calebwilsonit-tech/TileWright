# SPDX-License-Identifier: GPL-3.0-or-later
"""Clothes for any body: each piece is the body under it (flesh.py) made thicker, hung with folds, cut off where it ends and given a hem.
Because they are grown from the body, they fit a thin goblin and a heavy orc without being told. body.py holds the pieces that are tailored
instead (the jacket, the jeans and the laced boots); weights and hands come from there too."""

import bpy
import numpy as np

from . import geometry as g
from . import sdf
from .body import S, Body, _cut, _fold, _rim, reduce
from .flesh import Flesh, outline

SIDES = (("left", 1), ("right", -1))
WAIST = 1022.0  # where a belt sits


def unwrap(part):
    """Texture coordinates for any shape. Colours are worked out from where a texel lies on the body, so seams between the pieces do not show."""
    mesh = bpy.data.meshes.new("unwrap")
    mesh.from_pydata([tuple(v) for v in part.verts], [], [list(map(int, f)) for f in part.faces])
    obj = bpy.data.objects.new("unwrap", mesh)
    bpy.context.scene.collection.objects.link(obj)
    for other in bpy.context.selected_objects:
        other.select_set(False)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    mesh.uv_layers.new()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.004)
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = np.zeros(len(mesh.loops) * 2, np.float32)
    mesh.uv_layers.active.uv.foreach_get("vector", uv)
    uv = uv.reshape(-1, 2)
    part.uvs = [uv[list(p.loop_indices)].astype(float) for p in mesh.polygons]
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(mesh)
    return part


class Cut:
    """Where a piece ends: beyond a plane, for the points `where` says. `ragged`: how deep its edge is torn, in millimetres."""

    def __init__(self, point, normal, where=None, ragged=0.0, seed=0):
        self.point, self.normal, self.where, self.ragged, self.seed = np.asarray(point, float), np.asarray(normal, float), where, ragged, seed

    def past(self, p):
        d = (p - self.point) @ self.normal
        if self.ragged:
            flat = p - np.outer(d, self.normal)
            d = d + self.ragged * (np.abs(g.value_noise(flat / 21.0, self.seed) - 0.5) * 2.6 + 0.5 * g.value_noise(flat / 8.0, self.seed + 1))
        return np.where(self.where(p), d, -1e3) if self.where else d


class NeckCut:
    def __init__(self, radius, scale=1.0, drop=0.0):
        self.radius, self.drop, self.scale = radius, drop, scale

    def past(self, p):
        """Round the neck, lower at the front by `drop`."""
        away = np.hypot(p[:, 0], (p[:, 2] + 8 - 0.4 * self.drop) * (1.05 - 0.004 * self.drop))
        return np.where(p[:, 1] > 1330 * self.scale, self.radius - away, -1e3)


def cut(verts, faces, cuts, tolerance=9.0):
    def removed(p):
        return np.max([c.past(p) for c in cuts], axis=0) > 0

    def settle(p):
        q = p.copy()
        for c in cuts:
            for _ in range(2):
                d = c.past(q)
                near = np.abs(d) < tolerance
                if not near.any():
                    continue
                h = 0.5
                grad = np.stack([(c.past(q[near] + e) - c.past(q[near] - e)) / (2 * h) for e in np.eye(3) * h], axis=1)
                grad[np.abs(grad) > 4] = 0
                q[near] -= grad * (d[near] / np.maximum((grad * grad).sum(1), 0.2))[:, None]
        return q

    return _cut(verts, faces, removed, settle)


def largest(verts, faces, share=0.08):
    """Drop crumbs that a cut left behind."""
    parent = np.arange(len(verts))

    def root(v):
        while parent[v] != v:
            parent[v] = parent[parent[v]]
            v = parent[v]
        return v

    for f in faces:
        a = root(f[0])
        for v in f[1:]:
            parent[root(v)] = a
    names = np.array([root(f[0]) for f in faces])
    kinds, counts = np.unique(names, return_counts=True)
    keep = set(kinds[counts >= share * counts.max()].tolist())
    faces = [f for f, n in zip(faces, names) if n in keep]
    used = np.zeros(len(verts), bool)
    for f in faces:
        used[f] = True
    index = np.cumsum(used) - 1
    return verts[used], [[int(index[v]) for v in f] for f in faces]


class Wardrobe(Body):
    """Every piece takes the outfit's own settings, so a style is only numbers."""

    def __init__(self, skeleton, physique=None, seed=1, polygons=1.0):
        super().__init__(skeleton, seed, polygons)
        self.flesh = Flesh(skeleton, physique)
        self.worn = self.flesh.trunk  # what a belt goes round
        self.neck = 60.0  # how thick the head's neck is where it is put on: half its breadth

    def mesh(self, field, lo, hi, voxel, rounds=3):
        verts, quads = sdf.surface_nets(field, np.asarray(lo, float), np.asarray(hi, float), voxel)
        faces = [list(map(int, q)) for q in quads]
        return sdf.smooth(verts, sdf.neighbours(faces, len(verts)), rounds, 0.5), faces

    def piece(self, name, verts, faces, cuts, triangles, weights, rim=5.0, nails=()):
        verts = sdf.smooth(verts, sdf.neighbours(faces, len(verts)), 2, 0.4)  # folds that ran into each other leave dents
        if cuts:
            verts, faces = largest(*cut(verts, faces, cuts))
        verts, faces = reduce(verts, faces, triangles)
        if rim:
            verts, faces = _rim(verts, faces, rim)
        part = g.Part(name, verts, faces, [np.zeros((len(f), 2)) for f in faces])
        part.weights, part.nails = weights(verts), nails
        return unwrap(part)

    def along_arm(self, side, share):
        """A point on the arm, 0 at the shoulder and 1 at the wrist, and which way the arm goes there."""
        arm = self.sk.arm[side]
        a, b = arm["elbow"] - arm["shoulder"], arm["wrist"] - arm["elbow"]
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        s = share * (la + lb)
        return (arm["shoulder"] + a / la * s, a / la) if s < la else (arm["elbow"] + b / lb * (s - la), b / lb)

    # --- what a tunic, a shirt or a suit is

    def top(self, name="tunic", sleeves=0.4, hem=0.5, ease=9.0, flare=1.0, ragged=0.0, drop=0.0, belted=True, triangles=9000, folds=1.0):
        """From the neck down. `sleeves`: 0 none, 1 to the wrist. `hem`: 0 at the hips, 1 at the knee."""
        fl, body = self.flesh, sdf.Sculpt()
        low = 930 - 380 * hem
        skirt = [r for r in fl.rows(ease + 3) if 1000 < r[0] < 1100]
        waist = min(skirt, key=lambda r: abs(r[0] - WAIST))
        seat = max(fl.how["seat"], 0.9)
        skirt = [(y, (waist[1] + (172 * seat - waist[1]) * S(1010, 915, y) + max(0, 915 - y) * 0.17 * flare), (waist[2] + (104 - waist[2]) * S(1010, 905, y) + max(0, 905 - y) * 0.15 * flare),
                  waist[3] + (-(128 * seat) - waist[3]) * S(1010, 915, y) - max(0, 915 - y) * 0.13 * flare, 2.2) for y in np.linspace(low - 60, 1000, 12)] + skirt
        body.add(lambda p: fl.trunk(p) - ease, 0.01).add(outline(skirt), 18)
        # wide enough for the trousers under it
        body.add(lambda p: np.maximum(np.minimum(fl.trunk(p), np.minimum(fl.leg["left"](p), fl.leg["right"](p))) - ease - 13, p[:, 1] - 985), 26)
        cloth = lambda p: np.maximum(body(p), low - 50 - p[:, 1])  # noqa: E731
        reach = max(sleeves, 0.02)
        arms = {s: (lambda p, s=s: fl.arm[s](p) - ease * 0.8 - 11 * flare * np.clip((self.arm_coords(p, s)[0] - 60) / 480, 0, 1) * (sleeves < 0.95)) for s, _ in SIDES}

        def field(p):
            out = cloth(p)
            for s, _ in SIDES:
                out = sdf.smin(out, arms[s](p), 30)
            return out

        self.worn = cloth
        wide = 260 + 420 * reach
        verts, faces = self.mesh(field, (-wide, min(low, 1130 - 460 * reach) - 60, -260), (wide, 1530, 260), 7.0, 4)
        n = self.seed * 7
        for i, (s, x) in enumerate(SIDES):
            sh, el = self.sk.arm[s]["shoulder"], self.sk.arm[s]["elbow"]
            up = (el - sh) / np.linalg.norm(el - sh)
            verts = _fold(verts, faces, sh + (-x * 34, -80, 10), up, 55, 75, 44, 2.6 * folds, n + i)
            if reach > 0.5:
                verts = _fold(verts, faces, el, up, 70, 85, 34, 3.4 * folds, n + 2 + i)
            if reach > 0.85:
                verts = _fold(verts, faces, self.sk.arm[s]["wrist"] - up * 50, up, 46, 70, 25, 2.6 * folds, n + 4 + i)
        # gathered by the belt: folds that run up and down from it, deeper towards the hem
        if folds:
            around = np.arctan2(verts[:, 0], verts[:, 2] + 5)
            turn = around * 7 + 2.2 * g.value_noise(np.stack([around * 2.2, verts[:, 1] / 260, 0 * around], axis=1), n + 6) * 3
            hang = S(1015, 760, verts[:, 1]) * 9 * flare + (1.0 if belted else 0.0) * 3.4 * np.exp(-(((verts[:, 1] - WAIST) / 75) ** 2))
            hang *= 1 - np.max([self.armness(verts, s) for s, _ in SIDES], axis=0)
            verts = verts + g.vertex_normals(verts, faces) * (np.sin(turn) * hang * folds)[:, None]
            verts = verts + g.vertex_normals(verts, faces) * ((g.value_noise(verts / 60.0, n + 8) - 0.5) * 3.4 * folds)[:, None]
        cuts = [Cut((0, low, 0), (0, -1.0, 0), lambda p: np.abs(p[:, 0]) < 330, ragged, n + 9), NeckCut(self.neck + 4 + drop * 0.5, drop=drop), Cut((0, 1476.0, 0), (0, 1.0, 0))]
        for i, (s, x) in enumerate(SIDES):
            at, way = self.along_arm(s, reach)
            cuts.append(Cut(at, way, lambda p, s=s, x=x: (p[:, 0] * x > 118) & (self.arm_coords(p, s)[1] < 66 + 12 * fl.how["muscle"]), ragged * 0.8, n + 11 + i))
        return self.piece(name, verts, faces, cuts, triangles, lambda v: self.top_weights(v, low))

    def top_weights(self, points, low):
        """Down to the hips like any top; what hangs below goes partly with the nearer leg."""
        w = self.upper_weights(points)
        hang = S(1000, 900, points[:, 1]) * (1 - np.max([self.armness(points, s) for s, _ in SIDES], axis=0))
        legs = self.leg_weights(points)
        hips = self.sk.weights(len(points))
        hips[:, self.sk.index["hips"]] = 1
        near = np.clip(np.abs(points[:, 0]) / 90, 0, 1) * 0.35 + 0.5  # the middle sways, the sides go with their leg
        # the middle belongs to both legs, and the knee is not felt in a skirt
        for s, _ in SIDES:
            i, j, k = (self.sk.index[f"{s}{n}"] for n in ("UpperLeg", "LowerLeg", "Foot"))
            legs[:, i] += 0.75 * legs[:, j] + legs[:, k]
            legs[:, j] *= 0.25
            legs[:, k] = 0
        skirt = hips * (1 - near)[:, None] + legs * near[:, None]
        out = w * (1 - hang)[:, None] + skirt * hang[:, None]
        return out / out.sum(1, keepdims=True)

    def trousers(self, length=1.0, ease=9.0, wide=0.0, ragged=0.0, tucked=0.0, triangles=7000, folds=1.0):
        """`length`: 0 at the top of the leg, 1 at the ankle. `wide`: how much more they hang out lower down.
        `tucked`: they go into a boot that ends at this height."""
        fl = self.flesh
        low = 880 - 775 * length

        def field(p):
            out = np.maximum(np.maximum(fl.trunk(p) - ease - 2, p[:, 1] - 1040), 815 - p[:, 1])
            more = ease + wide * 26 * np.clip((860 - p[:, 1]) / 700, 0, 1)
            if tucked:
                t = S(tucked + 70, tucked - 6, p[:, 1])
                more = more * (1 - t) + 3.0 * t
            for s, _ in SIDES:
                out = sdf.smin(out, fl.leg[s](p) - more, 16)
            return np.maximum(out, low - 40 - p[:, 1])

        verts, faces = self.mesh(field, (-260, low - 50, -210), (260, 1060, 200), 7.0, 4)
        n = self.seed * 7 + 50
        for i, (s, x) in enumerate(SIDES):
            knee, ankle = self.sk.head[f"{s}LowerLeg"], self.sk.head[f"{s}Foot"]
            verts = _fold(verts, faces, knee, np.array([0, 1.0, 0]), 75, 95, 38, (1.6 if tucked else 3.4) * folds, n + i)
            if length > 0.8 and not tucked:
                verts = _fold(verts, faces, ankle + (0, 90, 0), np.array([0, 1.0, 0]), 60, 90, 28, 4.2 * folds, n + 2 + i)
            verts = _fold(verts, faces, np.array([x * 66, 880, 60]), np.array([x * 0.6, 0.8, 0]), 50, 90, 32, 3.0 * folds, n + 4 + i)
        verts = verts + g.vertex_normals(verts, faces) * ((g.value_noise(verts / 50.0, n + 6) - 0.5) * 3.2 * folds)[:, None]
        cuts = [Cut((0, 1022, 0), (0, 1.0, 0)), Cut((0, low, 0), (0, -1.0, 0), None, ragged, n + 7)]
        return self.piece("trousers", verts, faces, cuts, triangles, self.leg_weights)

    # --- smaller things

    def sleeve(self, name, side, start, end, ease, limb="arm", triangles=900):
        """A cuff, a bracer or a wrapping round a stretch of an arm (0 at the shoulder, 1 at the wrist) or a leg (0 at the hip, 1 at the ankle)."""
        fl = self.flesh
        if limb == "arm":
            field = lambda p: fl.arm[side](p) - ease  # noqa: E731
            (a, u), (b, v), weights = self.along_arm(side, start), self.along_arm(side, end), self.upper_weights
        else:
            field = lambda p: fl.limb(p, side) - ease  # noqa: E731
            hip, ankle = self.sk.head[f"{side}UpperLeg"], self.sk.head[f"{side}Foot"]
            a, b, u = hip + (ankle - hip) * start, hip + (ankle - hip) * end, np.array([0, -1.0, 0])
            v, weights = u, self.leg_weights
        lo, hi = np.minimum(a, b) - 95, np.maximum(a, b) + 95
        verts, faces = self.mesh(field, lo, hi, 5.0)
        return self.piece(f"{name}_{side}", verts, faces, [Cut(a, -u), Cut(b, v)], triangles, weights, 4.0)

    def boot_top(self, top):
        ankle, knee = self.sk.head["leftFoot"][1], self.sk.head["leftLowerLeg"][1]
        return ankle + (knee - ankle) * top

    def soft_boot(self, side, top=0.42, ease=10.0, triangles=2600):
        """A boot of soft leather over the whole foot. `top`: how far up the leg, 0 at the ankle and 1 at the knee."""
        fl = self.flesh
        ankle = self.sk.head[f"{side}Foot"]
        c = np.array([ankle[0], 0.0, ankle[2]])
        x = 1 if side == "left" else -1
        high = self.boot_top(top)
        shoe = sdf.Sculpt().add(sdf.cone(c + (0, 46, -26), c + (x * 3, 40, 100), 42, 41), 0.01).add(sdf.ellipsoid(c + (x * 3, 34, 128), (46, 33, 52)), 24)
        shoe.add(sdf.cone(c + (0, 60, 0), c + (0, 130, 0), 45, 42), 24)
        sole = lambda p: np.maximum(np.maximum(shoe(p) - 4, p[:, 1] - 13), -p[:, 1])  # noqa: E731
        cuff = lambda p: np.maximum(fl.leg[side](p) - ease - 5, np.abs(p[:, 1] - high + 26) - 26)  # noqa: E731

        def field(p):
            up = np.maximum(fl.leg[side](p) - ease, p[:, 1] - high - 30)
            return np.minimum(np.minimum(np.maximum(sdf.smin(up, shoe(p), 26), 6 - p[:, 1]), sole(p)), cuff(p))

        verts, faces = self.mesh(field, c + (-95, -6, -120), (c[0] + 95, high + 20, c[2] + 205), 5.0)
        verts = _fold(verts, faces, ankle + (0, 34, 0), np.array([0, 1.0, 0.25]), 42, 80, 24, 2.6, self.seed * 7 + 90)
        return self.piece(f"boot_{side}", verts, faces, [Cut((0, high, 0), (0, 1.0, 0))], triangles, lambda v: self.shin_weights(v, side), 5.0)

    def shin_weights(self, points, side):
        """A foot with the shin above it."""
        w, foot = self.leg_weights(points), self.foot_weights(points, side)
        ankle = self.sk.head[f"{side}Foot"][1]
        t = S(ankle + 75, ankle + 20, points[:, 1])[:, None]
        w[:, self.sk.index[f"{side}LowerLeg"]] += w[:, self.sk.index[f"{side}Foot"]]
        w[:, self.sk.index[f"{side}Foot"]] = 0
        other = "right" if side == "left" else "left"
        for n in ("UpperLeg", "LowerLeg", "Foot"):
            w[:, self.sk.index[f"{side}{n}"]] += w[:, self.sk.index[f"{other}{n}"]]
            w[:, self.sk.index[f"{other}{n}"]] = 0
        return w * (1 - t) + foot * t

    def cowl(self, thick=1.0, smooth=False, triangles=2600):
        """A scarf in two loose rolls round the neck. It also covers where the head was put on."""
        turns = np.linspace(0, 2 * np.pi, 25)
        rows = []
        for r, y, dip, thick_ in ((self.neck + 17, 1478, 14, 25),) if smooth else ((max(self.neck, 58) + 34, 1462, 40, 27), (max(self.neck, 54) + 20, 1494, 24, 23)):
            front = np.maximum(np.cos(turns), 0) ** 1.5
            wob = np.sin(turns * 3 + r) * (0 if smooth else 3)
            rows.append((np.stack([np.sin(turns) * (r + wob), y - dip * front - 5 * np.cos(turns) + wob, -14 + np.cos(turns) * (r + 4 + wob)], axis=1), thick_ * thick))
        s = sdf.Sculpt()
        for points, r in rows:
            s.add(sdf.chain(points, [r] * len(points)), 13)
        verts, faces = self.mesh(s, (-160, 1360, -170), (160, 1560, 160), 5.5, 2)
        around = np.arctan2(verts[:, 0], verts[:, 2] + 14)
        crease = np.sin((verts[:, 1] + 14 * np.sin(around * 2 + 1) + 9 * g.value_noise(verts / 30, self.seed + 5)) / 5.2)
        verts = verts + g.vertex_normals(verts, faces) * (crease * (0.0 if smooth else 2.4))[:, None]
        return self.piece("cowl", verts, faces, [], triangles, self.upper_weights, 0)

    def strap(self, y=WAIST, wide=40.0, ease=3.0, buckle=True, cols=64):
        """A belt round whatever is worn at that height."""
        angles = np.linspace(0, 2 * np.pi, cols, endpoint=False)
        way = np.stack([np.sin(angles), np.zeros(cols), np.cos(angles)], axis=1)
        verts = []
        for up, out in ((0, -4), (0, 4.0), (0.2, 5.5), (0.8, 5.5), (1, 4.0), (1, -4)):
            level = np.stack([sdf.cast(self.worn, np.tile((0.0, y + v * wide / 2, -5.0), (cols, 1)), way, 420.0) for v in (-1, 0, 1)])
            far = np.hypot(level[:, :, 0], level[:, :, 2] + 5)
            rim = 0.35 * far.max(axis=0) + 0.65 * far[0 if up < 0.4 else 2]
            verts.append(np.stack([way[:, 0] * (rim + ease + out), np.full(cols, y + (up - 0.5) * wide), way[:, 2] * (rim + ease + out) - 5], axis=1))
        rows = len(verts)
        verts = np.vstack(verts)
        faces = [[j * cols + i, j * cols + (i + 1) % cols, (j + 1) * cols + (i + 1) % cols, (j + 1) * cols + i] for j in range(rows - 1) for i in range(cols)]
        metal = np.zeros(len(verts))
        if buckle:
            front, start = verts[2 * cols][2] + 1, len(verts)
            hx, hy = wide * 0.72, wide * 0.62
            ring = [(1, 1), (-1, 1), (-1, -1), (1, -1)]
            layers = [(1, 0), (1, 6), (0.62, 6), (0.62, 0)]
            verts = np.vstack([verts, [(a * hx * s, y + b * hy * s, front + z) for s, z in layers for a, b in ring]])
            faces += [[start + r * 4 + i, start + r * 4 + (i + 1) % 4, start + (r + 1) * 4 + (i + 1) % 4, start + (r + 1) * 4 + i] for r in range(3) for i in range(4)]
            metal = np.concatenate([metal, np.ones(16)])
        part = g.Part("belt", verts, faces, [np.zeros((len(f), 2)) for f in faces])
        part.weights, part.metal = self.leg_weights(verts), metal
        return unwrap(part)

    # --- skin that shows

    def bare_arm(self, side, start, triangles=2400):
        """From under a sleeve that ends at `start` to under the cuff at the wrist."""
        x = 1 if side == "left" else -1
        a, u = self.along_arm(side, start - 0.09)
        b, v = self.along_arm(side, 0.97)
        field, cuts = self.flesh.arm[side], [Cut(b, v)]
        lo, hi = np.minimum(a, b) - 110, np.maximum(a, b) + 110
        if start > 0.12:
            cuts.append(Cut(a, -u))
        else:  # through an armhole the side of the chest shows too
            arm, trunk = field, self.flesh.trunk
            field = lambda p: sdf.smin(arm(p), trunk(p), 26)  # noqa: E731
            cuts += [Cut((x * 96.0, 0, 0), (-x, 0, 0)), Cut((0, 1190.0, 0), (0, -1.0, 0), lambda p: self.arm_coords(p, side)[1] > 70)]
            lo[0], hi[0], lo[1], hi[1] = min(lo[0], x * 80), max(hi[0], x * 80), min(lo[1], 1170), 1500
        verts, faces = self.mesh(field, lo, hi, 5.0)
        return self.piece(f"arm_{side}", verts, faces, cuts, triangles, self.upper_weights, 0)

    def bare_foot(self, side, start=0.62, triangles=4200):
        """A foot and as much of the leg as shows. `start`: 0 at the hip, 1 at the ankle."""
        hip, ankle = self.sk.head[f"{side}UpperLeg"], self.sk.head[f"{side}Foot"]
        high = hip[1] + (ankle[1] - hip[1]) * start
        c = np.array([ankle[0], 0.0, ankle[2]])
        verts, faces = self.mesh(lambda p: self.flesh.limb(p, side), (c[0] - 105, -5, c[2] - 90), (c[0] + 105, high + 25, c[2] + 215), 3.6)
        return self.piece(f"foot_{side}", verts, faces, [Cut((0, high, 0), (0, 1.0, 0))], triangles, lambda v: self.shin_weights(v, side), 0, self.flesh.nails[side])
