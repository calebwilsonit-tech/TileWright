# SPDX-License-Identifier: GPL-3.0-or-later
"""Painting what garments.py makes: cloth, leather, wrappings, a sleek suit, and skin. Everything is worked out from where a texel lies on the
body, in millimetres, so it needs no layout to be drawn on. Each painter returns albedo, normal and occlusion-roughness-metal arrays."""

import numpy as np

from . import geometry as g
from . import textures
from .cloth import Sheet, edge_distance, stitch

S = lambda a, b, x: g.smoothstep(a, b, x)  # noqa: E731
KINDS = ("cloth", "leather", "wraps", "suit")


def _sheet(parts, ao, size, more=None):
    extras = [np.column_stack([shade, edge_distance(p), g.vertex_normals(p.verts, p.faces), *([] if more is None else [m])]) for p, shade, m in zip(parts, ao, more or [None] * len(parts))]
    return Sheet(parts, size, extras)


def paint(parts, ao, colour, kind, seed, size, worn=0.5, along=None):
    """`worn`: 0 as new, 1 old and dirty. `along`: for wrappings, how far each vertex is along the limb."""
    sheet = _sheet(parts, ao, size, along)
    p, edge = sheet.p, sheet.extra[:, 1]
    x, y, z = p.T
    base = textures.srgb(colour).astype(np.float64)
    big = sheet.noise(75.0, seed + 1) + 0.6 * sheet.noise(26.0, seed + 2) + 0.35 * sheet.noise(9.0, seed + 3)
    fine = sheet.noise(1.6, seed + 4)
    across = x + 0.8 * z
    run = y + across
    if kind == "leather":
        pebble = g.cells(p / 2.6, seed + 5)
        crease = np.abs(sheet.noise(30.0, seed + 6, (1.0, 0.5, 1.0)))
        rgb = base * (1 + (0.26 + 0.2 * worn) * big - 0.14 * S(0.55, 0.9, pebble))[:, None]
        height = -0.3 * pebble - 0.8 * np.clip(0.05 - crease, 0, 1) * 10
        rough = 0.52 + 0.2 * big + 0.12 * worn
        thread = stitch(edge, run, 6.0, 0.9, 5.0)
        height -= 0.6 * np.exp(-(((edge - 6.0) / 1.6) ** 2))
        # the sole of a boot
        sole = y < 14
        rgb = np.where(sole[:, None], np.array([0.09, 0.075, 0.06]) * (1 + 0.5 * big)[:, None], rgb)
        height -= 1.4 * np.exp(-(((y - 14.5) / 1.5) ** 2))
    elif kind == "suit":
        cell = g.cells(p / 3.4, seed + 5)
        rgb = base * (1 + 0.05 * big - 0.12 * S(0.45, 0.8, cell))[:, None]
        height = -0.5 * cell
        rough = np.clip(0.36 + 0.06 * big, 0.2, 1)
        # seams that follow the body: down the sides, over the breast, round the ribs
        lines = np.minimum(np.abs(np.abs(x) - 62 - 0.06 * np.abs(y - 1180)), np.abs(y - 1235 - 0.35 * np.abs(x)))
        height -= 1.5 * np.exp(-((lines / 1.6) ** 2))
        rgb = rgb * (1 - 0.5 * np.exp(-((lines / 1.8) ** 2)))[:, None]
        thread = np.zeros(sheet.n)
    else:
        weave = np.sin(2 * np.pi * y / 2.5) * np.sin(2 * np.pi * across / 2.5)
        slub = sheet.noise(1.8, seed + 5, (7.0, 1.0, 7.0)) + sheet.noise(1.8, seed + 6, (1.0, 7.0, 1.0))
        rgb = base * (1 + 0.07 * weave + 0.12 * slub + 0.06 * fine + (0.12 + 0.2 * worn) * big)[:, None]
        height = 0.2 * weave + 0.24 * slub
        rough = np.full(sheet.n, 0.9)
        thread = stitch(edge, run, 8.0, 1.0, 6.0)
        height += 0.5 * S(9.5, 7.5, edge)
        if kind == "wraps":
            wide = 21.0
            turn = (sheet.extra[:, 5] + 5.0 * sheet.noise(60.0, seed + 7)) / wide
            lap = turn - np.floor(turn)
            height += 3.2 * (1 - lap) * S(0.0, 0.09, lap)
            rgb = rgb * (1 - 0.55 * np.exp(-((np.minimum(lap, 1 - lap) / 0.05) ** 2)))[:, None] * (1 + 0.16 * (np.sin(np.floor(turn) * 12.9) * 0.5))[:, None]
            thread = np.zeros(sheet.n)
    # hems and the high places are rubbed pale; low down it is dirty
    rub = S(7, 0, edge) * S(-0.15, 0.3, sheet.noise(7.0, seed + 8)) * (0.25 + 0.75 * worn) if kind != "suit" else np.zeros(sheet.n)
    rgb = rgb * (1 + 0.5 * rub)[:, None]
    dirt = worn * np.clip(S(620, 60, y) * 0.75 + S(-0.05, 0.4, big) * 0.4, 0, 0.75) * (kind != "suit")
    soil = np.array([0.23, 0.19, 0.14])
    rgb = rgb + (soil * (0.7 + 0.6 * (big + 0.5))[:, None] - rgb) * (dirt * 0.62)[:, None]
    rgb = np.where((thread > 0.35)[:, None], np.clip(base * 1.45 + 0.05, 0, 1), rgb)
    height = height + 0.5 * thread
    return sheet.finish(rgb, rough, height, strength=1.2)


