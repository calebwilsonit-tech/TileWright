# SPDX-License-Identifier: GPL-3.0-or-later
"""Painting the character's textures, all of it computed. Skin is worked out in 3D (from where each texel sits on the
body), so it follows any shape the recipe makes. Distances are millimetres."""

import math
import os

import bpy
import numpy as np

from . import geometry as g
from . import style

# how the chosen art style treats painted maps; set by the recipe before it paints anything
LOOK = {"detail": 1.0, "saturation": 1.0}


def save(folder, name, data, kind="jpg", colour=True, quality=90):
    """Write an array (row 0 = v 0) as a texture file and return it as a packed Blender image."""
    h, w = data.shape[:2]
    if name.endswith("_albedo"):
        data = style.paint_over(data, LOOK["detail"], LOOK["saturation"])
    elif name.endswith("_normal") and LOOK["detail"] < 1:
        level = np.array([0.5, 0.5, 1.0], np.float32)
        data = data.copy()
        data[..., :3] = level + (data[..., :3] - level) * (0.15 + 0.85 * LOOK["detail"])
    if data.ndim == 2:
        data = np.repeat(data[..., None], 3, axis=2)
    if data.shape[2] == 3:
        data = np.concatenate([data, np.ones((h, w, 1), dtype=data.dtype)], axis=2)
    img = bpy.data.images.new(name, w, h, alpha=kind == "png")
    img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    img.alpha_mode = "STRAIGHT"
    img.pixels.foreach_set(np.clip(data, 0, 1).astype(np.float32).ravel())
    path = os.path.join(folder, f"{name}.{kind}")
    img.filepath_raw = path
    img.file_format = "PNG" if kind == "png" else "JPEG"
    img.save(quality=quality)
    bpy.data.images.remove(img)
    loaded = bpy.data.images.load(path, check_existing=False)
    loaded.name = name
    loaded.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    loaded.pack()
    return loaded


def srgb(hex_colour):
    """"#rrggbb" as 0..1 values, as stored in a colour texture."""
    h = hex_colour.lstrip("#")
    return np.array([int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)], dtype=np.float32)


def linear(hex_colour):
    c = srgb(hex_colour)
    return tuple(float(x) for x in np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4))


