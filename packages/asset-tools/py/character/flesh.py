# SPDX-License-Identifier: GPL-3.0-or-later
"""A body under its clothes: ribs, belly, shoulders, arms, legs and bare feet, as fields (see sdf.py) on the base skeleton, in millimetres.
What shows is meshed from here, and clothes are this body made a little thicker (garments.py), so both always fit each other.

PHYSIQUE holds everything that can be asked of it. 1 is a fit adult; how long and wide the bones are is proportions.py."""

import numpy as np

from . import sdf

PHYSIQUE = {
    "muscle": 1.0,  # how far the muscles stand out: 0 is a stick, 2 a strongman
    "belly": 0.0,  # 0 flat, 1 round
    "chest": 1.0,  # how deep and wide the ribs are
    "waist": 1.0,
    "seat": 1.0,
    "knots": 0.0,  # joints thicker than the limb between them, for old, thin or strange bodies
    "toes": 5,
}

# height, half width, front, back, squareness: a trunk without its muscles
TRUNK = ((826, 40, 24, -44, 2.0), (846, 96, 52, -74, 2.1), (868, 134, 72, -94, 2.2), (900, 156, 84, -108, 2.3), (955, 160, 90, -112, 2.3), (1010, 146, 88, -98, 2.3), (1090, 130, 84, -88, 2.3), (1180, 138, 90, -98, 2.4),
         (1285, 154, 100, -112, 2.4), (1360, 152, 88, -110, 2.4), (1405, 128, 66, -100, 2.2), (1440, 92, 46, -86, 2.0), (1475, 60, 34, -66, 2.0))


def outline(rows, centre_z=-5.0):
    """A trunk or a skirt: superellipses given at heights (y, half width, front z, back z, squareness)."""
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