def strap(part, ao, colour, seed, size):
    sheet = Sheet([part], size, [np.column_stack([ao, part.metal])])
    metal = sheet.extra[:, 1] > 0.5
    base = textures.srgb(colour).astype(np.float64)
    pebble = g.cells(sheet.p / 2.3, seed + 20)
    patch = sheet.noise(25.0, seed + 21) + 0.4 * sheet.noise(4.0, seed + 22)
    y = sheet.p[:, 1]
    lo, hi = part.verts[part.metal < 0.5, 1].min(), part.verts[part.metal < 0.5, 1].max()
    around = np.arctan2(sheet.p[:, 0], sheet.p[:, 2] + 5) * 140
    thread = np.maximum(stitch(y - lo, around, 6.0, 0.9, 5.0), stitch(hi - y, around, 6.0, 0.9, 5.0))
    rgb = base * (1 + 0.4 * patch - 0.2 * S(0.55, 0.9, pebble))[:, None]
    rgb = np.where((thread > 0.35)[:, None], base * 1.6 + 0.06, rgb)
    steel = np.array([0.6, 0.55, 0.45]) * (1 + 0.35 * sheet.noise(6.0, seed + 23))[:, None]
    return sheet.finish(np.where(metal[:, None], steel, rgb), np.where(metal, 0.36, 0.55 + 0.2 * patch), np.where(metal, 0, 0.5 * thread - 0.35 * pebble), metal.astype(float))


def skin(parts, ao, look, seed, size, knots=0.0):
    """Skin in the head's own colour. `look`: the head's skin settings."""
    sheet = _sheet(parts, ao, size)
    p, normal = sheet.p, sheet.extra[:, 2:5]
    tone = textures.srgb(look.get("tone", "#bd8b72")).astype(np.float64)
    vary, red = float(look.get("variation", 1.0)), float(look.get("redness", 1.0))
    big = sheet.noise(34.0, seed + 1) + 0.6 * sheet.noise(12.0, seed + 2)
    small = sheet.noise(3.2, seed + 3)
    rgb = np.tile(tone, (sheet.n, 1))
    rgb *= 1 + (big * 0.16 * vary + small * 0.07)[:, None]
    # blood nearer the skin at the joints, the heels and the toes
    warm = np.clip(S(70, 10, p[:, 1]) * S(60, 150, p[:, 2]) + S(26, 4, p[:, 1]) * 0.6 + 0.6 * np.clip(big, 0, 1), 0, 1.2) * red
    rgb *= 1 + warm[:, None] * np.array([0.05, -0.1, -0.09])
    dirt = S(34, 2, p[:, 1]) * S(-0.2, 0.3, big) * 0.5 * min(1.0, vary)
    rgb += (np.array([0.2, 0.17, 0.13]) - rgb) * dirt[:, None]
    freckle = S(0.24, 0.32, sheet.noise(4.5, seed + 4)) * S(0.0, 0.3, big) * float(look.get("freckles", 0.0))
    rgb *= (1 - 0.3 * np.clip(freckle, 0, 1))[:, None]
    pores = float(look.get("pores", 1.0))
    height = 0.14 * pores * (g.cells(p / 1.9, seed + 5) - 0.5) + 0.12 * small
    wrinkle = np.abs(sheet.noise(11.0, seed + 6, (1.0, 0.35, 1.0)))
    height -= 1.1 * np.clip(0.05 - wrinkle, 0, 1) * 12 * (0.25 + knots)
    rgb *= (1 - 0.16 * np.clip(0.05 - wrinkle, 0, 1) * 20 * min(1.0, 0.2 + knots))[:, None]
    nail = np.zeros(sheet.n)
    for part in parts:
        for at, way, up, r in getattr(part, "nails", ()):
            d = p - at
            side = np.cross(way, up)
            shape = ((d @ way) / (r * 0.95)) ** 2 + ((d @ side) / (r * 0.78)) ** 2
            nail = np.maximum(nail, S(1.15, 0.85, shape) * S(0.25, 0.6, normal @ up) * (np.linalg.norm(d, axis=1) < 2.2 * r))
    horn = tone * 0.75 + np.array([0.12, 0.1, 0.07])
    rgb += (horn - rgb) * nail[:, None]
    height += 0.9 * nail
    rough = np.clip(float(look.get("roughness", 0.5)) + 0.08 * big, 0.2, 1) * (1 - nail) + 0.4 * nail
    return sheet.finish(rgb, rough, height, strength=1.1)
