# SPDX-License-Identifier: GPL-3.0-or-later
"""Cutting cloth to a body: a loose shell round the body as it stands with its limbs apart, hanging straight down from whatever sticks out, open
where the neck, the arms and the legs go through. hang.py lets it fall."""

import numpy as np

from character import geometry as g
from character import sdf
from character.garments import Cut, cut, largest

from .figure import FINGERS, Skin

S = g.smoothstep


class Tube:
    """How far a hanging cloth stands off an upright line, round and round, level by level: outside the body's own outline (without its hollows), and
    never falling inwards faster than `gather` below a wider place."""

    def __init__(self, points, axis, low, high, ease, gather=0.25, step=10.0, turns=96, hollow=0.2, least=None):
        self.low, self.step, self.turns = low, step, turns
        self.ys = np.arange(low, high + step, step)
        self.axis = np.stack([np.interp(self.ys, axis[:, 1], axis[:, k]) for k in (0, 2)], 1)
        angles = np.arange(turns) * 2 * np.pi / turns
        way = np.stack([np.sin(angles), np.cos(angles)], 1)
        r = np.zeros((len(self.ys), turns))
        for i, y in enumerate(self.ys):
            q = points[np.abs(points[:, 1] - y) < step * 0.9][:, [0, 2]] - self.axis[i]
            if len(q) < 4:
                r[i] = np.nan
                continue
            # the string pulled round it: the support of its outline, then the radius that support allows
            support = (q @ way.T).max(0)
            along = way @ way.T
            hull = np.min(np.where(along > 0.05, support[None] / np.maximum(along, 0.05), 1e4), 1)
            own = np.zeros(turns)
            bins = (np.round(np.arctan2(q[:, 0], q[:, 1]) / (2 * np.pi) * turns).astype(int)) % turns
            np.maximum.at(own, bins, np.linalg.norm(q, axis=1))
            own = np.where(own > 0, own, hull)
            r[i] = hull * (1 - hollow) + np.minimum(own, hull) * hollow
        there = np.nonzero(~np.isnan(r[:, 0]))[0]
        if not len(there):
            raise SystemExit("This body has nothing where that garment goes.")
        for t in range(turns):
            r[:, t] = np.interp(np.arange(len(r)), there, r[there, t])
        r = r + np.array([ease(y) for y in self.ys])[:, None]
        if least:
            r = np.maximum(r, np.array([least(y) for y in self.ys])[:, None])
        for i in range(len(self.ys) - 2, -1, -1):
            r[i] = np.maximum(r[i], r[i + 1] - gather * step)
        for _ in range(3):  # no level stands out alone
            pad = np.pad(r, ((1, 1), (0, 0)), "edge")
            r = 0.5 * r + 0.25 * (pad[:-2] + pad[2:])
            r = 0.5 * r + 0.25 * (np.roll(r, 1, 1) + np.roll(r, -1, 1))
        self.r = r

    def __call__(self, p):
        i = np.clip((p[:, 1] - self.low) / self.step, 0, len(self.ys) - 1.001)
        a = i.astype(int)
        f = i - a
        mid = self.axis[a] * (1 - f)[:, None] + self.axis[a + 1] * f[:, None]
        d = p[:, [0, 2]] - mid
        t = (np.arctan2(d[:, 0], d[:, 1]) / (2 * np.pi) * self.turns) % self.turns
        j = t.astype(int) % self.turns
        h = t - t.astype(int)
        k = (j + 1) % self.turns
        r = (self.r[a, j] * (1 - h) + self.r[a, k] * h) * (1 - f) + (self.r[a + 1, j] * (1 - h) + self.r[a + 1, k] * h) * f
        return np.linalg.norm(d, axis=1) - r


class Limb:
    """An arm: where a point is along it (0 at the shoulder, 1 at the wrist) and which way it goes there."""

    def __init__(self, a, b, c):
        self.points = np.array([a, b, c], float)
        self.long = np.linalg.norm(np.diff(self.points, axis=0), axis=1)

    def at(self, share):
        s = share * self.long.sum()
        i = int(s > self.long[0])
        u = (self.points[i + 1] - self.points[i]) / self.long[i]
        return self.points[i] + u * (s - self.long[0] * i), u

    def along(self, p):
        best, out = np.full(len(p), 1e9), np.zeros(len(p))
        for i in range(2):
            a, b = self.points[i], self.points[i + 1]
            t = (p - a) @ (b - a) / self.long[i] ** 2
            t = np.clip(t, -1 if i == 0 else 0, 2 if i else 1)
            d = np.linalg.norm(p - a - t[:, None] * (b - a), axis=1)
            near = d < best
            best, out = np.where(near, d, best), np.where(near, (self.long[0] * i + t * self.long[i]) / self.long.sum(), out)
        return out, best


