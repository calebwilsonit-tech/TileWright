# SPDX-License-Identifier: GPL-3.0-or-later
"""A body built from rings: each limb, finger and the trunk is a tube swept along the skeleton's own joints, with the
style deciding how many sides and rings, how thick, and where one garment ends. Weights come from where a ring sits on
its bones, so any proportions deform the same way. Millimetres, floor origin."""

import math

import numpy as np

from . import body as body_maker
from . import geometry as g
from . import skeleton as sk_names


def _unit(v):
    return v / max(float(np.linalg.norm(v)), 1e-9)


class Lofter:
    def __init__(self, skeleton, look, neck, seed, girth=1.0):
        """`neck`: (half width, half depth, centre) of the bottom of the head's neck."""
        self.sk, self.look, self.loft, self.seed = skeleton, look, look["loft"], seed
        self.neck = neck
        self.scale = (skeleton.height / 1800.0) ** 0.6
        self.r = self.scale * girth
        self.pieces = {}  # material -> list of (verts, faces, weights)

    # --- the sweep ----------------------------------------------------------------------------------------------------

    def tube(self, stations, material, sides, front=(0, 0, 1), caps=(True, True), power=None, knots=None):
        """`stations`: (centre, radius across, radius along `front`, {bone: weight}). `material` is a name, or a
        function of the station index giving the name of the band that starts there."""
        power = power or self.loft["power"]
        points = [np.asarray(s[0], float) for s in stations]
        knots = self.loft.get("knots", 0.0) if knots is None else knots
        verts, weights = [], []
        for i, (centre, across, deep, bones) in enumerate(stations):
            axis = _unit(points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)])
            v = np.asarray(front, float) - axis * float(np.dot(front, axis))
            v = _unit(v if np.linalg.norm(v) > 1e-4 else np.cross(axis, (1.0, 0, 0)))
            u = np.cross(v, axis)
            for j in range(sides):
                turn = (j + 0.5) / sides * 2 * math.pi
                c, s = math.cos(turn), math.sin(turn)
                norm = (abs(c) ** power + abs(s) ** power) ** (-1 / power)
                wobble = 1.0
                if knots:
                    wobble += knots * (float(g.value_noise(np.array([points[i] / 37.0 + (j * 1.7, 0, 0)]), self.seed)[0]) - 0.5) * 2
                verts.append(points[i] + (u * c * across + v * s * deep) * norm * wobble)
                weights.append(bones)
        faces, names = [], []
        for i in range(len(stations) - 1):
            name = material(i) if callable(material) else material
            for j in range(sides):
                a, b = i * sides + j, i * sides + (j + 1) % sides
                faces.append([a, b, b + sides, a + sides])
                names.append(name)
        for end, ring, order in ((caps[0], 0, -1), (caps[1], len(stations) - 1, 1)):
            if not end:
                continue
            axis = _unit(points[ring] - points[ring - order])
            tip = len(verts)
            verts.append(points[ring] + axis * min(stations[ring][1], stations[ring][2]) * 0.45)
            weights.append(stations[ring][3])
            name = material(min(ring, len(stations) - 2)) if callable(material) else material
            for j in range(sides):
                a, b = ring * sides + j, ring * sides + (j + 1) % sides
                faces.append([a, b, tip] if order > 0 else [b, a, tip])
                names.append(name)
        verts = np.array(verts)
        # outward faces whatever way the tube was swept
        volume = sum(float(np.dot(verts[f[0]], np.cross(verts[f[i]], verts[f[i + 1]]))) for f in faces for i in range(1, len(f) - 1))
        if volume < 0:
            faces = [f[::-1] for f in faces]
        for name in set(names):
            mine = [f for f, n in zip(faces, names) if n == name]
            ids = sorted({v for f in mine for v in f})
            index = {v: i for i, v in enumerate(ids)}
            self.pieces.setdefault(name, []).append((verts[ids], [[index[v] for v in f] for f in mine], [weights[v] for v in ids]))

    def path(self, joints, radii, extra):
        """Stations along a chain of joints: `radii` one (across, deep, bones) per joint, `extra` rings between each."""
        out = []
        for i in range(len(joints) - 1):
            a, b = np.asarray(joints[i], float), np.asarray(joints[i + 1], float)
            for k in range(extra + 1):
                t = k / (extra + 1)
                (ra, da, wa), (rb, db, wb) = radii[i], radii[i + 1]
                bones = {n: wa.get(n, 0) * (1 - t) + wb.get(n, 0) * t for n in {*wa, *wb}}
                out.append((a + (b - a) * t, ra + (rb - ra) * t, da + (db - da) * t, bones))
        out.append((np.asarray(joints[-1], float), *radii[-1]))
        return out

    # --- the parts of a body ------------------------------------------------------------------------------------------

    def trunk(self):
        sk, loft, r = self.sk, self.loft, self.r
        head = sk.head
        hips, shoulder = head["hips"][1], head["leftUpperArm"]
        hip_half = abs(head["leftUpperLeg"][0]) + loft["leg"][0] * r * 0.86
        shoulder_half = abs(shoulder[0])
        neck_w, neck_d, neck_at = self.neck
        low = head["leftUpperLeg"][1] - 40 * self.scale
        top = neck_at[1] + 34 * self.scale
        arm_top = loft["arm"][0] * r  # the shoulders slope over the tops of the arms, so neither stands proud of the other
        chest_y = head["upperChest"][1]
        depth = loft["depth"]
        # height, half width, half depth, how far forward the middle sits
        rows = [
            (low, hip_half * 0.82, hip_half * depth * 0.82, -6),
            (hips, hip_half * 1.0, hip_half * depth, -6),
            (head["spine"][1] + 30 * self.scale, hip_half * loft["waist"], hip_half * depth * loft["waist"], -4),
            (chest_y - 40 * self.scale, shoulder_half * loft["chest"], shoulder_half * depth * 1.05 * loft["chest"], -4),
            (shoulder[1] - 8 * self.scale, shoulder_half * 1.02, shoulder_half * depth * 0.86, -10),
            (shoulder[1] + arm_top * 0.78, shoulder_half * 0.9, max(neck_d * 1.2, shoulder_half * depth * 0.72), (neck_at[2] - 10) / 2),
            (shoulder[1] + arm_top * 1.16, max(neck_w * 1.3, shoulder_half * 0.52), max(neck_d * 1.1, shoulder_half * depth * 0.56), neck_at[2]),
            (top, neck_w * 1.02, neck_d * 1.02, neck_at[2]),
        ]
        ys = [row[0] for row in rows]
        ys = [max(y, ys[i - 1] + 4) if i else y for i, y in enumerate(ys)]
        extra = loft["rings"]
        samples = [ys[i] + (ys[i + 1] - ys[i]) * k / (extra + 1) for i in range(len(ys) - 1) for k in range(extra + 1)] + [ys[-1]]
        spine = body_maker.Body(sk).spine_weights
        stations = []
        belt = head["spine"][1] - 25 * self.scale
        samples = sorted({*samples, belt})  # the shirt and trousers meet under the belt, however few rings there are
        for y in samples:
            width, deep, z = (float(np.interp(y, ys, [row[i] for row in rows])) for i in (1, 2, 3))
            w = spine(np.array([[0.0, y, 0.0]]))[0]
            bones = {sk.names[i]: float(w[i]) for i in np.nonzero(w)[0]}
            stations.append((np.array([0.0, y, z]), width, deep, bones))
        self.tube(stations, lambda i: "trousers" if samples[i] < belt else "top", loft["sides"], caps=(True, False), knots=loft.get("knots", 0.0) * 0.3)
        self.waist = (belt, float(np.interp(belt, ys, [r_[1] for r_ in rows])), float(np.interp(belt, ys, [r_[2] for r_ in rows])), spine(np.array([[0.0, belt, 0.0]]))[0])
        # the belt and collar stand proud, so the clothes read as layers
        y, width, deep, w = self.waist
        bones = {sk.names[i]: float(w[i]) for i in np.nonzero(w)[0]}
        band = [(np.array([0.0, y + dy * self.scale, -5]), width * k, deep * k, bones) for dy, k in ((-22, 1.0), (-18, 1.06 + loft.get("knots", 0.0) * 0.5), (16, 1.06 + loft.get("knots", 0.0) * 0.5), (20, 1.0))]
        self.tube(band, "belt", loft["sides"], caps=(False, False), knots=0.0)
        if loft["collar"]:
            z = neck_at[2]
            ring = [(np.array([0.0, top + dy * self.scale, z]), neck_w * k, neck_d * k, {"upperChest": 1.0}) for dy, k in ((-18, 1.3), (-2, 1.36), (16, 1.16), (12, 1.0))]
            self.tube(ring, "under", loft["sides"], caps=(False, False))

    def arm(self, side):
        sk, loft, r = self.sk, self.loft, self.r
        sh, el, wr = sk.head[f"{side}UpperArm"], sk.head[f"{side}LowerArm"], sk.head[f"{side}Hand"]
        top, bicep, elbow, fore, wrist = (x * r for x in loft["arm"])
        upper, lower, hand, shoulder = f"{side}UpperArm", f"{side}LowerArm", f"{side}Hand", f"{side}Shoulder"
        sign = 1 if side == "left" else -1
        joints = [sh + (-sign * top * 0.9, -top * 0.35, 0), sh + (-sign * top * 0.26, -top * 0.14, 0), sh + (el - sh) * 0.45, el - (el - sh) * 0.14, el, el + (wr - el) * 0.16, el + (wr - el) * 0.42, wr]
        radii = [
            (top * 0.7, top * 0.7, {"upperChest": 0.6, shoulder: 0.4}),
            (top * 0.92, top * 0.92, {shoulder: 0.35, upper: 0.65}),
            (bicep, bicep, {upper: 1.0}),
            (elbow * 1.05, elbow * 1.05, {upper: 0.85, lower: 0.15}),
            (elbow, elbow, {upper: 0.5, lower: 0.5}),
            (elbow * 1.04, elbow * 1.04, {upper: 0.15, lower: 0.85}),
            (fore, fore * 0.95, {lower: 1.0}),
            (wrist, wrist * 0.85, {lower: 0.6, hand: 0.4}),
        ]
        stations = self.path(joints, radii, loft["rings"])
        length = np.linalg.norm(el - sh) + np.linalg.norm(wr - el)
        along = [0.0]
        for a, b in zip(stations[:-1], stations[1:]):
            along.append(along[-1] + float(np.linalg.norm(b[0] - a[0])))
        cut = loft["sleeve"] * length + top * 0.7
        # the sleeve's edge: a hem ring that steps down to bare skin
        i = next(i for i, d in enumerate(along) if d >= cut)
        t = (cut - along[i - 1]) / max(along[i] - along[i - 1], 1e-6)
        at = stations[i - 1][0] + (stations[i][0] - stations[i - 1][0]) * t
        rx = stations[i - 1][1] + (stations[i][1] - stations[i - 1][1]) * t
        ry = stations[i - 1][2] + (stations[i][2] - stations[i - 1][2]) * t
        flare = loft["flare"]
        ragged = loft.get("ragged", 0.0) * self.scale
        axis = _unit(stations[i][0] - stations[i - 1][0])
        sleeve = stations[:i] + [(at, rx * 1.1 * flare, ry * 1.1 * flare, stations[i][3]), (at + axis * (2 + ragged * 0.4), rx * 1.16 * flare, ry * 1.16 * flare, stations[i][3])]
        self.tube(sleeve, "top", loft["sides"], caps=(True, False))
        bare = [(at - axis * 12, rx * 0.9, ry * 0.9, stations[i - 1][3]), (at + axis * 3, rx * 0.93, ry * 0.93, stations[i][3])] + stations[i:]
        self.tube(bare, "skin", loft["sides"], caps=(False, False))

    def hand(self, side):
        sk, loft = self.sk, self.loft
        wrist = sk.head[f"{side}Hand"]
        middle = sk.head[f"{side}MiddleProximal"]
        along = _unit(middle - wrist)
        across = _unit(sk.head[f"{side}IndexProximal"] - sk.head[f"{side}LittleProximal"])
        flat = _unit(np.cross(along, across))
        size = float(np.linalg.norm(middle - wrist)) / 93.0
        wide, thick, finger = (x * size for x in loft["hand"])
        hand = f"{side}Hand"
        palm = [
            (wrist - along * 14 * size, wide * 0.62, thick * 1.02, {f"{side}LowerArm": 0.4, hand: 0.6}),
            (wrist + along * 24 * size, wide * 0.92, thick * 1.1, {hand: 1.0}),
            (wrist + along * 62 * size, wide * 1.06, thick, {hand: 1.0}),
            (middle + along * 3 * size, wide, thick * 0.82, {hand: 1.0}),
        ]
        self.tube(palm, "skin", max(6, loft["finger"] + 2), front=flat, power=2.6)
        sides = loft["finger"]
        for name in ("Index", "Middle", "Ring", "Little", "Thumb"):
            joints = ("Metacarpal", "Proximal", "Distal") if name == "Thumb" else ("Proximal", "Intermediate", "Distal")
            bones = [f"{side}{name}{j}" for j in joints]
            points = [sk.head[b] for b in bones] + [sk.tail[bones[-1]]]
            points = [points[0] - _unit(points[1] - points[0]) * finger * 0.9] + points
            r = finger * (1.45 if name == "Thumb" else 0.9 if name == "Little" else 1.0)
            radii = [
                (r * 1.12, r * 1.12, {hand: 0.7, bones[0]: 0.3}),
                (r * 1.08, r * 1.08, {hand: 0.35, bones[0]: 0.65}),
                (r * 0.96, r * 0.96, {bones[0]: 0.5, bones[1]: 0.5}),
                (r * 0.88, r * 0.88, {bones[1]: 0.5, bones[2]: 0.5}),
                (r * 0.72, r * 0.68, {bones[2]: 1.0}),
            ]
            self.tube(self.path(points, radii, 1 if loft["rings"] > 2 else 0), "skin", sides, front=flat, caps=(False, True))

    def leg(self, side):
        sk, loft, r = self.sk, self.loft, self.r
        hip, knee, ankle = sk.head[f"{side}UpperLeg"], sk.head[f"{side}LowerLeg"], sk.head[f"{side}Foot"]
        thigh, kneer, calf, cuff = (x * r for x in loft["leg"])
        upper, lower, foot = f"{side}UpperLeg", f"{side}LowerLeg", f"{side}Foot"
        joints = [hip + (0, 50 * self.scale, 0), hip, hip + (knee - hip) * 0.45, knee - (knee - hip) * 0.12, knee, knee + (ankle - knee) * 0.14, knee + (ankle - knee) * 0.42, ankle]
        radii = [
            (thigh * 0.8, thigh * 0.8, {"hips": 1.0}),
            (thigh, thigh, {"hips": 0.45, upper: 0.55}),
            (thigh * 0.84, thigh * 0.86, {upper: 1.0}),
            (kneer * 1.02, kneer * 1.02, {upper: 0.85, lower: 0.15}),
            (kneer, kneer, {upper: 0.5, lower: 0.5}),
            (kneer * 0.98, kneer * 0.98, {upper: 0.15, lower: 0.85}),
            (calf, calf * 1.06, {lower: 1.0}),
            (cuff, cuff, {lower: 0.55, foot: 0.45}),
        ]
        stations = self.path(joints, radii, loft["rings"])
        boot = ankle[1] + loft["bootTop"] * (knee[1] - ankle[1]) * 0.45
        ragged = loft.get("ragged", 0.0) * self.scale
        if loft["bootTop"] <= 0:  # bare shins and feet below torn trousers
            boot = ankle[1] + (knee[1] - ankle[1]) * 0.55
        # a ring of the leg exactly where the trousers end, so that the colour changes there and not a ring higher
        i = next((i for i, s in enumerate(stations) if s[0][1] < boot), len(stations) - 1)
        at, above = stations[i], stations[i - 1]
        t = float(np.clip((above[0][1] - boot) / max(above[0][1] - at[0][1], 1e-6), 0, 1))
        mid = above[0] + (at[0] - above[0]) * t
        bones = {n: above[3].get(n, 0) * (1 - t) + at[3].get(n, 0) * t for n in {*above[3], *at[3]}}
        cut = stations[:i] + [(mid, above[1] + (at[1] - above[1]) * t, above[2] + (at[2] - above[2]) * t, bones)] + stations[i:]
        y = [s[0][1] for s in cut]
        self.tube(cut, lambda j: ("skin" if loft["bootTop"] <= 0 else "boots") if y[j + 1] < mid[1] - 1 else "trousers", loft["sides"], caps=(True, True))
        # the trouser hem
        flare = loft["flare"]
        hem = [(mid + (0, 26 * self.scale, 0), above[1] * 1.02, above[2] * 1.02, above[3]), (mid + (0, 4, 0), at[1] * 1.14 * flare, at[2] * 1.14 * flare, at[3]), (mid - (0, 6 + ragged, 0), at[1] * 1.12 * flare, at[2] * 1.12 * flare, at[3])]
        self.tube(hem, "trousers", loft["sides"], caps=(False, False))

    def foot(self, side):
        sk, loft = self.sk, self.loft
        ankle, ball, toe = sk.head[f"{side}Foot"], sk.head[f"{side}Toes"], sk.tail[f"{side}Toes"]
        size = float(np.linalg.norm(toe - ankle)) / 185.0
        half, high, length = (x * size for x in loft["foot"])
        bare = loft["bootTop"] <= 0
        material = "skin" if bare else "boots"
        foot, toes, shin = f"{side}Foot", f"{side}Toes", f"{side}LowerLeg"
        back = ankle[2] - length * 0.24
        x = ankle[0]
        spots = [  # along the foot (share of its length), width, height, bones
            (0.0, 0.55, 0.6, {foot: 1.0}), (0.1, 0.84, 0.88, {foot: 1.0}), (0.34, 0.86, 1.0, {foot: 1.0}), (0.58, 0.98, 0.74, {foot: 0.8, toes: 0.2}),
            (0.76, 1.04, 0.6, {foot: 0.3, toes: 0.7}), (0.92, 0.9, 0.52, {toes: 1.0}), (1.0, 0.5, 0.34, {toes: 1.0}),
        ]
        if bare:  # a bare foot ends at the ball and goes on as toes
            spots = spots[:5]
        stations = [(np.array([x + (ball[0] - ankle[0]) * t, high * h / 2 + 2, back + length * t]), half * w, high * h / 2, bones) for t, w, h, bones in spots]
        if bare:
            inner = -1 if side == "left" else 1  # towards the other foot, where the big toe is
            for k, (thick, long) in enumerate(((0.36, 1.12), (0.25, 1.08), (0.23, 1.02), (0.21, 0.95))):
                across = inner * half * (0.7 - 0.47 * k)
                r = half * thick
                toe_line = [(np.array([x + (ball[0] - ankle[0]) * t + across * spread, r * lift + 2, back + length * t]), r * size_, r * size_ * 0.92, {toes: 1.0})
                            for t, spread, lift, size_ in ((0.66, 0.85, 1.25, 1.05), (0.84, 1.0, 1.05, 1.0), (long - 0.04, 1.1, 0.9, 0.92), (long, 1.12, 0.8, 0.62))]
                self.tube(toe_line, "skin", loft["finger"], front=(0, 1, 0))  # the start can show beside the foot
        self.tube(stations, material, loft["sides"] + (loft["sides"] % 2), front=(0, 1, 0), power=2.8)
        collar = [(np.array([x, y, ankle[2] + 4]), loft["leg"][3] * self.r * k, loft["leg"][3] * self.r * k * 1.08, {foot: 1.0 - s, shin: s}) for y, k, s in ((high * 0.45, 1.16, 0.0), (ankle[1] + 16 * size, 1.06, 0.45), (ankle[1] + 40 * size, 0.9 if bare else 1.02, 0.8))]  # bare: the top goes inside the shin
        self.tube(collar, material, loft["sides"], caps=(False, False))
        if not bare:
            sole = [(np.array([s[0][0], 7 * size, s[0][2]]), s[1] * 1.08, 7 * size, s[3]) for s in stations]
            self.tube(sole, "sole", loft["sides"] + (loft["sides"] % 2), front=(0, 1, 0), power=3.2)

    def build(self):
        """The parts by material, each bound to the skeleton."""
        self.trunk()
        for side in ("left", "right"):
            self.arm(side)
            self.hand(side)
            self.leg(side)
            self.foot(side)
        index = self.sk.index
        out = []
        for name, pieces in self.pieces.items():
            verts, faces, weights, offset = [], [], [], 0
            for v, f, w in pieces:
                verts.append(v)
                faces += [[i + offset for i in face] for face in f]
                weights += w
                offset += len(v)
            part = g.Part(name, np.concatenate(verts), faces, [np.zeros((len(f), 2)) for f in faces])
            table = self.sk.weights(len(part.verts))
            for row, bones in enumerate(weights):
                for bone, value in bones.items():
                    table[row, index[bone]] = value
            part.weights = table / np.maximum(table.sum(axis=1, keepdims=True), 1e-9)
            out.append(part)
        return out


def paint(part, height, surface, colour, seed):
    """A colour for every corner of every face: the style's gradient up the body and its mottling."""
    base = np.array([int(colour[i : i + 2], 16) / 255 for i in (1, 3, 5)])
    shade = 1 - surface["gradient"] * (1 - np.clip(part.verts[:, 1] / height, 0, 1)) + surface["gradient"] * 0.3
    mottle = surface["mottle"]
    corners = []
    for n, f in enumerate(part.faces):
        k = shade[f]
        if surface["flat"] and mottle:  # one tone to a facet
            centre = part.verts[f].mean(axis=0)
            k = np.full(len(f), k.mean() * (1 + mottle * (float(g.value_noise(np.array([centre / 23.0]), seed)[0]) - 0.5) * 2))
        elif mottle:
            k = k * (1 + mottle * (g.value_noise(part.verts[f] / 46.0, seed) - 0.5) * 2)
        corners.append(np.clip(base[None, :] * np.asarray(k)[:, None], 0, 1))
    return np.concatenate(corners)