class Flesh:
    def __init__(self, skeleton, physique=None):
        self.sk = skeleton
        self.how = {**PHYSIQUE, **(physique or {})}
        self.nails = {}
        self.trunk = self._trunk()
        self.arm = {s: self._arm(s) for s in ("left", "right")}
        self.leg = {s: self._leg(s) for s in ("left", "right")}
        self.foot = {s: self._foot(s) for s in ("left", "right")}

    def rows(self, more=0.0):
        """The trunk's outline, `more` millimetres thicker."""
        h = self.how
        out = []
        for y, a, f, b, n in TRUNK:
            chest, waist, seat = np.interp(y, [1090, 1240], [0, 1]), np.interp(y, [960, 1080, 1230], [0, 1, 0]), np.interp(y, [900, 1050], [1, 0])
            by = 1 + chest * (h["chest"] - 1) + waist * (h["waist"] - 1) + seat * (h["seat"] - 1) * 0.6
            out.append((y, a * by + more, f * (1 + (by - 1) * 0.8) + more, b * (1 + (by - 1) * 0.8) - more, n))
        return out

    def _trunk(self):
        h, m, el = self.how, self.how["muscle"], sdf.ellipsoid
        c, seat = h["chest"], h["seat"]
        s = sdf.Sculpt().add(outline(self.rows()), 0.01)
        if h["belly"] > 0:
            b = h["belly"]
            s.add(el((0, 1068, 18 + 26 * b), (112 + 42 * b, 112 + 26 * b, 62 + 62 * b)), 60)
        for x in (1, -1):
            s.add(el((x * 66 * c, 1318, 62 * c), (72, 52, 26 + 16 * m)), 26)  # breast muscle
            s.add(el((x * 104 * c, 1255, -52), (40 + 16 * m, 105, 46 + 8 * m)), 34)  # under the arm, down the back
            s.add(el((x * 62, 1345, -92 * c), (62, 70, 26 + 8 * m)), 34)  # shoulder blade
            s.add(sdf.cone((x * 30, 1475, -42), (x * 140 * c, 1428, -34), 30 + 12 * m, 24 + 10 * m), 30)  # neck to shoulder
            s.add(el((x * 66 * seat, 905, -78 * seat), (74 * seat, 82, 56 * seat)), 26)  # seat
        s.add(sdf.cone((0, 1430, -28), (0, 1560, -12), 60, 52), 26)  # the neck goes on up inside the head's own
        s.cut(sdf.cone((0, 1080, -128), (0, 1340, -146), 10, 12), 26)  # spine
        s.cut(sdf.cone((0, 1210, 118 * c), (0, 1350, 122 * c), 6, 8), 24)  # breastbone
        return s

    def _arm(self, side):
        x, m, k = (1 if side == "left" else -1), self.how["muscle"], self.how["knots"]
        arm = self.sk.arm[side]
        sh, elbow, wrist, front = arm["shoulder"], arm["elbow"], arm["wrist"], np.array([0, 0, 1.0])
        up, fore = elbow - sh, wrist - elbow
        out = np.cross(front, up / np.linalg.norm(up)) * x
        thin = 1 - 0.32 * max(0.0, 1 - m)
        s = sdf.Sculpt().add(sdf.chain([sh + (-x * 34, 2, 0), sh + up * 0.2, sh + up * 0.62, elbow], [48 * thin, 42 * thin, (35 + 2 * m) * thin, 33 + 9 * k]), 0.01)
        s.add(sdf.chain([elbow, elbow + fore * 0.28, elbow + fore * 0.72, wrist], [33 + 9 * k, max((34 + 5 * m) * thin, 29), max(28 * thin, 27), 27 + 4 * k]), 14)
        s.add(sdf.ellipsoid(sh + (x * 6, -14, 2), (30 + 24 * m, 62 + 4 * m, 34 + 20 * m)), 24)  # shoulder cap
        turn = np.stack([out, up / np.linalg.norm(up), np.cross(out, up / np.linalg.norm(up))], axis=1)
        s.add(sdf.ellipsoid(sh + up * 0.58 + front * 15, (18 + 13 * m, 82, 16 + 15 * m), turn), 14)  # biceps
        s.add(sdf.ellipsoid(sh + up * 0.5 - front * 17, (18 + 13 * m, 94, 15 + 14 * m), turn), 14)  # and the one behind
        way = fore / np.linalg.norm(fore)
        turn = np.stack([np.cross(front, way) * x, way, np.cross(np.cross(front, way) * x, way)], axis=1)
        s.add(sdf.ellipsoid(elbow + fore * 0.27 + front * 9, (20 + 13 * m, 74, 20 + 14 * m), turn), 16)
        if k:
            s.add(sdf.ellipsoid(elbow - front * 16, (18 + 8 * k, 24, 20 + 6 * k)), 10)
        return s

    def _leg(self, side):
        x, m, k = (1 if side == "left" else -1), self.how["muscle"], self.how["knots"]
        hip, knee, ankle = (self.sk.head[f"{side}{n}"] for n in ("UpperLeg", "LowerLeg", "Foot"))
        up, low, el = knee - hip, ankle - knee, sdf.ellipsoid
        thin = 1 - 0.3 * max(0.0, 1 - m)
        s = sdf.Sculpt().add(sdf.chain([hip + (x * 2, -12, -8), hip + up * 0.32, hip + up * 0.72, knee], [80 * thin, 74 * thin, 58 * thin, 49 + 9 * k]), 0.01)
        s.add(sdf.chain([knee, knee + low * 0.28 + (0, 0, -8), knee + low * 0.68 + (0, 0, -4), ankle + (0, 8, 0)], [47 + 9 * k, 47 * thin, 36 * thin, 32 + 5 * k]), 14)
        s.add(el(hip + up * 0.45 + (x * 10, 0, 22), (34 + 20 * m, 160, 30 + 20 * m)), 26)  # front of the thigh
        s.add(el(hip + up * 0.42 + (-x * 14, 0, -26), (34 + 14 * m, 150, 30 + 16 * m)), 26)  # and the back of it
        s.add(el(knee + low * 0.27 + (x * 4, 0, -26), (26 + 15 * m, 98, 20 + 18 * m)), 16)  # calf
        s.add(el(knee + (0, 4, 30), (27 + 6 * k, 32, 20 + 8 * k)), 12)  # kneecap
        s.add(sdf.cone(knee + (0, -60, 26), ankle + (0, 60, 16), 14, 13), 12)  # shin
        return s

    def _foot(self, side):
        """A bare foot, flat on the floor."""
        x, k = (1 if side == "left" else -1), self.how["knots"]
        ankle = self.sk.head[f"{side}Foot"]
        c = np.array([ankle[0] + x * 3, 0.0, ankle[2]])
        el, cone = sdf.ellipsoid, sdf.cone
        s = sdf.Sculpt().add(cone(c + (0, 96, 2), c + (0, 58, 0), 32 + 4 * k, 34), 0.01)
        s.add(el(c + (0, 30, -28), (31, 31, 33)), 16)  # heel
        s.add(cone(c + (-x * 4, 62, 4), c + (-x * 5, 28, 104), 35, 24, ((1.0, 0, 0), 1.12)), 26)  # instep
        s.add(cone(c + (x * 12, 26, -8), c + (x * 24, 19, 84), 23, 18), 22)  # outer edge
        s.add(el(c + (x * 2, 22, 100), (46, 20, 28)), 18)  # ball
        for y in (1, -1):
            s.add(el(c + (y * 31, 72 - 6 * (y == x), -4), (10 + 4 * k, 15, 14)), 12)  # ankle bones
        self.nails[side] = []
        count = int(round(self.how["toes"]))
        breadth = 86.0
        for i in range(count):
            t = i / max(count - 1, 1)  # from the big toe outwards
            big = 1 - np.clip(t * 4, 0, 1)
            r = breadth / count * 0.5 * (1.18 if count > 3 else 1.0) * (1 + 0.32 * big * (count > 3)) * (1 - 0.16 * t)
            r = min(r, 17.0)
            base = c + (x * (-31 + 66 * t), 19, 112 - 26 * t)
            reach = 52 - 14 * t
            tip = base + (x * (-2 + 6 * t), r - 19 + 1, reach)
            joint = (base + tip) / 2 + (0, 5 + 5 * k, 0)
            s.add(sdf.chain([base, joint, tip], [r * 1.04, r * (1 + 0.16 * k), r * 0.92]), 7)
            way = (tip - joint) / np.linalg.norm(tip - joint)
            up = np.array([0, 1.0, 0]) - way * way[1]
            self.nails[side].append((tip + up * r * 0.6 + way * r * 0.2, way, up / np.linalg.norm(up), r * 0.8))
        return lambda p: np.maximum(s(p), -p[:, 1])

    def body(self, p):
        """All of it but the hands, the feet and the head."""
        out = self.trunk(p)
        for side in ("left", "right"):
            out = sdf.smin(sdf.smin(out, self.arm[side](p), 26), self.leg[side](p), 14)
        return out

    def limb(self, p, side):
        """A leg going over into its foot."""
        return sdf.smin(self.leg[side](p), self.foot[side](p), 14)
