# SPDX-License-Identifier: GPL-3.0-or-later
"""Putting a whole head together: skin, eyes, teeth, tongue, ears, hair, brows and lashes, each with its face shapes,
how much of it follows the jaw, and what the skin painter needs to know. Millimetres, head space."""

import numpy as np

from . import faceshapes as fs
from . import geometry as g
from . import hair as hair_maker
from . import head as head_maker
from . import parts

LOOK_UP, LOOK_DOWN, LOOK_SIDE = 0.4, 0.45, 0.52  # radians an eye turns in each look shape


def _follow(part, verts, shapes, jaw):
    """Give a part lying on the skin the movement of the nearest skin."""
    d = np.stack([np.sum((verts - p) ** 2, axis=1) for p in part.verts])
    nearest = np.argsort(d, axis=1)[:, :3]
    w = 1.0 / (np.take_along_axis(d, nearest, axis=1) + 0.5)
    w /= w.sum(axis=1, keepdims=True)
    part.morphs = {name: np.einsum("ij,ijk->ik", w, offset[nearest]) for name, offset in shapes.items()}
    part.jaw = np.einsum("ij,ij->i", w, jaw[nearest])


def build(spec, seed):
    """{group: [parts]} for the head, and what else the rest of the recipe needs to know about it."""
    f = head_maker.face_settings(spec.get("face"))
    skin_spec, hair_spec = spec.get("skin", {}), spec.get("hair", {})
    verts, faces, uvs, attr, info = head_maker.build(f, seed)
    ex = info["ex"]
    shape = head_maker.field(f)
    normals = g.vertex_normals(verts, faces)
    shapes, tags = fs.face_shapes(f, verts, attr, normals)

    head = g.Part("head", verts, faces, uvs)
    head.morphs = shapes
    head.jaw = tags.jaw

    ears = []
    for side in (1, -1):
        ear = parts.ear(side, shape, head_maker.EAR_BOX, float(spec.get("earSize", 1.0)))
        ear.morphs = {}
        ear.jaw = np.zeros(len(ear.verts))
        ears.append(ear)

    eyes = []
    for side, name, other in ((1, "Left", "Right"), (-1, "Right", "Left")):
        eye = parts.eyeball(side, ex)
        centre = np.array([side * ex, 0.0, 0.0])
        # "out" is away from the nose, which is opposite directions for the two eyes
        eye.morphs = {
            f"eyeLookUp{name}": fs.look(eye.verts, centre, up=LOOK_UP),
            f"eyeLookDown{name}": fs.look(eye.verts, centre, up=-LOOK_DOWN),
            f"eyeLookOut{name}": fs.look(eye.verts, centre, out_=side * LOOK_SIDE),
            f"eyeLookIn{name}": fs.look(eye.verts, centre, out_=-side * LOOK_SIDE),
        }
        eye.jaw = np.zeros(len(eye.verts))
        eye.bone = f"{name[0].lower()}{name[1:]}Eye"
        eyes.append(eye)

    mouth = []
    for upper in (True, False):
        crowns, gum = parts.teeth(upper, f["mouthWidth"] ** 0.5)
        for piece in (crowns, gum):
            moves = 0.0 if upper else 1.0
            piece.jaw = np.full(len(piece.verts), moves)
            piece.morphs = {}
            if not upper:
                piece.morphs = {n: np.tile(v, (len(piece.verts), 1)) for n, v in _JAW_SHIFT.items()}
                piece.morphs["jawOpen"] = fs.jaw_open(piece.verts, piece.jaw)
            mouth.append(piece)
    tongue = parts.tongue()
    tongue.jaw = np.ones(len(tongue.verts))
    tongue.morphs = {n: np.tile(v, (len(tongue.verts), 1)) for n, v in _JAW_SHIFT.items()}
    tongue.morphs["jawOpen"] = fs.jaw_open(tongue.verts, tongue.jaw)
    tongue.morphs["tongueOut"] = fs.tongue_shapes(tongue.verts)
    mouth.append(tongue)

    lash, roots = hair_maker.lashes(verts, info["lids"], ex)
    lash.morphs = {name: offset[roots] for name, offset in shapes.items()}
    lash.jaw = np.zeros(len(lash.verts))

    brows = hair_maker.brows(verts, faces, skin_spec, seed)
    _follow(brows, verts, shapes, tags.jaw)
    groups = {"skin": [head, *ears], "eyes": eyes, "mouth": mouth, "lashes": [lash], "brows": [brows]}

    hair = hair_maker.build(verts, faces, hair_spec, seed)
    if hair is not None:
        hair.morphs = {}
        hair.jaw = np.zeros(len(hair.verts))
        groups["hair"] = [hair]

    # what the skin painter needs, per vertex
    occlusion = g.occlusion(verts, faces, 22.0, 40, seed=seed)
    region = [a["region"] for a in attr]
    paint = np.zeros((len(verts), 6))
    paint[:, 0] = occlusion
    paint[:, 1] = [1.0 if r == "lip" else 0.0 for r in region]
    paint[:, 2] = hair_maker.scalp(verts, float(hair_spec.get("recede", 0.0))) * (0.0 if hair is None else 1.0)
    paint[:, 3] = [a.get("depth", 0.0) if a["region"] == "mouth" else 0.0 for a in attr]
    paint[:, 4] = [1.0 if r == "waterline" else 0.0 for r in region]
    paint[:, 5] = [a.get("lid", 0.0) if a["region"] == "lid" else (1.0 if a["region"] == "waterline" else 0.0) for a in attr]
    # open creases read darker than a ray test finds them
    paint[:, 0] = np.clip(paint[:, 0] * (1 - 0.25 * ((paint[:, 5] > 0.7) & (verts[:, 1] > 2))), 0, 1)
    head.paint = paint
    for ear in ears:
        ear.paint = np.zeros((len(ear.verts), 6))
        ear.paint[:, 0] = 1 - 0.45 * ear.depth
    return groups, {"face": f, "ex": ex, "verts": verts, "faces": faces, "attr": attr, "shapes": shapes, "eyeHeightInHead": 0.0}


# the jaw's sideways and forward shapes move everything it carries by the same amount
_JAW_SHIFT = {"jawForward": np.array([0.0, 0.0, 6.5]), "jawLeft": np.array([6.5, 0.0, 0.0]), "jawRight": np.array([-6.5, 0.0, 0.0])}
