# SPDX-License-Identifier: GPL-3.0-or-later
"""Painting the character's textures, all of it computed. Skin is worked out in 3D (from where each texel sits on the
body), so it follows any shape the recipe makes. Distances are millimetres."""

import math
import os

import bpy
import numpy as np

from . import geometry as g


def save(folder, name, data, kind="jpg", colour=True, quality=90):
    """Write an array (row 0 = v 0) as a texture file and return it as a packed Blender image."""
    h, w = data.shape[:2]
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
