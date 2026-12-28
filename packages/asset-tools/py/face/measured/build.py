# SPDX-License-Identifier: GPL-3.0-or-later
"""The measured head finished: the shape and its 52 face shapes, then the painted skin, eyes and mouth."""

import time

import numpy as np

from ..contract import Character, Look
from ..maths import smoothstep, triangles, vertex_normals
from . import assemble, shapes, skin
from .settings import resolve


def _pictures(paint):
    return dict(zip(("colour", "normal", "surface"), paint))


def build(args, occlusion):
    """`args`: {"style": "realistic", "face": {...}, "skin": {...}, "textureSize": 2048, "seed": 1}: see settings.json."""
    f, look = resolve(args.get("style"), args.get("face"), args.get("skin"))
    size, seed = int(args.get("textureSize", 2048)), int(args.get("seed", 1))
    clock = [time.time()]

    def lap(what):
        clock.append(time.time())
        print(f"TW: {what}: {clock[-1] - clock[-2]:.1f} s")

    made = assemble(f, look, lap)
    pos, faces, tex, tags, info, region = (made[k] for k in ("pos", "faces", "tex", "tags", "info", "region"))
    count = len(pos)
    get = lambda key: np.array([float(t.get(key) or 0) for t in tags])  # noqa: E731
    lip = np.where(region == "lip", smoothstep(-0.05, 0.2, get("t")) * 0.5 + 0.5, np.where((region == "muzzle") & (get("t") > 0.999), 0.5, 0.0))
    inner = np.where(region == "mouth", smoothstep(0.0, 0.2, get("deep")), np.where(region == "nostril", smoothstep(0.5, 3.0, get("ring")) * 0.9, 0.0))
    balls = made["eyes"]
    ao = occlusion(np.concatenate([pos, balls.verts]), faces + [[v + count for v in q] for q in balls.faces], vertex_normals(pos, triangles(faces)))
    lap("occlusion")
    ao = np.where(region == "mouth", np.minimum(ao, 1 - 0.8 * smoothstep(0.2, 0.9, get("deep"))), ao)
    # the closed lips hide each other: open, they are in the light
    ao = np.where(region == "lip", np.maximum(ao, 0.55), ao)
    marks = np.column_stack([ao, lip, get("wet"), np.where(region == "ear", get("pit") * 0.6, 0), inner])
    small = max(256, size // 4) * 2
    looks = {
        "skin": Look(ior=1.40, subsurface=1.0, pictures=_pictures(skin.paint_skin(pos, faces, tex, marks, info, look, size, seed))),
        "eye": Look(ior=1.376, coat=1.0, pictures=_pictures(skin.paint_eye(look, small))),
        "mouth": Look(coat=0.35, subsurface=0.4, pictures=_pictures(skin.paint_mouth(look, small))),
        "corner": Look((0.62, 0.30, 0.26), rough=0.2, ior=1.4, subsurface=0.6, name="eye corner"),
        "hair": Look(skin.rgb(look["hairColor"]) * 1.1, rough=0.6, ior=1.5, two_sided=True, name="face hair"),
    }
    lap("paint")
    parts, style, eye = made["parts"], made["style"], made["centre"]
    bones = {
        "neck": (style((0, -186, -92)), style((0, -70, -78)), None),
        "head": (style((0, -70, -78)), style((0, 112, -74)), "neck"),
        "jaw": (style(shapes.JAW_PIVOT), style((0, -112, 6)), "head"),
        "leftEye": (tuple(eye), tuple(eye + (0, 0, 24)), "head"),
        "rightEye": (tuple(eye * (-1, 1, 1)), tuple(eye * (-1, 1, 1) + (0, 0, 24)), "head"),
    }
    at = {"leftEye": eye, "noseTip": style((0, -37, 43.6)), "mouth": style((0, -71, 27)), "chin": style((0, -119, 10)), "crown": style(info["head"].crown), "neckRing": parts[0].verts[info["bottom"]]}
    # `bottom` as it always was: the neck stands on the ground measured from the origin, not from the eyes
    out = Character(parts, looks, bones, at, made["checks"], bottom=float(eye[1] + parts[0].verts[:, 1].min()), stand=-0.08)
    out.made_from = {"style": args.get("style") or "realistic", "face": f, "skin": look, "seed": seed}
    return out
