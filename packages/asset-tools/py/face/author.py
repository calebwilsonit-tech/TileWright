# SPDX-License-Identifier: GPL-3.0-or-later
"""Turns a style's own way of building a head into a finished one: asks it for the face at rest and once for each of the 52 shapes, and
keeps the differences. The style only has to know how its face looks in a pose; it never writes a face shape."""

import numpy as np

from . import inside
from .contract import ARKIT, Character, check
from .rig import Pose
from .tongue import fit


def _same(rest, posed, name):
    if [(p.name, len(p.verts), len(p.faces)) for p in rest] != [(p.name, len(p.verts), len(p.faces)) for p in posed]:
        raise ValueError(f"the mesh layout changed in the pose {name}: a pose may only move points, never add or remove them")


def finish(model):
    """`model`: a Model."""
    rest = model.pose(Pose())
    opened = model.pose(Pose({"jawOpen": 1.0}))
    for name in ARKIT:
        over = name == "mouthClose"  # laid over an open jaw, as every face tracker does
        posed = model.pose(Pose({"jawOpen": 1.0, name: 1.0} if over else {name: 1.0}))
        _same(rest, posed, name)
        for p, q, o in zip(rest, posed, opened):
            d = q.verts - (o.verts if over else p.verts)
            if np.abs(d).max() > 1e-4:
                p.shapes[name] = d
    lip = model.lip(rest)
    fitted = {}
    if lip:
        fitted = fit(rest, lip, model.k, lip.around)
    bones = model.bones()
    for p in rest:
        p.shapes = {n: d for n, d in p.shapes.items() if np.abs(d).max() > 0.01}
        if p.weights:
            continue
        # what an opening jaw carries down follows the jaw bone too, for games that turn the bone instead of using the shape
        d = p.shapes.get("jawOpen")
        w = np.zeros(len(p.verts)) if d is None else np.clip(-d[:, 1] / max(-min(q.shapes["jawOpen"][:, 1].min() for q in rest if "jawOpen" in q.shapes), 1e-6), 0, 1)
        p.weights = {"jaw": w, "head": 1 - w}
    seals, mouth = _seals(model), inside.check(rest)
    return Character(rest, model.looks(), bones, model.marks(), check(rest, {**mouth, **fitted, **seals, "wrong": seals["wrong"] + mouth["wrong"]}))


def _seals(model):
    """Do the lids close and the lips meet? The model says how wide each opening is in a pose: {"leftEye": mm, "rightEye": mm, "mouth": mm}."""
    at = lambda **w: model.gaps(Pose(w))  # noqa: E731
    rest, shut, jaw, closed = at(), at(eyeBlinkLeft=1.0, eyeBlinkRight=1.0), at(jawOpen=1.0), at(jawOpen=1.0, mouthClose=1.0)
    out = {
        "lidGapOpen": min(rest["leftEye"], rest["rightEye"]), "lidGapClosed": max(shut["leftEye"], shut["rightEye"]),
        "lipGapAtRest": rest["mouth"], "mouthOpening": jaw["mouth"], "lipGapClosedOverOpenJaw": closed["mouth"], "wrong": [],
    }
    if out["lidGapClosed"] > 0.6:
        out["wrong"].append("the lids do not close")
    if out["lidGapOpen"] < 1:
        out["wrong"].append("the eyes are not open at rest")
    if out["lipGapClosedOverOpenJaw"] > max(1.2, rest["mouth"] + 0.6):
        out["wrong"].append("the lips do not meet when mouthClose is laid over jawOpen")
    if out["mouthOpening"] < 4:
        out["wrong"].append("the mouth does not open")
    return {k: float(v) if k != "wrong" else v for k, v in out.items()}


class Model:
    """A way of building a character that says where every point is in a pose. `s`: what it is built from."""

    def __init__(self, s):
        self.s = s
        self.build()

    def build(self):
        """Work out everything that does not depend on the pose, once."""

    def pose(self, face):
        """The parts with the face in this Pose: always the same parts, points and faces, only moved."""
        raise NotImplementedError

    def looks(self):
        """{material name: Look} for every material the parts use."""
        raise NotImplementedError

    def lip(self, parts):
        """Where the lips meet on the finished parts, as a tongue.Lip; None for a head without a mouth."""
        return None

    def gaps(self, face):
        """How wide the eyes and the mouth are open in this Pose, in mm."""
        raise NotImplementedError

    def bones(self):
        """{bone: (head, tail, parent)}."""
        raise NotImplementedError

    def marks(self):
        """Named points; "leftEye" at least."""
        raise NotImplementedError
