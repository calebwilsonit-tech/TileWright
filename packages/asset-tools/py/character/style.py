# SPDX-License-Identifier: GPL-3.0-or-later
"""Art style as an input. A style is only a set of defaults for the recipe's own parameters, so any of them can be
overridden; and three operations that work on any head or body: enlarging features, flattening painted detail and
building hair and brows as solid shapes."""

import numpy as np

from . import geometry as g

RENDER = {
    "polygons": 1.0,  # share of the full triangle budget
    "detail": 1.0,  # how much fine painted and surface detail is kept
    "flat": False,  # faceted shading
    "smoothing": 0,  # rounds of easing the skin, for soft stylised forms (eyes and mouth are left crisp)
    "hair": "cards",  # "cards" (strands) or "solid"
    "saturation": 1.0,
    "textureSize": 2048,
    "lashes": True,
}

STYLES = {
    "realistic": {},
    "lowpoly": {
        "proportions": {"headSize": 1.08, "handSize": 1.15, "footSize": 1.08, "girth": 1.04},
        "eyeSize": 1.18,
        "face": {"eyeOpen": 1.12},
        "skin": {"moles": 0.0, "freckles": 0.0},
        "render": {"polygons": 0.08, "detail": 0.0, "flat": True, "hair": "solid", "saturation": 1.15, "textureSize": 1024, "lashes": False},
    },
    "cartoon": {
        "proportions": {"height": 1350.0, "headSize": 1.75, "neckLength": 0.55, "neckGirth": 0.85, "torsoLength": 0.82, "legLength": 0.62,
                        "armLength": 0.76, "shoulderWidth": 0.9, "handSize": 1.35, "footSize": 1.3, "girth": 1.12},
        "eyeSize": 1.6,
        "noseSize": 0.75,
        "face": {"eyeOpen": 1.3, "cheekbones": 1.0, "cheekFullness": 1.35, "noseLength": 0.8, "noseBridge": 0.6, "jawWidth": 0.82, "jawAngle": 0.8, "chinWidth": 0.82, "width": 1.08,
                 "mouthWidth": 1.12, "lipFullness": 0.75, "browRidge": 0.4, "asymmetry": 0.0},
        "skin": {"stubble": 0.0, "moles": 0.0, "freckles": 0.0, "pores": 0.2, "redness": 0.7, "browThickness": 0.85},
        "render": {"polygons": 0.55, "detail": 0.12, "smoothing": 40, "hair": "solid", "saturation": 1.3, "textureSize": 1024},
    },
}


def resolve(spec):
    """The recipe parameters after the chosen style's defaults: what was asked wins over what the style suggests."""
    spec = dict(spec or {})
    name = spec.get("style", "realistic")
    if name not in STYLES:
        raise ValueError(f"unknown style {name!r}: choose one of {', '.join(STYLES)}")
    base = STYLES[name]
    out = {**base, **spec, "style": name}
    for key in ("proportions", "render", "face", "skin", "hair", "outfit"):
        out[key] = {**base.get(key, {}), **spec.get(key, {})}
    out["render"] = {**RENDER, **out["render"]}
    return out


def _scale_about(points, centres, scale, inner, outer):
    out = points.copy()
    for c in centres:
        d = points - c
        weight = g.smoothstep(outer, inner, np.linalg.norm(d, axis=1))
        out += d * ((scale - 1) * weight)[:, None]
    return out


def features(parts, spec, ex):
    """Bigger or smaller eyes and nose on a finished head. The same smooth warp goes over the skin, the eyeballs,
    the lashes and every face shape, so lids still close over the eyes."""
    warps = []
    eyes = float(spec.get("eyeSize", 1.0))
    if eyes != 1:
        # the wider the change, the wider the ring it is spread over, or the skin bunches into a ridge
        warps.append((np.array([[ex, 0, 0], [-ex, 0, 0]], float), eyes, 17.0, max(40.0, 17 + 62 * abs(eyes - 1))))
    nose = float(spec.get("noseSize", 1.0))
    if nose != 1:
        warps.append((np.array([[0, -34, 20]], float), nose, 12.0, 32.0))
    for centres, scale, inner, outer in warps:
        for part in parts:
            before = part.verts
            part.verts = _scale_about(before, centres, scale, inner, outer)
            part.morphs = {n: _scale_about(before + d, centres, scale, inner, outer) - part.verts for n, d in part.morphs.items()}


def _pairs(faces, open_only=False):
    """Both directions of every edge (or of every open edge)."""
    seen = {}
    for f in faces:
        for i in range(len(f)):
            key = tuple(sorted((f[i], f[(i + 1) % len(f)])))
            seen[key] = seen.get(key, 0) + 1
    e = np.array([k for k, n in seen.items() if not open_only or n == 1])
    return np.concatenate([e, e[:, ::-1]]) if len(e) else np.zeros((0, 2), int)


def _ease(verts, pairs, amount, rounds, weight):
    out = verts.copy()
    count = np.bincount(pairs[:, 0], minlength=len(out))
    for _ in range(rounds):
        total = np.zeros_like(out)
        np.add.at(total, pairs[:, 0], out[pairs[:, 1]])
        mean = np.where(count[:, None] > 0, total / np.maximum(count, 1)[:, None], out)
        out += (mean - out) * (amount * weight)[:, None]
    return out


