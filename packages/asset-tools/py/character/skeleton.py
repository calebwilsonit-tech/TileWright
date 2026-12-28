# SPDX-License-Identifier: GPL-3.0-or-later
"""The humanoid skeleton and where its joints are for a given body. Millimetres, floor origin, Y up, facing +Z,
the character's left at +X. Bone names are the usual humanoid ones (the VRM set), plus a jaw and two eyes."""

import numpy as np

A_POSE = np.array([0.643, -0.766, 0.0])  # the left arm, 40 degrees from hanging
UPPER_ARM, FOREARM = 300.0, 262.0

FINGERS = {
    # knuckle (along the hand, towards the thumb side, towards the palm), the three bone lengths, spread, radius
    "Index": ((90.0, 23.0, 0.0), (40.0, 25.0, 22.0), 0.06, 10.0),
    "Middle": ((93.0, 3.0, 0.0), (45.0, 29.0, 23.0), 0.0, 10.2),
    "Ring": ((88.0, -17.0, 0.0), (41.0, 27.0, 23.0), -0.06, 9.6),
    "Little": ((78.0, -35.0, 0.0), (32.0, 21.0, 20.0), -0.13, 8.4),
}
THUMB = ((22.0, 24.0, 8.0), (46.0, 32.0, 26.0), ((0.72, 0.66, 0.2), (0.86, 0.46, 0.2), (0.9, 0.4, 0.16)), 12.6)

SPINE = ("hips", "spine", "chest", "upperChest", "neck", "head")


def _unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


class Skeleton:
    """The base body every character is modelled on; proportions.py moves it to the asked shape."""

    def __init__(self):
        ex = 31.5
        self.scale, self.build, self.height = 1.0, 1.0, 1800.0
        k, w = self.scale, self.build
        # the head keeps its own size: it is placed by the eyes, a fixed way below the crown
        self.head_offset = np.array([0.0, self.height - 134.0, 70.0])
        self.names, self.parent, self.head, self.tail = [], {}, {}, {}

        def bone(name, parent, head, tail):
            self.names.append(name)
            self.parent[name] = parent
            self.head[name] = np.asarray(head, float)
            self.tail[name] = np.asarray(tail, float)

        def at(x, y, z):
            return np.array([x * w * k, y * k, z * k])

        crown = self.head_offset + (0, -85, -75)
        neck = np.array([0.0, self.head_offset[1] - 200, -8.0 * k])
        bone("hips", None, at(0, 975, -5), at(0, 1065, -5))
        bone("spine", "hips", at(0, 1065, -5), at(0, 1185, -12))
        bone("chest", "spine", at(0, 1185, -12), at(0, 1315, -18))
        bone("upperChest", "chest", at(0, 1315, -18), neck)
        bone("neck", "upperChest", neck, crown)
        bone("head", "neck", crown, crown + (0, 130, 0))

        self.arm = {}
        for side, s in (("left", 1.0), ("right", -1.0)):
            shoulder = at(s * 176, 1416, -20)
            along = A_POSE * (s, 1, 1)
            elbow = shoulder + along * UPPER_ARM * k + (0, 0, -6)
            fore = _unit(along + (0, 0, 0.07))
            wrist = elbow + fore * FOREARM * k
            thumb = _unit(np.array([0.0, 0.0, 1.0]) - fore * fore[2])
            palm = _unit(np.cross(thumb, fore) * s)
            if palm[0] * s > 0:
                palm = -palm
            self.arm[side] = {"shoulder": shoulder, "elbow": elbow, "wrist": wrist, "u": fore, "t": thumb, "n": palm}
            bone(f"{side}Shoulder", "upperChest", at(s * 22, 1420, -2), shoulder)
            bone(f"{side}UpperArm", f"{side}Shoulder", shoulder, elbow)
            bone(f"{side}LowerArm", f"{side}UpperArm", elbow, wrist)

            def hand(p, wrist=wrist, fore=fore, thumb=thumb, palm=palm):
                return wrist + (fore * p[0] + thumb * p[1] + palm * p[2]) * k

            middle = FINGERS["Middle"][0]
            bone(f"{side}Hand", f"{side}LowerArm", wrist, hand(middle))
            base, lengths, directions, _ = THUMB
            joint = np.array(base)
            parent = f"{side}Hand"
            for name, length, direction in zip(("Metacarpal", "Proximal", "Distal"), lengths, directions):
                end = joint + _unit(direction) * length
                bone(f"{side}Thumb{name}", parent, hand(joint), hand(end))
                parent, joint = f"{side}Thumb{name}", end
            for finger, (knuckle, lengths, spread, _) in FINGERS.items():
                joint = np.array(knuckle)
                parent = f"{side}Hand"
                direction = _unit((1.0, spread, 0.0))
                for i, (name, length) in enumerate(zip(("Proximal", "Intermediate", "Distal"), lengths)):
                    # a relaxed hand: each joint bends a little further into the palm
                    bent = _unit(direction + (0, 0, 0.09 * (i + 1)))
                    end = joint + bent * length
                    bone(f"{side}{finger}{name}", parent, hand(joint), hand(end))
                    parent, joint = f"{side}{finger}{name}", end

            bone(f"{side}UpperLeg", "hips", at(s * 92, 945, 0), at(s * 98, 520, 8))
            bone(f"{side}LowerLeg", f"{side}UpperLeg", at(s * 98, 520, 8), at(s * 102, 88, -20))
            bone(f"{side}Foot", f"{side}LowerLeg", at(s * 102, 88, -20), at(s * 108, 28, 100))
            bone(f"{side}Toes", f"{side}Foot", at(s * 108, 28, 100), at(s * 111, 24, 175))

        o = self.head_offset
        bone("jaw", "head", o + (0, -14, -84), o + (0, -100, 5))
        for side, s in (("left", 1.0), ("right", -1.0)):
            bone(f"{side}Eye", "head", o + (s * ex, 0, 0), o + (s * ex, 0, 24))
        self.index = {n: i for i, n in enumerate(self.names)}
        self.crown = 1800.0  # the top of the head

    def fit_head(self, joints, crown):
        """Take the joints of the head the character wears: {bone: (head, tail)} for neck, head, jaw and the eyes."""
        for name, (head, tail) in joints.items():
            self.head[name], self.tail[name] = np.asarray(head, float), np.asarray(tail, float)
        self.tail["upperChest"] = self.head["neck"]
        self.crown = float(crown)

    def weights(self, count):
        return np.zeros((count, len(self.names)))

    def rigid(self, name, count):
        w = self.weights(count)
        w[:, self.index[name]] = 1
        return w