def normal_from_height(height, texel, mask, strength=1.0):
    """A tangent-space normal map (+Y up, as glTF wants) from a height field in the same units as `texel`."""
    h = g.dilate(height, mask, 4)
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2
    size = np.maximum(g.dilate(texel, mask, 4), 1e-6)
    nx, ny = -dx / size * strength, -dy / size * strength
    edge = mask & np.roll(mask, 1, 0) & np.roll(mask, -1, 0) & np.roll(mask, 1, 1) & np.roll(mask, -1, 1)
    nx, ny = np.where(edge, nx, 0), np.where(edge, ny, 0)
    n = np.stack([np.clip(nx, -1, 1), np.clip(ny, -1, 1), np.ones_like(nx)], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return (n * 0.5 + 0.5).astype(np.float32)


def brow_mask(p, spec):
    """(density, direction angle) of the eyebrows at points of the face."""
    thick = float(spec.get("browThickness", 1.0))
    x, y = np.abs(p[:, 0]), p[:, 1]
    xs = np.array([9.0, 16, 28, 40, 48, 56])
    ys = np.array([14.5, 16.6, 19.2, 21.0, 19.4, 15.0])
    half = np.array([3.6, 4.4, 4.0, 3.3, 2.2, 0.9]) * thick
    mid = np.interp(x, xs, ys)
    wide = np.interp(x, xs, half)
    d = np.abs(y - mid) / wide
    out = g.smoothstep(1.35, 0.55, d) * g.smoothstep(6.5, 11, x) * g.smoothstep(59, 52, x) * (p[:, 2] > -20)
    return out


def stubble_mask(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    # the line of a beard: from the sideburn down across the cheek to the corner of the mouth, then over the lip
    cheek = np.interp(x, [0, 8, 18, 27, 36, 48, 60, 70, 80], [-47, -49, -52, -58, -57, -45, -30, -12, -12])
    low = g.smoothstep(cheek + 4, cheek - 5, y)
    neck = g.smoothstep(-150, -124, y)
    back = g.smoothstep(-102, -82, z)
    philtrum = 1 - 0.45 * np.exp(-((x / 3.0) ** 2)) * g.smoothstep(-62, -50, y)
    return low * neck * back * philtrum


def skin(parts, spec, size, seed, ex):
    """Albedo, normal and occlusion-roughness-metal maps for every part that wears skin.

    Each part carries `paint`, per vertex: 0 occlusion, 1 lips, 2 scalp hair, 3 inside of the mouth, 4 waterline,
    5 lid weight."""
    out = np.zeros((size, size, 3 + 6), dtype=np.float32)
    mask = np.zeros((size, size), dtype=bool)
    texel = np.zeros((size, size), dtype=np.float32)
    for part in parts:
        maps, m, t = g.rasterise(part, np.concatenate([part.verts, part.paint], axis=1), size)
        out[m], texel[m] = maps[m], t[m]
        mask |= m
    at = np.nonzero(mask)
    p = out[at][:, 0:3].astype(np.float64)
    ao, lips, scalp, cavity, water, lid = (out[at][:, i].astype(np.float64) for i in range(3, 9))
    n = len(p)
    x, y = p[:, 0], p[:, 1]
    ax = np.abs(x)

    def noise(scale, s):
        return g.value_noise(p / scale, seed + s) - 0.5

    def near(point, radius):
        q = p.copy()
        q[:, 0] = ax
        return np.exp(-(((q - point) / radius) ** 2).sum(axis=1))

    tone = srgb(spec.get("tone", "#bd8b72")).astype(np.float64)
    rgb = np.tile(tone, (n, 1))
    # skin is never one colour: patches of red, yellow and darker pigment at several sizes
    red_patch = noise(7.0, 1) + 0.6 * noise(2.6, 2)
    yellow = noise(19.0, 3)
    dark = noise(34.0, 4) + 0.5 * noise(11.0, 5) + 0.35 * noise(1.9, 6)
    rgb *= 1 + red_patch[:, None] * np.array([0.02, -0.07, -0.055])
    rgb *= 1 + yellow[:, None] * np.array([0.015, 0.03, -0.05])
    rgb *= 1 + dark[:, None] * 0.13
    # fine veins and capillaries just under the surface
    cool = g.smoothstep(0.62, 0.8, g.value_noise(p / 5.5, seed + 27)) * g.smoothstep(0.4, 0.7, g.value_noise(p / 13.0, seed + 28))
    rgb *= 1 - cool[:, None] * np.array([0.09, 0.04, 0.0])

    redness = float(spec.get("redness", 1.0))
    red = 0.75 * near((38, -30, 0), (19, 16, 30)) + 1.0 * near((0, -33, 45), (13, 11, 16)) + 0.55 * near((13, -40, 28), (8, 8, 12))
    red += 0.45 * near((0, -103, 20), (17, 13, 22)) + 0.35 * near((0, -56, 28), (20, 8, 18))
    ears = g.smoothstep(68, 80, ax) * g.smoothstep(-60, -45, y) * g.smoothstep(20, 8, y) * (p[:, 2] < -60)
    red = np.clip(red * (0.7 + 0.8 * (noise(5.0, 7) + 0.5)), 0, 1.4) + 0.3 * ears
    rgb *= 1 + (red * redness)[:, None] * np.array([0.02, -0.1, -0.08])

    fold = np.exp(-(((y - (8.4 - ((ax - ex) / 17.0) ** 2 * 5.0)) / 1.1) ** 2)) * g.smoothstep(17, 11, np.abs(ax - ex)) * (p[:, 2] > 0)
    rgb *= 1 - fold[:, None] * np.array([0.1, 0.17, 0.17])
    under_eye = near((ex - 3, -12, 8), (13, 5.5, 18))
    rgb *= 1 - under_eye[:, None] * np.array([0.07, 0.12, 0.075])
    lid_tone = np.clip(lid * 1.2, 0, 1)
    rgb *= 1 - lid_tone[:, None] * np.array([0.025, 0.055, 0.045])
    # the forehead runs a little warmer and more even than the cheeks, the jaw cooler
    rgb *= 1 + (g.smoothstep(25, 55, y) * 0.5)[:, None] * np.array([0.01, 0.0, -0.035])

    freckles = float(spec.get("freckles", 0.15))
    if freckles > 0:
        spot = g.smoothstep(0.42, 0.14, g.cells(p / 3.1, seed + 21)) * g.smoothstep(0.55, 0.75, g.value_noise(p / 17.0, seed + 22))
        rgb *= 1 - (freckles * spot * (0.35 + near((20, -18, 20), (45, 30, 45))))[:, None] * np.array([0.2, 0.34, 0.4])
    mole = g.smoothstep(0.085, 0.04, g.cells(p / 31.0, seed + 23)) * float(spec.get("moles", 0.7))
    rgb *= 1 - mole[:, None] * np.array([0.16, 0.28, 0.3])

    lip_colour = srgb(spec.get("lipColor", "#a4625b")).astype(np.float64)
    lip_edge = np.clip(g.smoothstep(0.42, 0.92, lips + 0.16 * noise(1.1, 8)), 0, 1)
    strength = float(spec.get("lipStrength", 0.72))
    lip_rgb = lip_colour * (1 + 0.16 * noise(2.4, 9) + 0.1 * noise(0.8, 10))[:, None]
    rgb = rgb * (1 - (lip_edge * strength)[:, None]) + lip_rgb * (lip_edge * strength)[:, None]

    hair = srgb(spec.get("hairColor", "#3a2a1f")).astype(np.float64)
    beard = float(spec.get("stubble", 0.3))
    stubble = stubble_mask(p) * (1 - lip_edge) * (1 - cavity.clip(0, 1) * 0)
    if beard > 0:
        patch = 0.7 + 0.6 * (noise(8.0, 11) + 0.5)
        density = np.clip(stubble * patch * beard, 0, 1)
        shadow = (density * 0.3)[:, None]
        rgb = rgb * (1 - shadow) + np.array([0.33, 0.29, 0.28]) * shadow
        dots = g.smoothstep(0.5, 0.15, g.cells(p / 0.95, seed + 12)) * g.smoothstep(0.3, 0.65, g.value_noise(p / 2.2, seed + 25))
        shade = (dots * np.clip(density * 1.3, 0, 1) * 0.5)[:, None]
        rgb = rgb * (1 - shade) + hair * 0.55 * shade

    # brows, painted under the brow hairs so no gaps show
    brows = brow_mask(p, spec)
    strands = g.value_noise(np.stack([(x * 0.55 - y * np.sign(x) * 0.83) / 0.55, (x * np.sign(x) * 0.83 + y * 0.55) / 2.8, p[:, 2] / 2.8], axis=1), seed + 13)
    cover = np.clip(brows * (0.35 + 0.75 * strands) * 0.82, 0, 1)[:, None]
    rgb = rgb * (1 - cover) + hair * 0.8 * cover

    # under the hair cards the scalp takes the hair's colour, so no skin shines through
    flow = 0.8 + 0.4 * g.value_noise(p * np.array([1 / 0.8, 1 / 5.0, 1 / 0.8]), seed + 14)
    top = np.clip(scalp, 0, 1)[:, None]
    rgb = rgb * (1 - top) + np.clip(hair * 0.7 * flow[:, None], 0, 1) * top

    # the wet edge of the lids, and the inside of the mouth
    w = g.smoothstep(0.45, 1.0, water)[:, None]
    rgb = rgb * (1 - w) + np.array([0.6, 0.43, 0.38]) * w
    inside = g.smoothstep(0.02, 0.3, cavity)[:, None]
    mucosa = np.array([0.52, 0.22, 0.22]) * (1 - 0.82 * g.smoothstep(0.25, 0.95, cavity))[:, None] * (1 + 0.2 * noise(2.0, 15))[:, None]
    rgb = rgb * (1 - inside) + mucosa * inside

    occl = np.clip(ao, 0, 1)
    # shadowed skin is warm, not grey: light scatters red through it
    deep = 1 - occl
    rgb *= 1 - deep[:, None] * np.array([0.08, 0.15, 0.17])

    pores = g.cells(p / 1.05, seed + 16)
    fine = noise(0.55, 17)
    bumps = noise(4.0, 18)
    depth = float(spec.get("pores", 1.0)) * (1 + 0.8 * near((20, -30, 20), (30, 25, 30)))
    skin_only = (1 - lip_edge) * (1 - inside[:, 0])
    height = (np.minimum(pores, 0.75) * 0.2 + fine * 0.07 + bumps * 0.24) * depth * skin_only
    lines = g.value_noise(p * np.array([1 / 15.0, 1 / 2.4, 1 / 15.0]), seed + 19) - 0.5
    height += lines * 0.22 * g.smoothstep(30, 45, y) * g.smoothstep(85, 65, y) * depth
    crease = g.value_noise(p * np.array([1 / 1.0, 1 / 8.0, 1 / 8.0]), seed + 20) - 0.5
    height += crease * 0.3 * lip_edge
    if beard > 0:
        height += g.smoothstep(0.5, 0.1, g.cells(p / 1.15, seed + 12)) * stubble * beard * 0.14
    rgb *= (1 - 0.055 * g.smoothstep(0.36, 0.1, pores) * skin_only)[:, None]

    rough = float(spec.get("roughness", 0.52)) + 0.22 * noise(6.0, 24) + 0.14 * noise(1.8, 26) + 0.16 * (pores - 0.45)
    rough -= 0.12 * (near((0, -30, 40), (16, 22, 25)) + g.smoothstep(30, 55, y) * g.smoothstep(80, 60, y) * near((0, 45, 20), (40, 40, 40)))
    rough += 0.12 * np.clip(stubble * beard, 0, 1)
    rough = rough * (1 - lip_edge) + 0.44 * lip_edge
    rough = rough * (1 - top[:, 0]) + 0.6 * top[:, 0]
    rough = rough * (1 - w[:, 0]) + 0.12 * w[:, 0]
    rough = rough * (1 - inside[:, 0]) + 0.35 * inside[:, 0]

    albedo = np.zeros((size, size, 3), dtype=np.float32)
    albedo[:] = tone.astype(np.float32)
    albedo[at] = np.clip(rgb, 0, 1)
    orm = np.zeros((size, size, 3), dtype=np.float32)
    orm[..., 0] = 1
    orm[..., 1] = 0.55
    orm[at] = np.stack([0.35 + 0.65 * occl, np.clip(rough, 0.08, 0.9), np.zeros(n)], axis=1)
    heights = np.zeros((size, size), dtype=np.float32)
    heights[at] = height
    normal = normal_from_height(heights, texel, mask)
    return g.dilate(albedo, mask), g.dilate(normal, mask), g.dilate(orm, mask)


def eye(size, colour, seed, iris_uv):
    """One eyeball: iris fibres round a pupil inside a dark rim, and a white with faint veins."""
    v, u = (np.mgrid[0:size, 0:size] + 0.5) / size - 0.5
    r = np.hypot(u, v).ravel()
    a = np.arctan2(v, u).ravel()
    ring = np.stack([np.cos(a), np.sin(a)], axis=1)

    def noise(around, along, s):
        return g.value_noise(np.concatenate([ring * around, (r * along)[:, None]], axis=1), seed + s)

    d = r / iris_uv  # 1 at the rim of the iris
    base = srgb(colour).astype(np.float64)
    fibres = 0.55 * noise(34, 22, 1) + 0.3 * noise(70, 50, 2) + 0.15 * noise(12, 9, 3)
    iris = base * (0.45 + 1.15 * fibres)[:, None]
    collar = np.exp(-(((d - 0.42 - 0.08 * (noise(14, 3, 4) - 0.5)) / 0.085) ** 2))
    iris += collar[:, None] * np.array([0.16, 0.1, 0.02])
    iris *= (1 - 0.3 * g.smoothstep(0.55, 0.75, noise(9, 14, 5)) * g.smoothstep(0.5, 0.75, d))[:, None]
    iris *= (1 - 0.6 * g.smoothstep(0.78, 1.0, d))[:, None]
    iris = np.where((d < 0.33)[:, None], np.array([0.008, 0.006, 0.006]), iris)
    soft = g.smoothstep(0.31, 0.37, d)[:, None]
    iris = iris * soft + 0.008 * (1 - soft)

    # the white: warmer and pinker away from the iris, never pure white
    out = g.smoothstep(0.3, 0.5, r)
    sclera = np.array([0.8, 0.765, 0.73]) - out[:, None] * np.array([0.05, 0.11, 0.11])
    sclera = sclera * (0.97 + 0.06 * noise(8, 8, 6))[:, None]
    warp = a * 9 + 5 * noise(5, 16, 7)
    vein = np.exp(-((np.sin(warp) / 0.11) ** 2)) * g.smoothstep(0.34, 0.47, r) * g.smoothstep(0.45, 0.7, noise(11, 6, 8))
    sclera -= vein[:, None] * np.array([0.05, 0.24, 0.22])
    edge = g.smoothstep(0.95, 1.08, d)[:, None]
    limbus = np.exp(-(((d - 1.02) / 0.07) ** 2))[:, None]
    rgb = iris * (1 - edge) + sclera * edge
    rgb *= 1 - 0.4 * limbus
    rgb *= 1 - 0.34 * g.smoothstep(0.0, 0.16, v.ravel())[:, None]
    return np.clip(rgb, 0, 1).reshape(size, size, 3).astype(np.float32)


def mouth(size, seed):
    """Teeth (left half), gums (top right), tongue (bottom right): colour, normal and roughness."""
    v, u = (np.mgrid[0:size, 0:size] + 0.5) / size
    u, v = u.ravel(), v.ravel()
    p = np.stack([u * size / 6, v * size / 6, np.zeros(len(u))], axis=1)
    n1 = g.value_noise(p / 3, seed + 1) - 0.5
    n2 = g.value_noise(p, seed + 2) - 0.5
    rgb = np.zeros((len(u), 3))
    rough = np.zeros(len(u))
    height = np.zeros(len(u))
    teeth = u < 0.5
    # v runs from under the gum to the biting edge: yellower at the neck, greyer and clearer at the edge
    enamel = np.array([0.86, 0.79, 0.63]) * (1 - g.smoothstep(0.2, 0.75, v))[:, None] + np.array([0.9, 0.87, 0.77]) * g.smoothstep(0.2, 0.75, v)[:, None]
    enamel = enamel - g.smoothstep(0.82, 1.0, v)[:, None] * np.array([0.14, 0.11, 0.04])
    enamel *= (1 + 0.06 * n1 + 0.03 * g.value_noise(p * np.array([3.0, 0.25, 1.0]), seed + 3) - 0.015)[:, None]
    # four columns, front teeth to back: each further back sits deeper in the mouth's shadow
    column = np.minimum((u / 0.125).astype(int), 3)
    enamel *= np.array([1.0, 0.82, 0.6, 0.42])[column][:, None]
    rgb[teeth], rough[teeth] = enamel[teeth], 0.16
    gum = (~teeth) & (v >= 0.5)
    rgb[gum] = (np.array([0.66, 0.33, 0.34]) * (1 + 0.22 * n1 + 0.14 * n2)[:, None])[gum]
    rough[gum] = 0.26
    height[gum] = (n2 * 0.6)[gum]
    tongue = (~teeth) & (v < 0.5)
    papillae = g.smoothstep(0.6, 0.15, g.cells(p / 1.3, seed + 4))
    rgb[tongue] = (np.array([0.64, 0.29, 0.31]) * (1 + 0.2 * n1 + 0.14 * n2 + 0.12 * papillae - 0.05)[:, None])[tongue]
    rough[tongue] = 0.4
    height[tongue] = (papillae * 0.8 + n1)[tongue]
    shape = (size, size)
    albedo = np.clip(rgb, 0, 1).reshape(size, size, 3).astype(np.float32)
    orm = np.stack([np.ones(len(u)), rough, np.zeros(len(u))], axis=1).reshape(size, size, 3).astype(np.float32)
    normal = normal_from_height(height.reshape(shape).astype(np.float32), np.ones(shape, np.float32), np.ones(shape, bool), 0.7)
    return albedo, normal, orm


def strand_atlas(size, colour, seed, strips=8, variation=0.22):
    """Hair cards' texture: `strips` columns of tapering strands, root at v = 0. Returns (h, w, 4) and a normal map.

    Strips 0-3 are dense (they cover), 4-5 medium, 6-7 wispy (hairline and flyaways)."""
    rng = np.random.default_rng(seed)
    w, h = size // 2, size
    acc = np.zeros((h, w), dtype=np.float32)
    tone = np.zeros((h, w), dtype=np.float32)
    tilt = np.zeros((h, w), dtype=np.float32)
    strip = w // strips
    counts = [52, 46, 40, 36, 24, 20, 9, 6]
    rows = np.arange(h)
    t = rows / (h - 1)
    for s in range(strips):
        clumps = rng.uniform(0.12, 0.88, 6)
        for i in range(counts[s % len(counts)]):
            clump = clumps[rng.integers(len(clumps))]
            x0 = np.clip(rng.uniform(0.06, 0.94), 0.06, 0.94)
            length = rng.uniform(0.55, 1.0) if s < 6 else rng.uniform(0.4, 1.0)
            pull = rng.uniform(0.2, 0.85)
            x = x0 + (clump - x0) * pull * t**1.5 + 0.045 * np.sin(t * rng.uniform(3, 9) + rng.uniform(0, 7)) * t
            x = np.clip(x, 0.03, 0.97) * (strip - 1) + s * strip
            start = rng.uniform(0.0, 0.1 if s < 6 else 0.3)
            fade = g.smoothstep(length, length * 0.55, t) * g.smoothstep(start, start + 0.09, t)
            width = rng.uniform(0.8, 1.7) * (1 - 0.45 * t / max(length, 0.1))
            shade = rng.uniform(-1, 1)
            for off in (-2, -1, 0, 1, 2):
                col = np.clip(np.round(x).astype(int) + off, s * strip, (s + 1) * strip - 1)
                cover = np.clip(width + 0.5 - np.abs(col - x), 0, 1) * fade
                better = cover > acc[rows, col]
                acc[rows[better], col[better]] = cover[better]
                tone[rows[better], col[better]] = shade
                tilt[rows[better], col[better]] = np.clip((col[better] - x[better]) / np.maximum(width[better], 0.3), -1, 1)
    if size >= 1024:
        acc = np.clip(acc * 1.15, 0, 1)
    base = srgb(colour)
    root_tip = (0.72 + 0.45 * g.smoothstep(0.0, 0.8, t))[:, None]
    bright = np.clip(root_tip * (1 + variation * tone), 0, 2)
    rgb = np.clip(base[None, None, :] * bright[..., None], 0, 1)
    rgba = np.concatenate([rgb, acc[..., None]], axis=2).astype(np.float32)
    nx = tilt * 0.55
    normal = np.stack([nx * 0.5 + 0.5, np.full_like(nx, 0.5), np.sqrt(1 - nx**2) * 0.5 + 0.5], axis=2)
    return rgba, normal.astype(np.float32)


def lash_strip(width, height, colour, seed):
    """A row of eyelashes, rooted along v = 0 and curving as they go."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((height, width), dtype=np.float32)
    rows = np.arange(height)
    t = rows / (height - 1)
    count = 120
    for i in range(count):
        x0 = (i + rng.uniform(0.1, 0.9)) / count * width
        # short at the inner corner, longest just past the middle
        u = x0 / width
        length = (0.45 + 0.55 * math.sin(math.pi * min(0.98, 0.08 + 0.86 * u))) * rng.uniform(0.72, 1.0)
        bend = (u - 0.45) * width * 0.11 * rng.uniform(0.4, 1.6)
        x = x0 + bend * t**1.7
        half = width / 380 * rng.uniform(0.8, 1.35) * np.clip(1 - t / length, 0, 1) ** 0.6 + 0.25
        fade = g.smoothstep(length, length * 0.8, t)
        for off in range(-4, 5):
            col = np.clip(np.round(x).astype(int) + off, 0, width - 1)
            cover = np.clip(half + 0.5 - np.abs(col - x), 0, 1) * fade
            acc[rows, col] = np.maximum(acc[rows, col], cover)
    rgb = np.ones((height, width, 3), dtype=np.float32) * srgb(colour) * 0.55
    return np.concatenate([rgb, acc[..., None]], axis=2).astype(np.float32)
