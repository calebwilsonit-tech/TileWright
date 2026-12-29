# SPDX-License-Identifier: GPL-3.0-or-later
"""What every head is, whatever it looks like and however it is made. The ways of making one share this and nothing else: the names of the 52 face shapes, the bones, and
where the head stands. Millimetres, +Y up, +Z the way the face looks, +X the character's left, origin midway between the eyes."""

import numpy as np

SIDED = (
    "browDown", "browOuterUp", "cheekSquint", "eyeBlink", "eyeLookDown", "eyeLookIn", "eyeLookOut", "eyeLookUp", "eyeSquint", "eyeWide",
    "mouthDimple", "mouthFrown", "mouthLowerDown", "mouthPress", "mouthSmile", "mouthStretch", "mouthUpperUp", "noseSneer",
)
SINGLE = (
    "browInnerUp", "cheekPuff", "jawForward", "jawLeft", "jawOpen", "jawRight", "mouthClose", "mouthFunnel", "mouthLeft", "mouthPucker",
    "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "tongueOut",
)
ARKIT = tuple(sorted([f"{n}{s}" for n in SIDED for s in ("Left", "Right")] + list(SINGLE)))
BONES = {"neck": None, "head": "neck", "jaw": "head", "leftEye": "head", "rightEye": "head"}  # bone -> its parent


class Part:
    """One mesh: `verts` (n, 3), `faces` as lists of corners (anticlockwise from outside), `tex` a (corners, 2) array for each face."""

    def __init__(self, name, verts, faces, tex, material, flat=False):
        self.name, self.material, self.flat = name, material, flat
        self.verts = np.asarray(verts, float)
        self.faces = [list(map(int, f)) for f in faces]
        self.tex = [np.asarray(t, float) for t in tex]
        self.shapes = {}  # face shape -> (n, 3) offsets
        self.weights = {}  # bone -> 0..1 per vertex; empty means the head bone
        self.what = None  # what each vertex belongs to ("lip", "tongue", ...), kept when pieces are joined; None: all of it is `name`

    def names(self):
        return np.full(len(self.verts), self.name, dtype=object) if self.what is None else np.asarray(self.what, dtype=object)

    def triangles(self):
        return sum(len(f) - 2 for f in self.faces)


# Written into skin and hair as `tw_look`: the engine draws those without it as it drew them when they were made.
LOOK = 2


class Look:
    """How a material is drawn. `shading`: "pbr", "toon" (bands of light, the dark ones tinted by `shade`) "unlit" (only its colour, like paper) or "hair" (cards of hair); the engine reads it from the GLB. `outline`: the width in mm of an ink line round the shape. `colour` is linear RGB; `pictures`
    = {"colour", "normal", "surface"}: (size, size, 3) arrays, row 0 at the bottom, colour already in sRGB."""

    def __init__(self, colour=(0.5, 0.5, 0.5), shading="pbr", rough=0.6, coat=0.0, ior=1.45, outline=0.0, ink=(0.02, 0.012, 0.015), bands=2, shade=(0.6, 0.55, 0.7), glow=0.0, subsurface=0.0, two_sided=False, metal=0.0, pictures=None, name=None):
        self.colour, self.shading, self.rough, self.coat, self.ior = tuple(map(float, colour)), shading, rough, coat, ior
        self.outline, self.ink, self.bands, self.shade, self.glow = outline, tuple(map(float, ink)), bands, tuple(map(float, shade)), glow
        self.subsurface, self.two_sided, self.pictures, self.name = subsurface, two_sided, pictures, name
        self.metal = metal


class Character:
    """A finished head, or a head and its body. `bones`: name -> (head, tail, parent). `marks`: named points for whoever fits it on
    something else ("leftEye" always). `bottom`: the height it stands on; `stand`: how far forward its eyes are from the middle, in metres
    along Blender's Y. `checks`: what was measured. `still`: movements smaller than this many mm are left out of the shapes.
    `motion`: how it moves (motion.STYLE), for a character with a body; None for a head, which gets no clips."""

    def __init__(self, parts, looks, bones, marks, checks, bottom=None, stand=0.0, still=0.015, motion=None):
        self.parts, self.looks, self.bones, self.marks, self.checks = parts, looks, bones, marks, checks
        self.bottom = min(float(p.verts[:, 1].min()) for p in parts) if bottom is None else bottom
        self.stand, self.still = stand, still
        self.motion = motion


def check(parts, extra=None, least=0.25):
    """What must be true of every head in every style. `extra`: measurements of its own, and its own complaints under "wrong"."""
    moves = {n: max((float(np.linalg.norm(p.shapes[n], axis=1).max()) for p in parts if n in p.shapes), default=0.0) for n in ARKIT}
    out = {
        "shapes": sum(m > 0.05 for m in moves.values()),
        "finite": bool(all(np.isfinite(p.verts).all() and all(np.isfinite(d).all() for d in p.shapes.values()) for p in parts)),
        "triangles": sum(p.triangles() for p in parts),
        **{k: v for k, v in (extra or {}).items() if k != "wrong"},
    }
    wrong = list((extra or {}).get("wrong", []))
    weak = [n for n, m in moves.items() if m < least]
    if weak:
        wrong.append("these face shapes do nothing that can be seen: " + ", ".join(weak))
    if not out["finite"]:
        wrong.append("some positions are not numbers")
    for p in parts:
        if p.faces and max(max(f) for f in p.faces) >= len(p.verts):
            wrong.append(f"{p.name}: a face names a vertex that is not there")
        strange = set(p.shapes) - set(ARKIT)
        if strange:
            wrong.append(f"{p.name}: shapes with unknown names: {', '.join(sorted(strange))}")
    out["wrong"] = wrong
    return {k: round(v, 3) if isinstance(v, float) else v for k, v in out.items()}