def soften(part, rounds, ex):
    """Round off the small forms of a face, leaving lids and lips exactly where they are."""
    if rounds <= 0:
        return
    v = part.verts
    keep = np.ones(len(v))
    for centre, inner, outer in ((np.array([ex, 0, 0]), 19.0, 30.0), (np.array([-ex, 0, 0]), 19.0, 30.0), (np.array([0, -68, 14]), 26.0, 38.0)):
        keep *= g.smoothstep(inner, outer, np.linalg.norm(v - centre, axis=1))
    edges = _pairs(part.faces)
    open_ids = np.unique(_pairs(part.faces, True)[:, 0])
    keep[open_ids] = 0
    part.verts = _ease(v, edges, 0.55, int(rounds), keep)


def paint_over(image, detail, saturation):
    """Flatten a painted colour map: fine grain melts away, drawn edges (lips, brows, seams) stay."""
    colour = image[..., :3].astype(np.float32)
    if detail < 1:
        smooth = colour
        for step in (1, 2, 4, 8):
            total, weight = smooth.copy(), np.ones(smooth.shape[:2], np.float32)
            for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (-1, -1), (1, -1), (-1, 1)):
                other = np.roll(smooth, (dy * step, dx * step), (0, 1))
                w = np.exp(-((other - smooth) ** 2).sum(axis=2) / (2 * 0.085**2))
                total += other * w[..., None]
                weight += w
            smooth = total / weight[..., None]
        colour = smooth + (colour - smooth) * detail
    if saturation != 1:
        grey = (colour @ np.array([0.299, 0.587, 0.114], np.float32))[..., None]
        colour = grey + (colour - grey) * saturation
    out = image.copy()
    out[..., :3] = np.clip(colour, 0, 1)
    return out


def _patch(name, verts, faces, keep, offset, morphs=None, rim=True):
    """A solid lifted off a region of a surface: its top stands `offset` out, its edge turns back down to the skin."""
    normals = g.vertex_normals(verts, faces)
    chosen = [f for f in faces if keep[f].mean() > 0.5]
    ids = sorted({v for f in chosen for v in f})
    index = {v: i for i, v in enumerate(ids)}
    top = verts[ids] + normals[ids] * offset[ids][:, None]
    new = [[index[v] for v in f] for f in chosen]
    out_verts, sources = list(top), list(ids)
    if rim:
        edges = {}
        for f in new:
            for i in range(len(f)):
                a, b = f[i], f[(i + 1) % len(f)]
                edges.setdefault((min(a, b), max(a, b)), []).append((a, b))
        open_edges = [e[0] for e in edges.values() if len(e) == 1]
        under = {}
        for a, b in open_edges:
            for v in (a, b):
                if v not in under:
                    under[v] = len(out_verts)
                    out_verts.append(verts[ids[v]] - normals[ids[v]] * 0.6)
                    sources.append(ids[v])
        new += [[b, a, under[a], under[b]] for a, b in open_edges]
    # walk the cut edge smooth, so a hairline or brow is a line and not a saw
    line = _pairs([f for f in new[: len(chosen)]], True)
    if len(line):
        weight = np.zeros(len(out_verts))
        weight[line[:, 0]] = 1
        out_verts = list(_ease(np.array(out_verts), line, 0.5, 4, weight))
    part = g.Part(name, np.array(out_verts), new, [np.zeros((len(f), 2)) for f in new])
    part.morphs = {n: d[sources] for n, d in (morphs or {}).items()}
    part.jaw = np.zeros(len(part.verts))
    return part


def solid_hair(verts, faces, density, spec, seed):
    """Hair as one sculpted shell with chunky locks, for styles where strands would look wrong."""
    name = spec.get("style", "short")
    if name == "bald":
        return None
    volume = {"short": 1.0, "crop": 0.55, "swept": 1.5, "curly": 1.7, "bob": 1.4}[name] * float(spec.get("volume", 1.0))
    top = g.smoothstep(40, 95, verts[:, 1])
    front = g.smoothstep(-70, -10, verts[:, 2]) * top
    locks = g.value_noise(verts / np.array([13.0, 30.0, 30.0]), seed + 90) - 0.5
    lift = (4.0 + 9.0 * top + 9.0 * front) * volume * (1 + 0.7 * locks)
    lift *= g.smoothstep(0.45, 1.0, density) * 0.85 + 0.15
    if name == "curly":
        lift += 6 * (g.value_noise(verts / 9.0, seed + 91) - 0.5)
    part = _patch("hair", verts, faces, density, lift)
    if name == "bob":
        low = part.verts[:, 1] < 20
        part.verts[low & (part.verts[:, 2] < -60), 1] -= 55 * float(spec.get("length", 1.0))
    return part


def solid_brows(verts, faces, mask, morphs):
    """Eyebrows as two raised shapes that move exactly with the skin under them."""
    return _patch("brows", verts, faces, mask, np.full(len(verts), 1.3), morphs, rim=False)
