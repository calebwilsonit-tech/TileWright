# SPDX-License-Identifier: GPL-3.0-or-later
"""The whole head as plain numbers, no Blender: anatomy first, then the 52 shapes, then the style laid over all of it, then the checks."""

import copy

import numpy as np

from . import checks, hairs, mesh, parts, shapes, skin
from .. import inside
from ..maths import smoothstep, triangles, vertex_normals
from .style import Style
from ..tongue import Lip, fit


def assemble(f, look, lap=lambda what: None, test=True, layout=None):
    """`f`, `look`: every face and skin setting (see settings.resolve). Positions `pos` and `eyes` are the anatomy, which the pictures are
    painted by; `parts` are the finished, styled ones. Without `test` the
    mouth is not yet fitted to its lips and nothing is checked: that is for whoever goes on shaping them. `layout`: see mesh.build."""
    pos, faces, tex, tags, info = mesh.build(f, layout)
    lap("shape")
    moves, jaw = shapes.skin_shapes(pos, faces, tags, info)
    region = info["region"]
    eyes = {s: parts.eyeball(s, info["eye"]) for s in (1, -1)}
    corners = {s: parts.eye_corners(s, info["eye"], info["lids"]) for s in (1, -1)}
    upper, lower, tongue = parts.teeth(True, f["mouthWidth"]), parts.teeth(False, f["mouthWidth"]), parts.tongue()
    shapes.inner_shapes(eyes, corners, upper, lower, tongue, info)

    head = parts.Part("face", pos, faces, tex, "skin")
    head.shapes, head.what = moves, region
    neck = 1 - smoothstep(-150, -100, pos[:, 1] + 0.35 * (pos[:, 2] + 78) * smoothstep(-20, -90, pos[:, 1]) * -1)
    neck = np.clip(neck * (1 - jaw), 0, 1)
    head.weights = {"neck": neck, "jaw": jaw, "head": np.clip(1 - neck - jaw, 0, 1)}
    solid = lambda part, bone: {bone: np.ones(len(part.verts))}  # noqa: E731
    for s, bone in ((1, "leftEye"), (-1, "rightEye")):
        eyes[s].weights, corners[s].weights = solid(eyes[s], bone), solid(corners[s], "head")
    upper.weights, lower.weights, tongue.weights = solid(upper, "head"), solid(lower, "jaw"), solid(tongue, "jaw")
    lap("face shapes")
    lashes = hairs.lashes(pos, faces, tags, moves, info, look) if look["lashLength"] > 0.05 else None
    brows = hairs.brows(hairs.Roots(pos, faces, moves, region == "skin"), info, look) if look["browDensity"] > 0.02 else None
    for part in (lashes, brows):
        if part:
            part.weights = solid(part, "head")
    crop = None
    if look["hairCount"] > 0:
        cover = skin.hair_cover(pos) * (region == "skin")
        crop = hairs.crop(pos, faces, moves, vertex_normals(pos, triangles(faces)), cover, look)
        crop.weights = solid(crop, "head")
    eye = parts.join("eyes", [eyes[1], eyes[-1]])
    corner = parts.join("eye corners", [corners[1], corners[-1]])
    mouth = parts.join("mouth", [upper, lower, tongue])
    lap("hairs")
    everything_made = [p for p in (head, eye, corner, mouth, brows, lashes, crop) if p]
    eyes_at_rest = copy.copy(eye)
    # --- the style: everything above was made in one anatomical space, and goes through one map
    style = Style(f, info["eye"])
    for p in everything_made:
        rest = style.ears(p.verts, tags, region) if p is head else p.verts
        if p is eye:
            styled = style.eyeball(rest)
            p.shapes = {n: d * style.eye_scale for n, d in p.shapes.items()}
        else:
            styled = style(rest)
            opening = p.shapes.get("jawOpen")
            p.shapes = {n: style.moved(rest, d, opening if n == "mouthClose" else None) for n, d in p.shapes.items()}
        p.verts = styled
    centre = style.eyeball(info["eye"])
    if not test:
        return {"tags": tags, "info": info, "region": region, "parts": everything_made, "style": style, "centre": centre}
    # last, on the finished head: the tongue and the teeth are fitted to the lips this style has
    get = lambda key: np.array([float(t.get(key) or 0) for t in tags])  # noqa: E731
    line, along = np.nonzero((region == "lip") & (get("ring") == 6))[0], get("s")
    line = line[np.argsort(along[line])]
    upper_edge = get("top")[line] > 0
    fitted = fit(everything_made, Lip(head, line[~upper_edge], line[upper_edge], rooted=True), around=18)
    lap("tongue and teeth")
    found = checks.measure(head, {s: (centre * (s, 1, 1), style.eye_scale) for s in (1, -1)}, everything_made, tags, region)
    mouth = inside.check(everything_made)
    found = {**mouth, **fitted, **found, "wrong": found["wrong"] + mouth["wrong"]}
    lap("checks")
    return {"pos": pos, "faces": faces, "tex": tex, "tags": tags, "info": info, "region": region, "eyes": eyes_at_rest, "parts": everything_made, "style": style, "centre": centre, "checks": found}
