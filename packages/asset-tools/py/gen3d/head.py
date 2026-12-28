"""A generated head becomes a finished one: fitted (fit.py), painted from pictures of the same person (paint.py), stored for Blender (face/store.py).

Everything the engine's own heads have is kept: 52 face shapes, five bones, eyes, teeth, tongue, lashes, brows and hair as real geometry,
and every slider still works, because the head is the engine's own head with settings, plus one smooth map onto the generated surface."""

import numpy as np

import gl
import paint
from face import store
from face.contract import Look
from face.maths import smoothstep, triangles, vertex_normals
from face.measured import mesh as face_mesh
from face.measured import shapes as face_shapes
from face.measured import skin as face_skin


def marks_of(face, eyes, tags, region):
    """What the painter must know of every vertex: shade in creases, lips, wet, ear pit, inside."""
    get = lambda key: np.array([float(t.get(key) or 0) for t in tags])  # noqa: E731
    lip = np.where(region == "lip", smoothstep(-0.05, 0.2, get("t")) * 0.5 + 0.5, np.where((region == "muzzle") & (get("t") > 0.999), 0.5, 0.0))
    inner = np.where(region == "mouth", smoothstep(0.0, 0.2, get("deep")), np.where(region == "nostril", smoothstep(0.5, 3.0, get("ring")) * 0.9, 0.0))
    t1, t2 = triangles(face.faces), triangles(eyes.faces)
    ao = gl.sky(np.concatenate([face.verts, eyes.verts]), np.concatenate([t1, t2 + len(face.verts)]), face.verts, vertex_normals(face.verts, t1), 26.0)
    ao = np.where(region == "mouth", np.minimum(ao, 1 - 0.8 * smoothstep(0.2, 0.9, get("deep"))), ao)
    ao = np.where(region == "lip", np.maximum(ao, 0.55), ao)
    return np.column_stack([ao, lip, get("wet"), np.where(region == "ear", get("pit") * 0.6, 0), inner])


def looks_of(parts, f, look, size, seed=1, over=None):
    """Every material. `over(atlas, colour, normal, orm, marks)` may lay pictures over the rule-made skin and give back the three."""
    pos, faces, tex, tags, info = face_mesh.build(f)
    region = info["region"]
    face, eyes = parts[0], next(p for p in parts if p.name == "eyes")
    marks = marks_of(face, eyes, tags, region)
    colour, normal, orm = face_skin.paint_skin(pos, faces, tex, marks, info, look, size, seed)
    if over:
        colour, normal, orm = over(paint.Atlas(face.verts, faces, tex, size), colour, normal, orm, marks)
    small = max(256, size // 4) * 2
    pics = lambda three: dict(zip(("colour", "normal", "surface"), three))  # noqa: E731
    return {
        "skin": Look(ior=1.40, subsurface=1.0, pictures=pics((colour, normal, orm))),
        "eye": Look(ior=1.376, coat=1.0, pictures=pics(face_skin.paint_eye(look, small))),
        "mouth": Look(coat=0.35, subsurface=0.4, pictures=pics(face_skin.paint_mouth(look, small))),
        "corner": Look((0.62, 0.30, 0.26), rough=0.2, ior=1.4, subsurface=0.6, name="eye corner"),
        "hair": Look(face_skin.rgb(look["hairColor"]) * 1.1, rough=0.6, ior=1.5, two_sided=True, name="face hair"),
    }


def bones_of(space, eyes, look_info, bottom):
    """The five bones and the named points, sent through the same map as everything else. `space`: engine anatomy to finished head."""
    at = lambda *p: space(np.array([p], float))[0]  # noqa: E731
    left, right = eyes[1][0], eyes[-1][0]
    bones = {
        "neck": (at(0, -186, -92), at(0, -70, -78), None),
        "head": (at(0, -70, -78), at(0, 112, -74), "neck"),
        "jaw": (at(*face_shapes.JAW_PIVOT), at(0, -112, 6), "head"),
        "leftEye": (left, left + (0, 0, 24), "head"),
        "rightEye": (right, right + (0, 0, 24), "head"),
    }
    marks = {"leftEye": left, "noseTip": at(0, -37, 43.6), "mouth": at(0, -71, 27), "chin": at(0, -119, 10), "crown": at(*look_info["head"].crown), "neckRing": bottom}
    return bones, marks


def keep(folder, parts, looks, space, eyes, f, look, checks, carried):
    pos, faces, tex, tags, info = face_mesh.build(f)
    bones, marks = bones_of(space, eyes, info, parts[0].verts[info["bottom"]])
    left = marks["leftEye"]
    store.save(folder, parts, looks, bones, marks, checks, {"face": f, "skin": look, "carried": carried}, bottom=float(left[1] + parts[0].verts[:, 1].min()), stand=-0.08)
