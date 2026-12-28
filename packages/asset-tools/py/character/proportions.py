# SPDX-License-Identifier: GPL-3.0-or-later
"""Body proportions as parameters. Everything is modelled once on the base skeleton; this moves the joints to the
asked proportions and carries every mesh and face shape along by its own bone weights. So one recipe gives a tall
athlete, a squat cartoon or anything between, with the same bones, weights and shapes."""

import copy

import numpy as np

DEFAULTS = {
    "height": 1800.0,  # crown to floor, mm
    "headSize": 1.0,
    "neckLength": 1.0,
    "neckGirth": 1.0,
    "torsoLength": 1.0,
    "legLength": 1.0,
    "armLength": 1.0,
    "shoulderWidth": 1.0,
    "hipWidth": 1.0,
    "handSize": 1.0,
    "footSize": 1.0,
    "girth": 1.0,  # how thick the trunk and limbs are
}

_CROWN = 1800.0  # the top of the base head
_LIMBS = ("UpperArm", "LowerArm", "UpperLeg", "LowerLeg")
_HANDS = ("Hand", "Thumb", "Index", "Middle", "Ring", "Little")


class Proportions:
    def __init__(self, base, settings=None):
        p = {**DEFAULTS, **(settings or {})}
        self.settings, self.base = p, base
        girth = float(p["girth"])
        a = {}
        for name in base.names:
            bone = name[4:] if name.startswith("left") else name[5:] if name.startswith("right") else name
            if name in ("head", "jaw", "leftEye", "rightEye"):
                m = np.eye(3) * p["headSize"]
            elif name == "neck":
                m = np.diag((p["neckGirth"] * girth, p["neckLength"], p["neckGirth"] * girth))
            elif name == "hips":
                m = np.diag((p["hipWidth"] * girth, p["torsoLength"], girth))
            elif name in ("spine", "chest"):
                wide = (p["hipWidth"] + p["shoulderWidth"]) / 2 if name == "spine" else p["shoulderWidth"]
                m = np.diag((wide * girth, p["torsoLength"], girth))
            elif name == "upperChest" or bone == "Shoulder":
                m = np.diag((p["shoulderWidth"] * girth, p["torsoLength"], girth))
            elif bone in _LIMBS:
                along = base.tail[name] - base.head[name]
                along = along / np.linalg.norm(along)
                length = p["armLength"] if "Arm" in bone else p["legLength"]
                m = np.eye(3) * girth + np.outer(along, along) * (length - girth)
            elif bone.startswith(_HANDS):
                m = np.eye(3) * p["handSize"]
            else:  # feet and toes
                m = np.eye(3) * p["footSize"]
            a[name] = m

        head = {"hips": base.head["hips"] * (1, p["legLength"], 1)}
        for name in base.names:
            parent = base.parent[name]
            if parent:
                head[name] = head[parent] + a[parent] @ (base.head[name] - base.head[parent])
        floor = min(head[f"{s}Foot"][1] - a[f"{s}Foot"][1, 1] * base.head[f"{s}Foot"][1] for s in ("left", "right"))
        for name in head:
            head[name] = head[name] - (0, floor, 0)
        top = head["head"][1] + a["head"][1, 1] * (_CROWN - base.head["head"][1])
        k = float(p["height"]) / top
        self.a = np.stack([a[n] * k for n in base.names])
        self.to = np.stack([head[n] * k for n in base.names])
        self.origin = np.stack([base.head[n] for n in base.names])

        self.skeleton = copy.copy(base)
        self.skeleton.head = {n: self.to[i] for i, n in enumerate(base.names)}
        self.skeleton.tail = {n: self.to[i] + self.a[i] @ (base.tail[n] - base.head[n]) for i, n in enumerate(base.names)}
        self.skeleton.height = float(p["height"])

    def apply(self, part):
        """Move a bound part, and its shapes, to the new proportions."""
        w = part.weights / np.maximum(part.weights.sum(axis=1, keepdims=True), 1e-9)
        linear = np.einsum("vb,bij->vij", w, self.a)
        shift = w @ (self.to - np.einsum("bij,bj->bi", self.a, self.origin))
        part.verts = np.einsum("vij,vj->vi", linear, part.verts) + shift
        part.morphs = {n: np.einsum("vij,vj->vi", linear, d) for n, d in part.morphs.items()}
        if part.normals is not None:
            normals = np.einsum("vij,vj->vi", np.linalg.inv(linear).transpose(0, 2, 1), part.normals)
            part.normals = normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9)

    def leg(self):
        """Leg length against the base body, which sets the pace of the walk."""
        s = self.skeleton
        return float((s.head["leftUpperLeg"][1] - s.head["leftFoot"][1]) / (self.base.head["leftUpperLeg"][1] - self.base.head["leftFoot"][1]))
