# SPDX-License-Identifier: GPL-3.0-or-later
"""The one skeleton every body has, whatever it looks like: the usual humanoid bones (the VRM names), a jaw and two eyes. A character with
three fat fingers or none still has all of them, so any clip, pose or motion capture made for one character moves every other one."""

import numpy as np

FINGERS = ("Index", "Middle", "Ring", "Little")
JOINTS = ("Proximal", "Intermediate", "Distal")
THUMB = ("ThumbMetacarpal", "ThumbProximal", "ThumbDistal")
SPINE = {"hips": None, "spine": "hips", "chest": "spine", "upperChest": "chest", "neck": "upperChest", "head": "neck", "jaw": "head", "leftEye": "head", "rightEye": "head"}
ARM = {"Shoulder": "upperChest", "UpperArm": "Shoulder", "LowerArm": "UpperArm", "Hand": "LowerArm"}
LEG = {"UpperLeg": "hips", "LowerLeg": "UpperLeg", "Foot": "LowerLeg", "Toes": "Foot"}


def hand_parents():
    out, last = {}, "Hand"
    for n in THUMB:
        out[n], last = last, n
    for f in FINGERS:
        last = "Hand"
        for j in JOINTS:
            out[f + j], last = last, f + j
    return out


HAND = hand_parents()


def parents(arms=True, legs=True):
    """{bone: its parent}, parents before children."""
    out = dict(SPINE)
    for side in ("left", "right"):
        for table in ([ARM, HAND] if arms else []) + ([LEG] if legs else []):
            for bone, up in table.items():
                out[side + bone] = up if up in SPINE else side + up
    return out


NAMES = tuple(parents())


def unit(v):
    v = np.asarray(v, float)
    return v / max(np.linalg.norm(v), 1e-9)


class HandPlan:
    """Where everything in a left hand is: it hangs from `wrist` along `way`, its thumb towards `thumb`. `size`: half its thickness, half its
    length, half its breadth. `count`: how many fingers it shows."""

    LENGTHS = {1: (1.0,), 2: (1.0, 0.95), 3: (0.95, 1.0, 0.86), 4: (0.92, 1.0, 0.94, 0.76)}

    def __init__(self, wrist, way, size, count=4, thumb=(0.0, 0.0, 1.0)):
        self.wrist, self.way, self.size = np.asarray(wrist, float), unit(way), np.asarray(size, float)
        self.palm = unit(np.cross(self.way, thumb))
        self.thumb = np.cross(self.palm, self.way)
        thick, long, broad = self.size
        self.count = max(1, min(4, count))
        self.radius = 0.86 * broad / self.count
        self.chains = {}
        lengths = self.LENGTHS[self.count]
        for i, f in enumerate(FINGERS):
            k = min(i, self.count - 1)
            place = 1 - 2 * k / (self.count - 1) if self.count > 1 else 0.0
            start = self.at(0.94 * long - 0.1 * long * abs(place) * (place < 0), 0, place * (broad - self.radius))
            self.chains[f] = self._chain(start, unit(self.way + self.thumb * 0.09 * place), 1.02 * long * lengths[k], (0.45, 0.3, 0.25))
        self.chains["Thumb"] = self._chain(self.at(0.24 * long, 0.12 * thick, 0.62 * broad), unit(self.way * 0.74 + self.thumb * 0.62 + self.palm * 0.24), 1.02 * long, (0.42, 0.32, 0.26), 0.03)

    def at(self, along, palm, thumb):
        return self.wrist + self.way * along + self.palm * palm + self.thumb * thumb

    def _chain(self, start, way, length, shares, curl=0.1):
        out, at = [start], start
        for i, share in enumerate(shares):
            at = at + unit(way + self.palm * curl * (i + 0.5)) * length * share
            out.append(at)
        return np.array(out)

    def bones(self):
        """{bone without its side: (head, tail)}."""
        out = {"Hand": (self.wrist, self.chains["Middle"][0])}
        for f, chain in self.chains.items():
            for i, name in enumerate(THUMB if f == "Thumb" else [f + j for j in JOINTS]):
                out[name] = (chain[i], chain[i + 1])
        return out