class Hole:
    def __init__(self, past):
        self.past = past


class Tailor:
    """The body's own measures, and the four things cut to them. `v`: the skin with the limbs apart."""

    def __init__(self, figure, pose, skin, verts, voxel=10.0):
        self.figure, self.skin, self.voxel = figure, skin, voxel
        self.skin_verts = verts
        self.verts, w = figure.sampled(verts)
        verts = self.verts
        self.at = {n: figure.point(n, pose) for n in figure.head}
        self.arm = {s: Limb(*(self.at[s + b] for b in ("UpperArm", "LowerArm", "Hand"))) for s in figure.sides}
        self.leg = {s: Limb(*(self.at[s + b] for b in ("UpperLeg", "LowerLeg", "Foot"))) for s in figure.sides}
        self.armed = {s: figure.share(w, f"{s}UpperArm", f"{s}LowerArm", f"{s}Hand", *(s + f for f in FINGERS)) for s in figure.sides}
        self.any_arm = self.armed["left"] + self.armed["right"]
        self.footed = {s: figure.share(w, f"{s}Foot", f"{s}Toes") for s in figure.sides}
        self.legged = {s: figure.share(w, f"{s}UpperLeg", f"{s}LowerLeg") + self.footed[s] for s in figure.sides}
        self.shoulder = (self.at["leftUpperArm"][1] + self.at["rightUpperArm"][1]) / 2
        self.hip = (self.at["leftUpperLeg"][1] + self.at["rightUpperLeg"][1]) / 2
        self.floor = float(verts[:, 1].min())
        # how thick the arms are, and where the trunk's own outline is
        self.thick = {}
        for s in figure.sides:
            t, d = self.arm[s].along(verts[self.armed[s] > 0.6])
            self.thick[s] = float(np.percentile(d[(t > 0.1) & (t < 0.9)], 90)) if ((t > 0.1) & (t < 0.9)).any() else 50.0
        self.trunk = verts[(self.any_arm < 0.35) & (self.legged["left"] + self.legged["right"] < 0.97)]
        # where the legs part: the lowest skin of the trunk in the middle
        middle = verts[(np.abs(verts[:, 0]) < 14) & (verts[:, 1] > self.hip - 260) & (verts[:, 1] < self.hip + 60) & (self.any_arm < 0.35)]
        self.crotch = float(middle[:, 1].min()) if len(middle) else self.hip - 60
        n = self.at["neck"]
        level = n[1] + (0.4 * float(np.clip(self.at["head"][1] - n[1], 0, 120)) if "head" in self.at else 25)
        ring = verts[(np.abs(verts[:, 1] - level) < 9) & (self.any_arm < 0.1) & (np.hypot(verts[:, 0], verts[:, 2] - n[2]) < 110)]
        if len(ring) > 5:
            self.neck = np.array([0.0, n[1], (ring[:, 2].min() + ring[:, 2].max()) / 2])
            self.neck_wide = np.array([np.ptp(ring[:, 0]) / 2, np.ptp(ring[:, 2]) / 2]).clip(35, 105)
        else:  # a head that sits right on the trunk
            self.neck, self.neck_wide = np.array([0.0, n[1], n[2]]), np.array([70.0, 70.0])
        self.throat = max(self.at["head"][1] - n[1], 10.0) if "head" in self.at else 80.0  # how much neck there is
        self.waist = self.hip + 135.0
        self.scale, self.sole, self.low = 1.0, 0.0, 0.0
        self.spine = self.trunk_axis()
        self.slit = lambda p: np.full(len(p), 1e3)  # how far it is to the open front of a jacket

    def trunk_axis(self):
        out = []
        for y in np.linspace(self.hip - 250, self.neck[1], 14):
            q = self.trunk[np.abs(self.trunk[:, 1] - y) < 14]
            out.append((0.0, y, (q[:, 2].min() + q[:, 2].max()) / 2 if len(q) else np.nan))
        out = np.array(out)
        known = ~np.isnan(out[:, 2])
        out[:, 2] = np.interp(out[:, 1], out[known, 1], out[known, 2])
        return out

    def sleeve_at(self, p):
        """(side, along it) of the arm that is nearest, and how much of it is arm at all: 0..1."""
        out = {}
        for s in self.arm:
            t, d = self.arm[s].along(p)
            out[s] = t, S(self.thick[s] + 75, self.thick[s] + 25, d) * (p[:, 0] * self.figure.sides[s] > 0)
        return out

    def cuff(self, s, sleeve):
        """How far down the arm a sleeve may go, and how thick the arm is there if the hand has to be left out of it: a long one ends where the hand
        begins, which on a drawn hand like a ball is above the wrist."""
        limb, mine = self.arm[s], self.verts[self.armed[s] > 0.6]
        t, d = limb.along(mine)
        t, wide = t * limb.long.sum(), lambda lo, hi: float(np.percentile(d[q], 90)) if (q := (t > lo) & (t < hi)).sum() > 5 else 0.0
        end = sleeve * limb.long.sum()
        least = min(end, limb.long[0] + 0.45 * limb.long[1])
        while end > least and wide(end, end + 34) > 1.25 * max(wide(end - 80, end - 40), 1.0):
            end -= 6
        ball = end < sleeve * limb.long.sum()
        return max(end, least) / limb.long.sum(), wide(end - 70, end - 25) if ball else None

    def neckline(self, wide, drop):
        """A slanting cut round the root of the neck: from the nape down to the pit of the throat, `drop` further down in front, `wide` lower all round."""
        n, (rx, rz) = self.neck, self.neck_wide
        back, front = np.array([0, n[1] + 10 - 0.5 * wide, n[2] - rz]), np.array([0, n[1] - 32 - 0.5 * wide - drop, n[2] + rz])
        along = (front - back) / np.linalg.norm(front - back)
        up = np.array([0, along[2], -along[1]])

        def past(p):
            away = np.hypot(p[:, 0] / (rx + 42), (p[:, 2] - n[2] - 20) / (rz + 95))
            return np.where(p[:, 1] > n[1] - 190, -sdf.smax(-((p - front) @ up), -(1 - away) * rx, 40.0), -1e3)

        return Hole(past)

    def shell(self, field, lo, hi, rounds=6):
        verts, quads = sdf.surface_nets(field, np.asarray(lo, float), np.asarray(hi, float), self.voxel)
        faces = [list(map(int, q)) for q in quads]
        return sdf.smooth(verts, sdf.neighbours(faces, len(verts)), rounds, 0.5), faces

    def top(self, ease=14.0, sleeve=0.36, hem=0.0, close=5.0, sleeve_ease=(8.0, 20.0), wide=20.0, drop=30.0, stand=None, slit=None, gather=0.22):
        """A shirt, or a jacket. `hem`: millimetres below the hip joints. `sleeve`: how far down the arm. `stand`: the height of a collar that
        stands up, in place of a neckline. `slit`: (at the hem, at the neck), half the gap it is open in front."""
        low = max(self.hip - hem, self.floor + 60)
        far = {s: self.cuff(s, sleeve) if sleeve > 0.8 else (sleeve, None) for s in self.arm}
        tube = Tube(self.trunk, self.spine, low - 40, self.shoulder - 40, lambda y: ease, gather)
        top = self.shoulder - 95

        def field(p):
            hang = sdf.smax(tube(p), p[:, 1] - top, 60.0)
            more = np.full(len(p), close)
            for t, on in self.sleeve_at(p).values():
                wide_ = sleeve_ease[0] + (sleeve_ease[1] - sleeve_ease[0]) * np.clip(t / max(sleeve, 0.05), 0, 1.2)
                more = more + (wide_ - close) * on * S(0.02, 0.16, t)
            skin = self.skin(p)
            for s, x in self.figure.sides.items():
                end, thick = far[s]
                if thick:  # a hand like a ball would make a bell of the cuff: there it is cut to the arm alone
                    t, d = self.arm[s].along(p)
                    past = (t - end) * self.arm[s].long.sum()
                    skin = np.where(p[:, 0] * x > 0, skin + (d - thick - skin) * S(-75, -35, past) * (d < self.thick[s] + 150), skin)
            return sdf.smin(skin - more, hang, 34.0)

        lo, hi = self.verts.min(0) - 50, self.verts.max(0) + 50
        # long arms reach below the hem: their sleeves go on there, and the hem is not cut across them
        ends = [self.arm[s].at(far[s][0])[0][1] - self.thick[s] for s in self.arm]
        lo[1], hi[1] = min(low, *ends) - 50, self.neck[1] + (60 if stand is None else stand + 50)
        verts, faces = self.shell(field, lo, hi)
        cuts = [Cut((0, low, 0), (0, -1.0, 0), lambda p: (np.max([on for _, on in self.sleeve_at(p).values()], 0) < 0.4) | (tube(p) < 30))]
        if stand is None:
            cuts.append(self.neckline(wide, drop))
        else:
            up = min(stand, 0.5 * self.throat)
            lean = np.array([0, np.cos(0.32), np.sin(0.32)])
            cuts.append(Cut(self.neck + (0, up, 0), lean, lambda p: (p[:, 1] > self.neck[1] - 60) & (np.abs(p[:, 0]) < self.neck_wide[0] + 60)))
        if slit:
            axis = self.spine

            def open_(p):
                h = np.clip((p[:, 1] - low) / max(self.neck[1] - low, 1), 0, 1.2)
                return np.where(p[:, 2] > np.interp(p[:, 1], axis[:, 1], axis[:, 2]) + 15, slit[0] + (slit[1] - slit[0]) * h**1.6 - np.abs(p[:, 0]), -1e3)

            cuts.append(Hole(open_))
            self.slit = lambda p: -open_(p)
        for s, x in self.figure.sides.items():
            a, u = self.arm[s].at(far[s][0])
            wide_hand = max(self.thick[s], float(np.percentile(self.arm[s].along(self.verts[self.armed[s] > 0.6])[1], 99)))

            def its_own(p, s=s, x=x, w=wide_hand):  # and nothing of the flank, which a thick arm is as near to as to its sleeve
                t, d = self.arm[s].along(p)
                return (p[:, 0] * x > 0) & (t > 0.12) & (d < w + 70) & (d < w - 8 + np.maximum(tube(p), 0))

            cuts.append(Cut(a, u, its_own))
        self.low = low
        return largest(*cut(verts, faces, cuts), share=0.5)

    def trousers(self, ease=12.0, close=3.0, hem=68.0, length=1.0, seat=10.0):
        """`hem`: how wide a leg is at least below the knee, as a radius: a boot goes under it. `length`: 1 to the ankle, 0.45 above the knee."""
        ankle = min(self.at["leftFoot"][1], self.at["rightFoot"][1])
        foot = ankle - self.floor
        # to the instep, however high it is: a big foot would wear the hem like a gaiter
        on_foot = [self.verts[(self.footed[s] > 0.35) & (self.verts[:, 2] > self.at[s + "Foot"][2] + 62), 1] for s in self.leg]
        instep = max((float(y.max()) - self.floor for y in on_foot if len(y)), default=0.0)
        end = self.floor + min(max(0.72 * foot, instep + 14), 1.6 * foot) if length >= 1 else self.hip + (ankle - self.hip) * length
        waist = self.waist
        band = lambda y: close + (seat - close) * S(waist - 60, waist - 130, y)  # noqa: E731
        pelvis = Tube(self.trunk, self.spine, self.crotch - 40, waist + 40, band, 0.5)
        knee = self.at["leftLowerLeg"][1]
        legs = {}
        for s in self.leg:
            mine = self.verts[(self.legged[s] > 0.5) & (self.footed[s] < 0.5) & (self.verts[:, 1] < self.crotch + 10)]
            line = self.leg[s].points[::-1]
            legs[s] = Tube(mine, line, end - 60, self.crotch + 60, lambda y: ease + 10 * S(knee + 60, knee - 60, y), 0.06, least=lambda y: hem * S(knee + 30, knee - 80, y))

        # the hands hang beside it: only the skin that is not theirs counts
        tris = self.figure.tris[self.any_arm[: len(self.skin_verts)][self.figure.tris].max(1) < 0.3]
        low = Skin(self.skin_verts, [(tris, False)], [self.verts[:, 0].min() - 60, self.floor - 60, self.verts[:, 2].min() - 60], [self.verts[:, 0].max() + 60, waist + 140, self.verts[:, 2].max() + 60]) if len(self.figure.pieces) < 5 else self.skin

        def field(p):
            own = low(p) - np.where(p[:, 1] > self.crotch, band(p[:, 1]), ease)
            a, b = (np.maximum(np.maximum(legs[s](p), p[:, 1] - self.crotch - 25), 4 - p[:, 0] * x) for s, x in self.figure.sides.items())
            trunk = sdf.smax(pelvis(p), self.crotch - 14 - p[:, 1], 50.0)
            out = sdf.smin(np.minimum(a, b), trunk, 26.0)
            # between the legs there is air
            return np.maximum(sdf.smin(out, np.maximum(own, 3 - np.abs(p[:, 0]) + np.clip(p[:, 1] - self.crotch + 8, 0, 60)), 12.0), p[:, 1] - waist - 30)

        lo, hi = self.verts.min(0) - 50, self.verts.max(0) + 50
        lo[1], hi[1] = end - 40, waist + 60
        verts, faces = self.shell(field, lo, hi)
        cuts = [Cut((0, waist, 0), (0, 1.0, 0)), Cut((0, end, 0), (0, -1.0, 0))]
        self.low = end
        return largest(*cut(verts, faces, cuts), share=0.5)

    def boot(self, side, shaft=120.0, room=9.0, sole=24.0):
        """(upper, sole, how far the ground is below the foot). The upper is open at the top."""
        x = self.figure.sides[side]
        ankle, floor = self.at[side + "Foot"], self.floor
        mine = self.verts[self.footed[side] > 0.35]
        leg = self.verts[(self.legged[side] > 0.5)]
        shaft = min(shaft, 0.55 * (self.at[side + "LowerLeg"][1] - ankle[1]))
        top = ankle[1] + shaft
        # the outline of the foot on the ground, a little fuller, and how high the toes are
        low = mine[mine[:, 1] < floor + 0.8 * (ankle[1] - floor)]
        mid = np.array([(low[:, 0].min() + low[:, 0].max()) / 2, 0, (low[:, 2].min() + low[:, 2].max()) / 2])
        flat = np.column_stack([low[:, 0], np.tile(0.0, len(low)), low[:, 2]])
        plan = Tube(flat, np.array([[mid[0], -20, mid[2]], [mid[0], 20, mid[2]]]), -10, 10, lambda y: room, 0.0, hollow=0.35)
        print_ = lambda p: plan(np.column_stack([p[:, 0], np.zeros(len(p)), p[:, 2]]))  # noqa: E731
        ring = Tube(leg[self.verts[self.legged[side] > 0.5][:, 1] > ankle[1] - 25], self.leg[side].points[::-1], ankle[1] - 20, top + 30, lambda y: room + 4, 0.12)
        long = np.ptp(low[:, 2])
        heel = mid[2] - long / 2

        def upper(p):
            own = self.skin(p) - room
            own = np.where(p[:, 0] * x > 0, own, 1e3)
            # leather does not show the toes: a vamp that rises from the tip to the instep
            u = np.clip((p[:, 2] - heel) / long, 0, 1)
            rise = floor + np.interp(u, [0, 0.3, 0.55, 0.78, 0.95, 1], [1.0, 1.0, 0.66, 0.50, 0.42, 0.36]) * (ankle[1] - floor)
            vamp = sdf.smax(print_(p) + 0.10 * np.clip(p[:, 1] - floor, 0, 200), p[:, 1] - rise, 26.0)
            tube = np.maximum(ring(p), ankle[1] - 25 - p[:, 1])
            body = sdf.smin(sdf.smin(vamp, tube, 34.0), own, 10.0)
            return np.maximum(body, floor - sole * 0.35 - p[:, 1])

        def under(p):
            u = np.clip((p[:, 2] - heel) / long, 0, 1)
            arch = (0.42 * sole) * S(0.30, 0.34, u) * S(0.60, 0.48, u)  # the heel stands by itself
            return sdf.smax(print_(p) - 5.0, np.maximum(p[:, 1] - floor - 2, floor - sole + arch - p[:, 1]), 4.0)

        lo = np.array([low[:, 0].min() - 40, floor - sole - 15, heel - 45])
        hi = np.array([low[:, 0].max() + 40, top + 40, low[:, 2].max() + 45])
        lo[0], hi[0] = min(lo[0], ankle[0] - 90), max(hi[0], ankle[0] + 90)
        lo[2], hi[2] = min(lo[2], ankle[2] - 120), max(hi[2], ankle[2] + 110)
        self.sole = sole
        was, self.voxel = self.voxel, 5.0
        verts, faces = self.shell(upper, lo, hi, 9)
        verts, faces = largest(*cut(verts, faces, [Cut((0, top, ankle[2]), np.array([0, np.cos(0.12), -np.sin(0.12)]))]), share=0.5)
        hi[1] = floor + 15
        self.voxel = 4.0
        below = self.shell(under, lo, hi, 1)
        self.voxel = was
        return (verts, faces), below, sole

