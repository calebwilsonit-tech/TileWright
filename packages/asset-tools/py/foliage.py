# SPDX-License-Identifier: GPL-3.0-or-later
"""Botanical foliage engine for Tilewright: procedural leaf-cluster card atlases, bark PBR textures,
hybrid local-mesh canopy-to-leaf-card upgrade, and procedural code-built trees and bushy shrubs.

Runs inside Blender's Python (uses only stdlib, numpy, bpy, bmesh, mathutils — no external deps).
"""

import math
import re

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.kdtree import KDTree

SHRUB_WORDS = ("shrub", "bush", "bushy", "hedge", "bramble", "fern", "azalea", "rhododendron", "boxwood", "hedge", "thicket", "underbrush")
CONIFER_WORDS = ("pine", "spruce", "fir", "cedar", "cypress", "conifer", "evergreen", "redwood", "hemlock", "juniper")
WILLOW_WORDS = ("willow", "weeping")
BIRCH_WORDS = ("birch", "aspen", "poplar")
AUTUMN_WORDS = ("autumn", "fall", "maple", "amber", "golden", "crimson", "orange", "scarlet")
BLOSSOM_WORDS = ("blossom", "cherry", "sakura", "flower", "flowering", "bloom", "pink")
BERRY_WORDS = ("berry", "berries", "holly", "hawthorn", "rosehip")
OAK_WORDS = ("oak", "gnarled", "ancient", "elm", "beech", "chestnut", "walnut", "sycamore")


def classify_prompt(prompt):
    """Infer botanical traits from a free-form prompt without hardcoding any single asset."""
    words = set(re.findall("[a-z]+", (prompt or "").lower()))
    is_shrub = bool(words & set(SHRUB_WORDS))
    if words & set(CONIFER_WORDS):
        species = "conifer"
    elif words & set(WILLOW_WORDS):
        species = "willow"
    elif words & set(BIRCH_WORDS):
        species = "birch"
    elif is_shrub:
        species = "shrub"
    else:
        species = "oak"
    autumn = bool(words & set(AUTUMN_WORDS))
    blossom = bool(words & set(BLOSSOM_WORDS))
    berries = bool(words & set(BERRY_WORDS))
    return {
        "species": species,
        "shrub": is_shrub,
        "autumn": autumn,
        "blossom": blossom,
        "berries": berries,
    }


def _srgb_to_lin(c):
    c = np.clip(np.asarray(c, np.float32), 0.0, 1.0)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def _lin_to_srgb(c):
    c = np.clip(np.asarray(c, np.float32), 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 1e-9) ** (1.0 / 2.4) - 0.055).astype(np.float32)


def _dilate_rgb(rgb, mask, iterations=12):
    """Fill transparent texels with nearby leaf colours so mipmapping/filtering never produces dark or white halos."""
    out = rgb.copy()
    filled = mask.copy()
    for _ in range(iterations):
        if filled.all():
            break
        acc = np.zeros_like(out)
        cnt = np.zeros(filled.shape, np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            sy = slice(max(0, -dy), out.shape[0] - max(0, dy))
            sx = slice(max(0, -dx), out.shape[1] - max(0, dx))
            ty = slice(max(0, dy), out.shape[0] - max(0, -dy))
            tx = slice(max(0, dx), out.shape[1] - max(0, -dx))
            f = filled[sy, sx]
            acc[ty, tx] += out[sy, sx] * f[..., None]
            cnt[ty, tx] += f
        grow = (~filled) & (cnt > 0)
        if not grow.any():
            break
        out[grow] = acc[grow] / cnt[grow, None]
        filled |= grow
    return out


def _draw_segment(rgba, height_map, rough_map, p0, p1, w0, w1, colour, h_val=0.35, rough=0.88):
    """Rasterize a tapered woody twig segment into the tile buffers."""
    h, w = rgba.shape[:2]
    x0, y0 = p0[0] * w, p0[1] * h
    x1, y1 = p1[0] * w, p1[1] * h
    pad = max(w0, w1) * max(w, h) + 2.0
    ix0 = max(0, int(math.floor(min(x0, x1) - pad)))
    ix1 = min(w, int(math.ceil(max(x0, x1) + pad)))
    iy0 = max(0, int(math.floor(min(y0, y1) - pad)))
    iy1 = min(h, int(math.ceil(max(y0, y1) + pad)))
    if ix0 >= ix1 or iy0 >= iy1:
        return
    yy, xx = np.mgrid[iy0:iy1, ix0:ix1].astype(np.float32)
    dx, dy = x1 - x0, y1 - y0
    seg_len2 = max(dx * dx + dy * dy, 1e-6)
    t = np.clip(((xx - x0) * dx + (yy - y0) * dy) / seg_len2, 0.0, 1.0)
    px = x0 + dx * t
    py = y0 + dy * t
    dist = np.hypot(xx - px, yy - py)
    rad = (w0 * (1.0 - t) + w1 * t) * w
    aa = np.clip((rad + 0.75 - dist) / 1.5, 0.0, 1.0)
    hit = aa > 0.01
    if not hit.any():
        return
    ridge = np.sqrt(np.clip(1.0 - (dist / np.maximum(rad, 1e-4)) ** 2, 0.0, 1.0))
    shade = 0.72 + 0.28 * ridge
    col = np.clip(np.asarray(colour, np.float32)[None, None, :] * shade[..., None], 0.0, 1.0)
    cur_a = rgba[iy0:iy1, ix0:ix1, 3]
    out_a = aa + cur_a * (1.0 - aa)
    blend = aa / np.maximum(out_a, 1e-6)
    rgba[iy0:iy1, ix0:ix1, :3] = col * blend[..., None] + rgba[iy0:iy1, ix0:ix1, :3] * (1.0 - blend[..., None])
    rgba[iy0:iy1, ix0:ix1, 3] = out_a
    height_map[iy0:iy1, ix0:ix1] = np.where(hit, np.maximum(height_map[iy0:iy1, ix0:ix1], h_val + 0.12 * ridge), height_map[iy0:iy1, ix0:ix1])
    rough_map[iy0:iy1, ix0:ix1] = np.where(aa > 0.4, rough, rough_map[iy0:iy1, ix0:ix1])


def _draw_leaf(rgba, height_map, rough_map, cx, cy, length, width, angle, species, base_col, tip_col, vein_col, layer_h, rough=0.48):
    """Rasterize one detailed botanical leaf blade (lobed oak, serrated shrub, lance willow, or blossom petal)."""
    h, w = rgba.shape[:2]
    ca, sa = math.cos(angle), math.sin(angle)
    # Leaf extends from base (0, 0) to tip (0, length) along rotated +v axis
    rx = length * w * 1.15
    ry = width * w * 1.35
    rad = math.hypot(rx, ry) + 2.0
    pcx, pcy = cx * w, cy * h
    ix0 = max(0, int(math.floor(pcx - rad)))
    ix1 = min(w, int(math.ceil(pcx + rad)))
    iy0 = max(0, int(math.floor(pcy - rad)))
    iy1 = min(h, int(math.ceil(pcy + rad)))
    if ix0 >= ix1 or iy0 >= iy1:
        return
    yy, xx = np.mgrid[iy0:iy1, ix0:ix1].astype(np.float32)
    dx = (xx - pcx) / w
    dy = (yy - pcy) / h
    # Rotate into leaf-local frame: v along leaf axis [0, 1], u across [-1, 1]
    u_raw = dx * ca + dy * sa
    v_raw = -dx * sa + dy * ca
    v = v_raw / max(length, 1e-5)
    # Slight natural S-curve bend of the leaf spine
    bend = 0.06 * np.sin(v * math.pi)
    u = (u_raw - bend * width) / max(width * 0.5, 1e-5)
    in_v = (v >= -0.02) & (v <= 1.02)
    vc = np.clip(v, 0.0, 1.0)
    if species == "oak":
        # Classic deeply-lobed oak silhouette: narrow base, 4-5 rounded lobes, rounded tip
        envelope = np.sin(np.pi * (vc ** 0.72)) * (0.45 + 0.55 * np.sin(np.pi * np.clip(vc * 1.05, 0.0, 1.0)))
        lobes = 0.68 + 0.36 * (np.sin(4.5 * np.pi * vc) ** 2) * np.sin(np.pi * vc)
        half_w = envelope * lobes
    elif species == "willow":
        # Long slender tapering lance leaf
        half_w = np.sin(np.pi * (vc ** 0.65)) * 0.95
    elif species == "birch":
        # Diamond-ovate birch leaf with fine double-serrated edge
        envelope = np.where(vc < 0.38, (vc / 0.38) ** 0.75, ((1.0 - vc) / 0.62) ** 0.85)
        serr = 0.93 + 0.07 * np.sin(18.0 * np.pi * vc)
        half_w = envelope * serr
    elif species == "blossom":
        # Soft notched 5-petal blossom cluster silhouette
        ang = np.arctan2(u, (vc - 0.5) * 2.0)
        r = np.hypot(u, (vc - 0.5) * 2.0)
        petal = 0.72 + 0.28 * np.cos(5.0 * ang)
        aa = np.clip((petal - r) * 14.0, 0.0, 1.0) * in_v
        hit = aa > 0.01
        if not hit.any():
            return
        center_glow = np.exp(-((r * 2.6) ** 2))
        col = np.asarray(base_col, np.float32) * (1.0 - center_glow[..., None]) + np.asarray(tip_col, np.float32) * center_glow[..., None]
        col = np.clip(col * (0.85 + 0.2 * (1.0 - r * 0.4))[..., None], 0.0, 1.0)
        cur_a = rgba[iy0:iy1, ix0:ix1, 3]
        out_a = aa + cur_a * (1.0 - aa)
        blend = aa / np.maximum(out_a, 1e-6)
        rgba[iy0:iy1, ix0:ix1, :3] = col * blend[..., None] + rgba[iy0:iy1, ix0:ix1, :3] * (1.0 - blend[..., None])
        rgba[iy0:iy1, ix0:ix1, 3] = out_a
        height_map[iy0:iy1, ix0:ix1] = np.where(aa > 0.4, layer_h + 0.15 * (1.0 - np.clip(r, 0.0, 1.0)), height_map[iy0:iy1, ix0:ix1])
        rough_map[iy0:iy1, ix0:ix1] = np.where(aa > 0.4, 0.55, rough_map[iy0:iy1, ix0:ix1])
        return
    else:
        # Bushy shrub / broadleaf ovate serrated leaf
        envelope = np.sin(np.pi * (vc ** 0.72))
        serr = 0.92 + 0.08 * np.sin(14.0 * np.pi * vc) * np.sin(np.pi * vc)
        half_w = envelope * serr

    au = np.abs(u)
    edge_px = (half_w - au) * (width * 0.5 * w)
    aa = np.clip(edge_px + 0.6, 0.0, 1.0) * in_v.astype(np.float32)
    hit = aa > 0.01
    if not hit.any():
        return
    # Midrib + angled lateral veins
    midrib = np.exp(-((au / 0.065) ** 2)) * (1.0 - 0.5 * vc)
    lat_phase = (vc * 6.5 - au * 1.45)
    lat_vein = np.exp(-(((lat_phase - np.round(lat_phase)) / 0.08) ** 2)) * np.clip(1.0 - au / np.maximum(half_w, 0.05), 0.0, 1.0) * 0.45
    vein = np.clip(midrib + lat_vein, 0.0, 1.0)
    # Natural leaf gradient: darker at petiole/base, brighter warm sunlit towards tip and edges
    grad = np.clip(0.15 + 0.85 * vc + 0.12 * (au / np.maximum(half_w, 0.05)), 0.0, 1.0)
    col = np.asarray(base_col, np.float32)[None, None, :] * (1.0 - grad[..., None]) + np.asarray(tip_col, np.float32)[None, None, :] * grad[..., None]
    # Subtle side-of-midrib fold shading (gives crisp 3D depth on every individual leaf!)
    fold = 0.91 + 0.09 * np.tanh(u * 2.5)
    col = col * fold[..., None] * (1.0 - 0.28 * vein[..., None]) + np.asarray(vein_col, np.float32)[None, None, :] * (0.28 * vein[..., None])
    col = np.clip(col, 0.0, 1.0)

    cur_a = rgba[iy0:iy1, ix0:ix1, 3]
    out_a = aa + cur_a * (1.0 - aa)
    blend = aa / np.maximum(out_a, 1e-6)
    rgba[iy0:iy1, ix0:ix1, :3] = col * blend[..., None] + rgba[iy0:iy1, ix0:ix1, :3] * (1.0 - blend[..., None])
    rgba[iy0:iy1, ix0:ix1, 3] = out_a
    # Cupped 3D leaf heightfield for crisp tangent-space normal map
    cup = 0.16 * (1.0 - np.clip(au / np.maximum(half_w, 0.05), 0.0, 1.0) ** 2) - 0.07 * midrib + 0.04 * lat_vein
    height_map[iy0:iy1, ix0:ix1] = np.where(aa > 0.35, layer_h + cup, height_map[iy0:iy1, ix0:ix1])
    rough_map[iy0:iy1, ix0:ix1] = np.where(aa > 0.35, rough - 0.06 * vein, rough_map[iy0:iy1, ix0:ix1])


def _draw_berry(rgba, height_map, rough_map, cx, cy, radius, colour, layer_h):
    h, w = rgba.shape[:2]
    pcx, pcy = cx * w, cy * h
    r_px = radius * w
    ix0 = max(0, int(math.floor(pcx - r_px - 2)))
    ix1 = min(w, int(math.ceil(pcx + r_px + 2)))
    iy0 = max(0, int(math.floor(pcy - r_px - 2)))
    iy1 = min(h, int(math.ceil(pcy + r_px + 2)))
    if ix0 >= ix1 or iy0 >= iy1:
        return
    yy, xx = np.mgrid[iy0:iy1, ix0:ix1].astype(np.float32)
    dx = (xx - pcx) / max(r_px, 1e-4)
    dy = (yy - pcy) / max(r_px, 1e-4)
    r2 = dx * dx + dy * dy
    aa = np.clip((1.0 - np.sqrt(r2)) * r_px + 0.6, 0.0, 1.0)
    hit = aa > 0.01
    if not hit.any():
        return
    nz = np.sqrt(np.clip(1.0 - r2, 0.0, 1.0))
    light = np.clip(0.35 + 0.65 * (0.4 * dx + 0.5 * dy + 0.75 * nz), 0.2, 1.2)
    spec = np.clip(0.35 * dx + 0.55 * dy + 0.75 * nz, 0.0, 1.0) ** 14 * 0.45
    col = np.clip(np.asarray(colour, np.float32)[None, None, :] * light[..., None] + spec[..., None], 0.0, 1.0)
    cur_a = rgba[iy0:iy1, ix0:ix1, 3]
    out_a = aa + cur_a * (1.0 - aa)
    blend = aa / np.maximum(out_a, 1e-6)
    rgba[iy0:iy1, ix0:ix1, :3] = col * blend[..., None] + rgba[iy0:iy1, ix0:ix1, :3] * (1.0 - blend[..., None])
    rgba[iy0:iy1, ix0:ix1, 3] = out_a
    height_map[iy0:iy1, ix0:ix1] = np.where(aa > 0.35, layer_h + 0.22 * nz, height_map[iy0:iy1, ix0:ix1])
    rough_map[iy0:iy1, ix0:ix1] = np.where(aa > 0.35, 0.18, rough_map[iy0:iy1, ix0:ix1])


def make_leaf_atlas(traits, palette, size=1024, seed=1):
    """Build a 4x4 (16-tile) procedural botanical sprig atlas: (colour_rgba_srgb, normal_rgb, rough_gray)."""
    rng = np.random.default_rng(seed)
    grid = 4
    tile = size // grid
    atlas_rgba = np.zeros((size, size, 4), np.float32)
    atlas_h = np.zeros((size, size), np.float32)
    atlas_r = np.full((size, size), 0.74, np.float32)

    shadow_c = np.asarray(palette["shadow"], np.float32)
    mid_c = np.asarray(palette["mid"], np.float32)
    tip_c = np.asarray(palette["tip"], np.float32)
    twig_c = np.asarray(palette["twig"], np.float32)
    species = traits["species"]

    for gy in range(grid):
        for gx in range(grid):
            rgba = np.zeros((tile, tile, 4), np.float32)
            hmap = np.zeros((tile, tile), np.float32)
            rmap = np.full((tile, tile), 0.74, np.float32)

            # Main stem + 6 branching lateral shoots inside [0.06, 0.94] so no tile bleeds across borders
            lean = rng.uniform(-0.07, 0.07)
            p_base = (0.50 + rng.uniform(-0.03, 0.03), 0.05)
            p_mid = (0.50 + lean * 0.6, 0.46)
            p_top = (0.50 + lean * 1.4, 0.86)
            _draw_segment(rgba, hmap, rmap, p_base, p_mid, 0.013, 0.009, twig_c)
            _draw_segment(rgba, hmap, rmap, p_mid, p_top, 0.009, 0.005, twig_c)

            shoots = [(p_base, p_mid), (p_mid, p_top)]
            for s_idx, t_frac in enumerate((0.18, 0.28, 0.42, 0.54, 0.68, 0.78)):
                side = -1.0 if (s_idx % 2 == 0) else 1.0
                sx = p_base[0] * (1 - t_frac) + p_top[0] * t_frac + lean * 0.2 * math.sin(t_frac * math.pi)
                sy = p_base[1] * (1 - t_frac) + p_top[1] * t_frac
                ang = side * rng.uniform(0.55, 1.12) + rng.uniform(-0.1, 0.1)
                slen = rng.uniform(0.24, 0.36) * (1.08 - 0.38 * t_frac)
                ex = float(np.clip(sx + math.sin(ang) * slen, 0.10, 0.90))
                ey = float(np.clip(sy + math.cos(ang) * slen, 0.12, 0.90))
                _draw_segment(rgba, hmap, rmap, (sx, sy), (ex, ey), 0.0075, 0.0035, twig_c)
                shoots.append(((sx, sy), (ex, ey)))

            if species == "conifer":
                # Dense radiating pine needle sprays along every shoot
                for (x0, y0), (x1, y1) in shoots:
                    base_ang = math.atan2(x1 - x0, y1 - y0)
                    for k in range(20):
                        t = rng.uniform(0.1, 1.0)
                        px = x0 + (x1 - x0) * t
                        py = y0 + (y1 - y0) * t
                        side = -1.0 if (k % 2 == 0) else 1.0
                        n_ang = base_ang + side * rng.uniform(0.25, 1.15)
                        n_len = rng.uniform(0.09, 0.15)
                        nx = float(np.clip(px + math.sin(n_ang) * n_len, 0.04, 0.96))
                        ny = float(np.clip(py + math.cos(n_ang) * n_len, 0.04, 0.96))
                        mix = rng.uniform(0.0, 1.0)
                        ncol = shadow_c * (1.0 - mix) + tip_c * mix
                        _draw_segment(rgba, hmap, rmap, (px, py), (nx, ny), 0.0048, 0.0020, ncol, h_val=0.45 + 0.3 * mix, rough=0.70)
            else:
                # Place 34-42 finer, botanically proportioned overlapping leaves from back (darker) to front (brighter)
                n_leaves = 42 if traits["shrub"] else 36
                leaves_spec = []
                for idx in range(n_leaves):
                    (x0, y0), (x1, y1) = shoots[idx % len(shoots)]
                    t = rng.uniform(0.15, 1.0)
                    px = x0 + (x1 - x0) * t
                    py = y0 + (y1 - y0) * t
                    shoot_ang = math.atan2(x1 - x0, y1 - y0)
                    side = -1.0 if (idx % 2 == 0) else 1.0
                    # Angle in _draw_leaf has v along (-sin(a), cos(a)) -> match shoot_ang via -shoot_ang
                    l_ang = -shoot_ang + side * rng.uniform(0.32, 1.08) + rng.uniform(-0.22, 0.22)
                    if species == "willow":
                        l_len = rng.uniform(0.18, 0.26)
                        l_wid = rng.uniform(0.036, 0.052)
                    elif traits["shrub"]:
                        l_len = rng.uniform(0.105, 0.16)
                        l_wid = rng.uniform(0.062, 0.095)
                    else:
                        l_len = rng.uniform(0.125, 0.185)
                        l_wid = rng.uniform(0.072, 0.112)
                    depth_t = idx / max(n_leaves - 1, 1)
                    leaves_spec.append((depth_t, px, py, l_len, l_wid, l_ang))
                # Terminal crown leaves at shoot tips so silhouettes are full and feathery
                for (x0, y0), (x1, y1) in shoots:
                    shoot_ang = math.atan2(x1 - x0, y1 - y0)
                    l_len = rng.uniform(0.11, 0.165)
                    l_wid = rng.uniform(0.068, 0.10) if species != "willow" else rng.uniform(0.036, 0.052)
                    leaves_spec.append((0.92, x1, y1, l_len, l_wid, -shoot_ang + rng.uniform(-0.22, 0.22)))

                for depth_t, px, py, l_len, l_wid, l_ang in leaves_spec:
                    jitter = rng.uniform(0.86, 1.14, size=3).astype(np.float32)
                    b_col = np.clip((shadow_c * (1.0 - depth_t * 0.65) + mid_c * (depth_t * 0.65)) * jitter, 0.0, 1.0)
                    t_col = np.clip((mid_c * (1.0 - depth_t * 0.7) + tip_c * (depth_t * 0.7)) * jitter, 0.0, 1.0)
                    v_col = np.clip(t_col * 1.16 + 0.03, 0.0, 1.0)
                    _draw_leaf(rgba, hmap, rmap, px, py, l_len, l_wid, l_ang, species, b_col, t_col, v_col, 0.25 + 0.55 * depth_t, rough=0.74)

                if traits["blossom"]:
                    for b_idx in range(5):
                        (x0, y0), (x1, y1) = shoots[(b_idx + 1) % len(shoots)]
                        t = rng.uniform(0.4, 0.95)
                        px, py = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
                        _draw_leaf(rgba, hmap, rmap, px, py, rng.uniform(0.11, 0.15), rng.uniform(0.11, 0.15), rng.uniform(0, math.tau), "blossom",
                                   (0.95, 0.72, 0.78), (0.98, 0.92, 0.55), (1.0, 0.9, 0.92), 0.85)

                if traits["berries"] and ((gx + gy) % 2 == 0):
                    berry_col = np.array([0.70, 0.09, 0.11], np.float32)
                    for b_idx in range(3):
                        (x0, y0), (x1, y1) = shoots[(b_idx * 2 + 1) % len(shoots)]
                        t = rng.uniform(0.35, 0.85)
                        px = float(np.clip(x0 + (x1 - x0) * t + rng.uniform(-0.04, 0.04), 0.14, 0.86))
                        py = float(np.clip(y0 + (y1 - y0) * t + rng.uniform(-0.04, 0.04), 0.14, 0.86))
                        _draw_berry(rgba, hmap, rmap, px, py, rng.uniform(0.017, 0.024), berry_col, 0.88)

            # Dilate RGB into transparent pixels per tile so tile borders never bleed into neighbours
            rgba[..., :3] = _dilate_rgb(rgba[..., :3], rgba[..., 3] > 0.5, iterations=14)
            y0, y1 = gy * tile, (gy + 1) * tile
            x0, x1 = gx * tile, (gx + 1) * tile
            atlas_rgba[y0:y1, x0:x1] = rgba
            atlas_h[y0:y1, x0:x1] = hmap
            atlas_r[y0:y1, x0:x1] = rmap

    # Tangent-space normal map from heightfield gradients
    gx = np.gradient(atlas_h, axis=1) * 5.0
    gy = np.gradient(atlas_h, axis=0) * 5.0
    nz = np.ones_like(gx)
    norm = np.stack([-gx, -gy, nz], axis=-1)
    norm /= np.maximum(np.linalg.norm(norm, axis=-1, keepdims=True), 1e-6)
    normal_rgb = np.clip(norm * 0.5 + 0.5, 0.0, 1.0).astype(np.float32)
    return atlas_rgba, normal_rgb, atlas_r


def _tileable_noise(size, freq_x, freq_y, rng):
    """Smooth tileable 2D value noise via bilinear upsampling on periodic lattice."""
    grid = rng.random((freq_y, freq_x)).astype(np.float32)
    yy = np.linspace(0, freq_y, size, endpoint=False)
    xx = np.linspace(0, freq_x, size, endpoint=False)
    y0 = np.floor(yy).astype(np.int32) % freq_y
    x0 = np.floor(xx).astype(np.int32) % freq_x
    y1 = (y0 + 1) % freq_y
    x1 = (x0 + 1) % freq_x
    fy = (yy - np.floor(yy)).astype(np.float32)
    fx = (xx - np.floor(xx)).astype(np.float32)
    fy = fy * fy * (3.0 - 2.0 * fy)
    fx = fx * fx * (3.0 - 2.0 * fx)
    v00 = grid[y0[:, None], x0[None, :]]
    v10 = grid[y0[:, None], x1[None, :]]
    v01 = grid[y1[:, None], x0[None, :]]
    v11 = grid[y1[:, None], x1[None, :]]
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy[:, None]) + (v01 * (1 - fx) + v11 * fx) * fy[:, None]


def make_bark_textures(traits, base_srgb, size=512, seed=1):
    """Generate seamless procedural furrowed bark colour, normal, and roughness maps."""
    rng = np.random.default_rng(seed + 101)
    if traits["species"] == "birch":
        base = np.array([0.84, 0.82, 0.78], np.float32)
        cracks = _tileable_noise(size, 6, 48, rng)
        lenticels = (cracks > 0.76).astype(np.float32)
        grain = _tileable_noise(size, 32, 16, rng)
        h = 0.75 - 0.35 * lenticels + 0.12 * grain
        col = base[None, None, :] * (0.90 + 0.12 * grain)[..., None] * (1.0 - 0.68 * lenticels)[..., None]
        rough = np.clip(0.68 + 0.2 * lenticels, 0.4, 0.95)
    else:
        base = np.asarray(base_srgb, np.float32)
        # Deep vertical bark ridges + fine cross fissures
        warp = _tileable_noise(size, 8, 6, rng)
        f1 = _tileable_noise(size, 28, 6, rng)
        f2 = _tileable_noise(size, 64, 14, rng)
        f3 = _tileable_noise(size, 128, 48, rng)
        ridges = np.clip(0.55 * f1 + 0.30 * f2 + 0.15 * f3 + 0.12 * np.sin(warp * math.tau * 3.0), 0.0, 1.0)
        h = ridges ** 1.35
        dark = base * 0.42
        light = np.clip(base * 1.32 + 0.03, 0.0, 1.0)
        col = dark[None, None, :] * (1.0 - h[..., None]) + light[None, None, :] * h[..., None]
        # Subtle moss speckle in bark crevices
        moss = np.clip((_tileable_noise(size, 16, 16, rng) - 0.68) * 3.0, 0.0, 1.0) * (1.0 - h)
        col = col * (1.0 - 0.35 * moss[..., None]) + np.array([0.16, 0.26, 0.10], np.float32)[None, None, :] * (0.35 * moss[..., None])
        rough = np.clip(0.76 + 0.18 * (1.0 - h), 0.6, 0.96)
    gx = np.gradient(h, axis=1) * 7.0
    gy = np.gradient(h, axis=0) * 7.0
    norm = np.stack([-gx, -gy, np.ones_like(gx)], axis=-1)
    norm /= np.maximum(np.linalg.norm(norm, axis=-1, keepdims=True), 1e-6)
    normal_rgb = np.clip(norm * 0.5 + 0.5, 0.0, 1.0).astype(np.float32)
    return np.clip(col, 0.0, 1.0).astype(np.float32), normal_rgb, rough.astype(np.float32)


def _pack_image(name, data, is_color=True):
    """Create a packed Blender image from (H, W, 3|4) float32 array in [0, 1]."""
    h, w = data.shape[:2]
    if data.ndim == 2:
        rgba = np.dstack([data, data, data, np.ones((h, w), np.float32)])
    elif data.shape[2] == 3:
        rgba = np.dstack([data, np.ones((h, w), np.float32)])
    else:
        rgba = data
    im = bpy.data.images.new(name, w, h, alpha=True)
    im.colorspace_settings.name = "sRGB" if is_color else "Non-Color"
    im.pixels.foreach_set(np.clip(rgba, 0.0, 1.0).astype(np.float32).ravel())
    im.update()
    im.pack()
    return im


def make_foliage_material(name, atlas_rgba, atlas_normal, atlas_rough, use_vcol=True):
    """Create an alpha-masked double-sided Principled BSDF foliage material (glTF alphaMode: MASK)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.surface_render_method = "DITHERED"
    mat.use_backface_culling = False
    t = mat.node_tree
    bsdf = t.nodes["Principled BSDF"]

    tex_c = t.nodes.new("ShaderNodeTexImage")
    tex_c.image = _pack_image(f"{name}_albedo", atlas_rgba, is_color=True)

    if use_vcol:
        vc = t.nodes.new("ShaderNodeVertexColor")
        vc.layer_name = "Tint"
        mix = t.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        t.links.new(tex_c.outputs["Color"], mix.inputs[6])
        t.links.new(vc.outputs["Color"], mix.inputs[7])
        t.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    else:
        t.links.new(tex_c.outputs["Color"], bsdf.inputs["Base Color"])

    gt = t.nodes.new("ShaderNodeMath")
    gt.operation = "GREATER_THAN"
    gt.inputs[1].default_value = 0.45
    t.links.new(tex_c.outputs["Alpha"], gt.inputs[0])
    t.links.new(gt.outputs[0], bsdf.inputs["Alpha"])

    tex_n = t.nodes.new("ShaderNodeTexImage")
    tex_n.image = _pack_image(f"{name}_normal", atlas_normal, is_color=False)
    nm = t.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.48
    t.links.new(tex_n.outputs["Color"], nm.inputs["Color"])
    t.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

    tex_r = t.nodes.new("ShaderNodeTexImage")
    tex_r.image = _pack_image(f"{name}_rough", atlas_rough, is_color=False)
    t.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.22
    if "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = 0.18
        bsdf.inputs["Subsurface Scale"].default_value = 0.02
    return mat


def make_bark_material(name, bark_col, bark_norm, bark_rough):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    t = mat.node_tree
    bsdf = t.nodes["Principled BSDF"]

    tex_c = t.nodes.new("ShaderNodeTexImage")
    tex_c.image = _pack_image(f"{name}_albedo", bark_col, is_color=True)
    t.links.new(tex_c.outputs["Color"], bsdf.inputs["Base Color"])

    tex_n = t.nodes.new("ShaderNodeTexImage")
    tex_n.image = _pack_image(f"{name}_normal", bark_norm, is_color=False)
    nm = t.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.9
    t.links.new(tex_n.outputs["Color"], nm.inputs["Color"])
    t.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

    tex_r = t.nodes.new("ShaderNodeTexImage")
    tex_r.image = _pack_image(f"{name}_rough", bark_rough, is_color=False)
    t.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])
    bsdf.inputs["Metallic"].default_value = 0.0
    return mat


def _build_curved_fronds(centers, dirs, sizes, tints, canopy_center, canopy_radii, seed=1, name="foliage"):
    """Create a mesh of gently arched 2x2 quad frond cards (4 tris per card) with 4x4 atlas UVs,
    per-card Tint vertex colour, and smooth canopy-blended custom normals."""
    rng = np.random.default_rng(seed + 55)
    verts, faces, uvs, vcols = [], [], [], []
    up_world = np.array([0.0, 0.0, 1.0], np.float32)

    # 3x3 curved grid -> 4 quads? Better: 3x2 curved bent frond = 4 triangles (2 quads along length, bent & cupped!)
    # Even better: 2x2 arched cross-cupped diamond-like quad (5 verts, 4 tris) -> 4 tris per frond, 3D volume from EVERY angle!
    # Local coords: center elevated by +arch so it catches light from all sides and never goes paper-flat edge-on.
    local_xy = np.array([
        (-0.5, -0.45, -0.10),  # 0: bottom-left
        (0.5, -0.45, -0.10),   # 1: bottom-right
        (0.5, 0.55, -0.12),    # 2: top-right
        (-0.5, 0.55, -0.12),   # 3: top-left
        (0.0, 0.08, 0.22),     # 4: arched center crown
    ], np.float32)
    local_uv = np.array([
        (0.03, 0.03),
        (0.97, 0.03),
        (0.97, 0.97),
        (0.03, 0.97),
        (0.50, 0.52),
    ], np.float32)
    local_tris = ((0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4))

    for i, (pos, normal, sz, tint) in enumerate(zip(centers, dirs, sizes, tints)):
        n = normal / max(float(np.linalg.norm(normal)), 1e-6)
        ref = up_world if abs(n[2]) < 0.9 else np.array([1.0, 0.0, 0.0], np.float32)
        side = np.cross(ref, n)
        side /= max(float(np.linalg.norm(side)), 1e-6)
        up = np.cross(n, side)
        # Random roll + subtle pitch tilt so cards weave naturally in 3D
        roll = rng.uniform(0.0, math.tau)
        cr, sr = math.cos(roll), math.sin(roll)
        ax_x = side * cr + up * sr
        ax_y = -side * sr + up * cr
        tilt = rng.uniform(-0.45, 0.45)
        ct, st = math.cos(tilt), math.sin(tilt)
        ax_z = n * ct + ax_y * st
        ax_y = -n * st + ax_y * ct

        tile_idx = int(rng.integers(0, 16))
        gx, gy = tile_idx % 4, tile_idx // 4
        flip_u = bool(rng.random() < 0.5)
        base_v = len(verts)
        w_sz = sz * rng.uniform(0.92, 1.12)
        h_sz = sz * rng.uniform(0.95, 1.18)
        for lx, ly, lz in local_xy:
            p = pos + ax_x * (lx * w_sz) + ax_y * (ly * h_sz) + ax_z * (lz * sz)
            verts.append(tuple(float(v) for v in p))
        for t0, t1, t2 in local_tris:
            faces.append((base_v + t0, base_v + t1, base_v + t2))
            for k in (t0, t1, t2):
                u0, v0 = local_uv[k]
                if flip_u:
                    u0 = 1.0 - u0
                uvs.append(((gx + u0) / 4.0, (gy + v0) / 4.0))
        lin_tint = tuple(float(c) for c in _srgb_to_lin(tint)) + (1.0,)
        vcols.extend([lin_tint] * 5)

    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    uv_layer = me.uv_layers.new(name="UVMap")
    uv_layer.uv.foreach_set("vector", np.asarray(uvs, np.float32).ravel())
    col_attr = me.color_attributes.new("Tint", "FLOAT_COLOR", "POINT")
    col_attr.data.foreach_set("color", np.asarray(vcols, np.float32).ravel())
    for poly in me.polygons:
        poly.use_smooth = True

    # Smooth volumetric spherical canopy normals (the key to AA foliage shading without flat card facets)
    v_arr = np.asarray(verts, np.float32)
    rel = (v_arr - canopy_center[None, :]) / np.maximum(canopy_radii[None, :], 1e-4)
    rel[:, 2] += 0.35
    vol_n = rel / np.maximum(np.linalg.norm(rel, axis=1, keepdims=True), 1e-6)
    me.update()
    raw_n = np.empty(len(v_arr) * 3, np.float32)
    me.vertices.foreach_get("normal", raw_n)
    raw_n = raw_n.reshape(-1, 3)
    # Flip raw_n to face same hemisphere as vol_n so back-sides don't cancel
    raw_n *= np.where((raw_n * vol_n).sum(1, keepdims=True) < 0, -1.0, 1.0)
    # Softly break up uniform specular patches with subtle per-card normal variation
    card_jitter = rng.normal(0.0, 0.14, (len(centers), 3)).astype(np.float32)
    vert_jitter = np.repeat(card_jitter, 5, axis=0)
    blended = 0.68 * vol_n + 0.32 * raw_n + vert_jitter
    blended /= np.maximum(np.linalg.norm(blended, axis=1, keepdims=True), 1e-6)
    me.normals_split_custom_set_from_vertices(blended.tolist())
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _voxel_blue_noise(points, cell_size, rng, max_count):
    """Evenly spaced spatial sampling via jittered voxel hashing."""
    if not len(points):
        return np.array([], np.int32)
    order = rng.permutation(len(points))
    cells = np.floor(points[order] / max(cell_size, 1e-5)).astype(np.int64)
    seen = set()
    keep = []
    for idx, c in zip(order, cells):
        key = (int(c[0]), int(c[1]), int(c[2]))
        if key not in seen:
            seen.add(key)
            keep.append(int(idx))
            if len(keep) >= max_count:
                break
    return np.asarray(keep, np.int32)


def _add_tube(bm, pts, radii, sides=7, uv_layer=None, v_scale=1.0):
    """Add a smooth tapered tubular branch/stem along polyline `pts` with cylindrical UVs."""
    rings = []
    v_acc = 0.0
    prev_side = Vector((1.0, 0.0, 0.0))
    for i, (p, r) in enumerate(zip(pts, radii)):
        pv = Vector(p)
        if i == 0:
            tang = (Vector(pts[1]) - pv).normalized()
        elif i == len(pts) - 1:
            tang = (pv - Vector(pts[i - 1])).normalized()
        else:
            tang = (Vector(pts[i + 1]) - Vector(pts[i - 1])).normalized()
        if tang.length < 1e-6:
            tang = Vector((0.0, 0.0, 1.0))
        if i > 0:
            v_acc += (pv - Vector(pts[i - 1])).length * v_scale
        side = prev_side - tang * prev_side.dot(tang)
        if side.length < 1e-4:
            alt = Vector((0.0, 1.0, 0.0)) if abs(tang.x) > 0.8 else Vector((1.0, 0.0, 0.0))
            side = alt - tang * alt.dot(tang)
        side.normalize()
        prev_side = side
        bi = tang.cross(side).normalized()
        ring = []
        for s in range(sides):
            ang = s * math.tau / sides
            v = bm.verts.new(pv + (side * math.cos(ang) + bi * math.sin(ang)) * r)
            ring.append(v)
        rings.append((ring, v_acc))
    for i in range(len(rings) - 1):
        r0, v0 = rings[i]
        r1, v1 = rings[i + 1]
        for s in range(sides):
            sn = (s + 1) % sides
            try:
                f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
                f.smooth = True
                if uv_layer is not None:
                    u0, u1 = s / sides, (s + 1) / sides
                    for loop, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                        loop[uv_layer].uv = uv
            except ValueError:
                pass
    # Close tip cap
    if len(rings) >= 2 and radii[-1] > 1e-5:
        tip = bm.verts.new(Vector(pts[-1]))
        last_ring, v_last = rings[-1]
        for s in range(sides):
            sn = (s + 1) % sides
            try:
                f = bm.faces.new((last_ring[s], last_ring[sn], tip))
                f.smooth = True
                if uv_layer is not None:
                    for loop in f.loops:
                        loop[uv_layer].uv = (0.5, v_last)
            except ValueError:
                pass


def _default_palette(traits):
    if traits["autumn"]:
        return {
            "shadow": (0.34, 0.09, 0.04),
            "mid": (0.68, 0.24, 0.06),
            "tip": (0.86, 0.56, 0.12),
            "twig": (0.24, 0.16, 0.11),
            "bark": (0.26, 0.18, 0.12),
        }
    if traits["blossom"]:
        return {
            "shadow": (0.18, 0.30, 0.14),
            "mid": (0.30, 0.48, 0.20),
            "tip": (0.45, 0.62, 0.28),
            "twig": (0.26, 0.17, 0.14),
            "bark": (0.28, 0.20, 0.17),
        }
    if traits["species"] == "conifer":
        return {
            "shadow": (0.07, 0.16, 0.10),
            "mid": (0.12, 0.28, 0.15),
            "tip": (0.22, 0.40, 0.20),
            "twig": (0.28, 0.17, 0.11),
            "bark": (0.28, 0.18, 0.12),
        }
    if traits["species"] == "shrub":
        return {
            "shadow": (0.09, 0.22, 0.07),
            "mid": (0.18, 0.39, 0.11),
            "tip": (0.34, 0.55, 0.18),
            "twig": (0.24, 0.17, 0.11),
            "bark": (0.24, 0.17, 0.11),
        }
    return {
        "shadow": (0.08, 0.19, 0.07),
        "mid": (0.16, 0.34, 0.11),
        "tip": (0.31, 0.49, 0.17),
        "twig": (0.22, 0.15, 0.10),
        "bark": (0.24, 0.17, 0.11),
    }


def _sample_local_palette(traits, leaf_cols_lin, wood_cols_lin):
    """Derive lifted, sunlit botanical leaf and bark palettes from the local model's own colours."""
    pal = _default_palette(traits)
    if len(leaf_cols_lin) >= 32:
        srgb = _lin_to_srgb(leaf_cols_lin)
        lum = srgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        order = np.argsort(lum)
        q25 = srgb[order[int(len(order) * 0.25)]]
        q60 = srgb[order[int(len(order) * 0.60)]]
        q88 = srgb[order[int(len(order) * 0.88)]]
        # Lift dark neural AO while keeping the local model's real hue
        lift = lambda c, floor: np.clip(np.maximum(c, floor) * 1.18 + 0.02, 0.04, 0.92)  # noqa: E731
        pal["shadow"] = tuple(float(x) for x in lift(q25, np.array(pal["shadow"]) * 0.75))
        pal["mid"] = tuple(float(x) for x in lift(q60, np.array(pal["mid"]) * 0.85))
        pal["tip"] = tuple(float(x) for x in lift(q88, np.array(pal["tip"]) * 0.90))
    if len(wood_cols_lin) >= 16:
        ws = _lin_to_srgb(wood_cols_lin)
        med = np.median(ws, axis=0)
        pal["bark"] = tuple(float(x) for x in np.clip(np.maximum(med * 1.55, [0.24, 0.17, 0.12]), 0.14, 0.85))
        pal["twig"] = tuple(float(x) for x in np.clip(np.array(pal["bark"]) * 0.88, 0.10, 0.75))
    return pal


def _cylinder_uv_project(me, height):
    """Apply clean cylindrical UVs to a woody trunk/branch mesh."""
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    uv = me.uv_layers.new(name="UVMap").uv
    scale = max(height, 0.5)
    for poly in me.polygons:
        for li in poly.loop_indices:
            v = me.vertices[me.loops[li].vertex_index].co
            u = (math.atan2(v.y, v.x) / math.tau) % 1.0
            uv[li].vector = (u * 2.0, v.z / (scale * 0.35))


def _normalize_and_ground(objs, target_height=None, wood_obj=None):
    """Ground objects at z=0 (anchored on wood_obj when present), prevent leaf cards from dipping
    below z=0, and uniformly scale vertex coordinates so total height matches target_height."""
    valid = [o for o in objs if o is not None and len(o.data.vertices) > 0]
    if not valid:
        return
    bpy.context.view_layer.update()
    # Bake any object matrix into mesh vertices so scaling around (0, 0, 0) is uniform & clean.
    for o in valid:
        if o.matrix_world != Matrix.Identity(4):
            o.data.transform(o.matrix_world)
            o.matrix_world = Matrix.Identity(4)
    wood_ok = wood_obj is not None and wood_obj in valid and len(wood_obj.data.vertices) > 0
    base_z = min(v.co.z for v in wood_obj.data.vertices) if wood_ok else min(min(v.co.z for v in o.data.vertices) for o in valid)
    for o in valid:
        for v in o.data.vertices:
            v.co.z -= base_z
        if o is not wood_obj:
            for v in o.data.vertices:
                if v.co.z < 0.0:
                    v.co.z = 0.0
    max_z = max(max(v.co.z for v in o.data.vertices) for o in valid)
    if target_height is not None and float(target_height) > 0.05 and max_z > 1e-4:
        s = float(target_height) / max_z
        for o in valid:
            for v in o.data.vertices:
                v.co.x *= s
                v.co.y *= s
                v.co.z *= s
    for o in valid:
        o.data.update()


def upgrade_local_vegetation(src_glb, out_glb, prompt="", seed=1, height=None):
    """Convert a solid local-generated tree or shrub GLB into a hybrid AA asset:
    clean woody trunk/branches/roots with procedural bark + layered curved alpha-tested leaf cards."""
    traits = classify_prompt(prompt)
    rng = np.random.default_rng(seed)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(src_glb))
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH" and len(o.data.polygons)]
    if not meshes:
        raise RuntimeError("No meshes found in source vegetation GLB.")
    # Join all imported meshes into one working object in world space
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    src = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Decimate ultra-dense marching-cubes scan (e.g. 9M tris) to ~120k working tris while keeping vertex colours
    tri_count = sum(len(p.vertices) - 2 for p in src.data.polygons)
    if tri_count > 140_000:
        m = src.modifiers.new("work_decimate", "DECIMATE")
        m.ratio = 120_000 / tri_count
        bpy.ops.object.modifier_apply(modifier=m.name)

    me = src.data
    n_verts = len(me.vertices)
    if n_verts == 0:
        raise RuntimeError("Source vegetation mesh has no vertices.")
    verts = np.empty(n_verts * 3, np.float32)
    me.vertices.foreach_get("co", verts)
    verts = verts.reshape(-1, 3)
    norms = np.empty(n_verts * 3, np.float32)
    me.vertices.foreach_get("normal", norms)
    norms = norms.reshape(-1, 3)

    # Read linear per-vertex colours (either from colour attribute or fallback green/brown by height)
    lo, hi = verts.min(0), verts.max(0)
    span = np.maximum(hi - lo, 1e-4)
    z_norm = (verts[:, 2] - lo[2]) / span[2]
    if me.color_attributes:
        attr = me.color_attributes[0]
        if attr.domain == "POINT":
            raw_c = np.empty(n_verts * 4, np.float32)
            attr.data.foreach_get("color", raw_c)
            vcols = raw_c.reshape(-1, 4)[:, :3]
        else:
            raw_c = np.empty(len(me.loops) * 4, np.float32)
            attr.data.foreach_get("color", raw_c)
            loop_c = raw_c.reshape(-1, 4)[:, :3]
            loop_v = np.empty(len(me.loops), np.int32)
            me.loops.foreach_get("vertex_index", loop_v)
            vcols = np.zeros((n_verts, 3), np.float32)
            cnt = np.zeros(n_verts, np.float32)
            np.add.at(vcols, loop_v, loop_c)
            np.add.at(cnt, loop_v, 1.0)
            vcols /= np.maximum(cnt[:, None], 1.0)
    else:
        vcols = np.where((z_norm > (0.12 if traits["shrub"] else 0.35))[:, None], [0.06, 0.14, 0.04], [0.08, 0.05, 0.03]).astype(np.float32)

    # Segment foliage vs wood using colour + height
    r, g, b = vcols[:, 0], vcols[:, 1], vcols[:, 2]
    green_excess = g - 0.5 * (r + b)
    is_leaf = (green_excess > 0.004) & (g > r * 1.02) & (g > b * 1.04)
    if traits["autumn"] or traits["blossom"] or is_leaf.mean() < 0.12:
        # Fallback colour-distance from lower-trunk bark median
        low_mask = z_norm < 0.18
        bark_med = np.median(vcols[low_mask], axis=0) if low_mask.any() else np.array([0.07, 0.04, 0.02], np.float32)
        dist = np.linalg.norm(_lin_to_srgb(vcols) - _lin_to_srgb(bark_med)[None, :], axis=1)
        is_leaf = is_leaf | ((z_norm > (0.15 if traits["shrub"] else 0.32)) & (dist > 0.12))

    # Protect trunk base & roots on trees; allow shrubs to have low foliage
    if not traits["shrub"]:
        is_leaf &= z_norm > 0.18

    # Smooth segmentation across mesh edges (3 iterations) to remove isolated specks
    edges = np.empty(len(me.edges) * 2, np.int32)
    me.edges.foreach_get("vertices", edges)
    edges = edges.reshape(-1, 2)
    if len(edges):
        mask_f = is_leaf.astype(np.float32)
        deg = np.bincount(edges.ravel(), minlength=n_verts).astype(np.float32)
        for _ in range(3):
            acc = np.zeros(n_verts, np.float32)
            np.add.at(acc, edges[:, 0], mask_f[edges[:, 1]])
            np.add.at(acc, edges[:, 1], mask_f[edges[:, 0]])
            mask_f = (acc + mask_f) / np.maximum(deg + 1.0, 1.0)
            mask_f = (mask_f >= 0.5).astype(np.float32)
        is_leaf = mask_f > 0.5
        if not traits["shrub"]:
            is_leaf &= z_norm > 0.16

    if is_leaf.mean() < 0.05:
        is_leaf = z_norm > (0.12 if traits["shrub"] else 0.35)
    if not is_leaf.any():
        # Degenerate flat/near-flat source where height fallback leaves zero canopy vertices:
        # treat the full footprint as canopy and let the woody base synthesizer build stems.
        is_leaf = np.ones(n_verts, dtype=bool)

    leaf_verts = verts[is_leaf]
    leaf_norms = norms[is_leaf]
    leaf_cols = vcols[is_leaf]
    wood_verts = verts[~is_leaf]
    wood_cols = vcols[~is_leaf]

    pal = _sample_local_palette(traits, leaf_cols, wood_cols)
    atlas_rgba, atlas_norm, atlas_rough = make_leaf_atlas(traits, pal, size=1024, seed=seed)
    bark_col, bark_norm, bark_rough = make_bark_textures(traits, pal["bark"], size=512, seed=seed)
    foliage_mat = make_foliage_material("foliage_cards", atlas_rgba, atlas_norm, atlas_rough, use_vcol=True)
    bark_mat = make_bark_material("bark_wood", bark_col, bark_norm, bark_rough)

    # --- 1. Build clean woody trunk/branches (extract wood faces + grow inner supporting twigs) ---
    wood_obj = None
    has_wood = (~is_leaf).mean() > 0.04 and not traits["shrub"]
    if has_wood:
        wood_obj = src.copy()
        wood_obj.data = me.copy()
        wood_obj.name = "trunk"
        bpy.context.scene.collection.objects.link(wood_obj)
        bm = bmesh.new()
        bm.from_mesh(wood_obj.data)
        bm.verts.ensure_lookup_table()
        # Keep faces where majority of vertices are wood
        drop_faces = [f for f in bm.faces if sum(1 for v in f.verts if is_leaf[v.index]) >= 2]
        bmesh.ops.delete(bm, geom=drop_faces, context="FACES")
        # Remove loose floating wood scraps not connected to the lower trunk
        bm.faces.ensure_lookup_table()
        visited = set()
        comps = []
        for f in bm.faces:
            if f in visited:
                continue
            stack, comp = [f], []
            visited.add(f)
            while stack:
                cur = stack.pop()
                comp.append(cur)
                for e in cur.edges:
                    for nf in e.link_faces:
                        if nf not in visited:
                            visited.add(nf)
                            stack.append(nf)
            comps.append(comp)
        if comps:
            # Keep the main trunk component (largest component touching lower 25% of height)
            comps.sort(key=lambda c: len(c), reverse=True)
            keep_comp = comps[0]
            dead = [f for c in comps[1:] for f in c if len(c) < 0.04 * len(keep_comp)]
            if dead:
                bmesh.ops.delete(bm, geom=dead, context="FACES")
        # Drop any isolated vertices left after face deletion
        loose_verts = [v for v in bm.verts if not v.link_faces]
        if loose_verts:
            bmesh.ops.delete(bm, geom=loose_verts, context="VERTS")
        if not len(bm.faces) or not len(bm.verts):
            bm.free()
            bpy.data.objects.remove(wood_obj, do_unlink=True)
            wood_obj = None
        else:
            # Gentle smoothing on cut branch tips
            open_verts = [v for v in bm.verts if v.is_boundary]
            if open_verts:
                bmesh.ops.smooth_vert(bm, verts=open_verts, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
            bm.to_mesh(wood_obj.data)
            bm.free()
            # Decimate trunk cleanly (~2100 tris) so foliage keeps the majority of the LOD0 budget
            w_tris = sum(len(p.vertices) - 2 for p in wood_obj.data.polygons)
            if w_tris > 2400:
                bpy.ops.object.select_all(action="DESELECT")
                wood_obj.select_set(True)
                bpy.context.view_layer.objects.active = wood_obj
                dm = wood_obj.modifiers.new("trunk_dec", "DECIMATE")
                dm.ratio = 2100 / w_tris
                bpy.ops.object.modifier_apply(modifier=dm.name)
            if not len(wood_obj.data.polygons) or not len(wood_obj.data.vertices):
                bpy.data.objects.remove(wood_obj, do_unlink=True)
                wood_obj = None
            else:
                for p in wood_obj.data.polygons:
                    p.use_smooth = True
                _cylinder_uv_project(wood_obj.data, float(span[2]))
                wood_obj.data.materials.clear()
                wood_obj.data.materials.append(bark_mat)

    # Add inner woody stems (for shrubs) or supporting canopy sub-twigs (for trees) so foliage is anchored to wood
    stem_bm = bmesh.new()
    stem_uv = stem_bm.loops.layers.uv.new("UVMap")
    canopy_lo, canopy_hi = leaf_verts.min(0), leaf_verts.max(0)
    canopy_center = (canopy_lo + canopy_hi) * 0.5
    canopy_radii = np.maximum((canopy_hi - canopy_lo) * 0.5, 0.05)

    if wood_obj is None:
        # Shrub or fallback multi-stem woody root/branch skeleton spread naturally across the base (never pinched to a single stalk)
        n_stems = 12
        base_span = max(float(span.max()), 0.25)
        targets_idx = _voxel_blue_noise(leaf_verts, base_span * 0.22, rng, n_stems)
        min_stem_z = lo[2] + max(float(span[2]) * 0.35, min(base_span * 0.12, 0.25))
        for s_idx, ti in enumerate(targets_idx):
            dst = leaf_verts[ti] * 0.58 + canopy_center * 0.42
            dst[2] = max(dst[2], min_stem_z)
            az = s_idx * (math.tau / max(len(targets_idx), 1)) + rng.uniform(-0.3, 0.3)
            foot_r = max(float(min(span[0], span[1])), 0.08) * rng.uniform(0.08, 0.19)
            foot = np.array([canopy_center[0] + math.cos(az) * foot_r, canopy_center[1] + math.sin(az) * foot_r, lo[2] + float(span[2]) * 0.01], np.float32)
            mid = foot * 0.45 + dst * 0.55 + np.array([rng.uniform(-0.04, 0.04) * float(span[0]), rng.uniform(-0.04, 0.04) * float(span[1]), max(float(span[2]) * 0.06, 0.02)], np.float32)
            r0 = base_span * rng.uniform(0.012, 0.019)
            _add_tube(stem_bm, [foot, mid, dst], [r0, r0 * 0.65, r0 * 0.25], sides=6, uv_layer=stem_uv, v_scale=2.0 / max(float(span[2]), 0.3))
        if len(stem_bm.faces):
            stems_me = bpy.data.meshes.new("stems")
            stem_bm.to_mesh(stems_me)
            stem_bm.free()
            stems_me.materials.append(bark_mat)
            wood_obj = bpy.data.objects.new("stems", stems_me)
            bpy.context.scene.collection.objects.link(wood_obj)
        else:
            stem_bm.free()
    else:
        # Connect outer foliage sub-clusters back to nearest upper wood vertices with tapered twigs
        w_pts = np.empty(len(wood_obj.data.vertices) * 3, np.float32)
        wood_obj.data.vertices.foreach_get("co", w_pts)
        w_pts = w_pts.reshape(-1, 3)
        upper_w = w_pts[w_pts[:, 2] > lo[2] + span[2] * 0.35]
        if len(upper_w) >= 8:
            kd = KDTree(len(upper_w))
            for idx, p in enumerate(upper_w):
                kd.insert(Vector(p), idx)
            kd.balance()
            twig_idx = _voxel_blue_noise(leaf_verts, float(span.max()) * 0.14, rng, 36)
            for ti in twig_idx:
                dst = leaf_verts[ti] * 0.85 + canopy_center * 0.15
                near_p, _, dist = kd.find(Vector(dst))
                if dist < float(span.max()) * 0.04 or dist > float(span.max()) * 0.42:
                    continue
                src_p = np.array(near_p, np.float32)
                mid = src_p * 0.5 + dst * 0.5 + np.array([0, 0, dist * 0.08], np.float32)
                r0 = min(float(span.max()) * 0.011, dist * 0.06)
                _add_tube(stem_bm, [src_p, mid, dst], [r0, r0 * 0.55, r0 * 0.18], sides=5, uv_layer=stem_uv, v_scale=1.5 / max(float(span[2]), 0.5))
            if len(stem_bm.faces):
                twigs_me = bpy.data.meshes.new("twigs")
                stem_bm.to_mesh(twigs_me)
                twigs_me.materials.append(bark_mat)
                twigs_obj = bpy.data.objects.new("twigs", twigs_me)
                bpy.context.scene.collection.objects.link(twigs_obj)
                bpy.ops.object.select_all(action="DESELECT")
                twigs_obj.select_set(True)
                wood_obj.select_set(True)
                bpy.context.view_layer.objects.active = wood_obj
                bpy.ops.object.join()
        stem_bm.free()

    # --- 2. Build 3-tier layered curved leaf-card canopy following the local foliage volume ---
    canopy_extent = max(float(np.linalg.norm(canopy_hi - canopy_lo)), 0.25)
    # Target ~1150 cards for a tree (~4600 tris), ~860 cards for a shrub (~3440 tris)
    total_cards = 860 if traits["shrub"] else 1150
    base_card = canopy_extent * (0.135 if traits["shrub"] else 0.105)

    # Sample evenly across the local foliage surface
    shell_idx = _voxel_blue_noise(leaf_verts, canopy_extent / 30.0, rng, int(total_cards * 0.52))
    inner_idx = _voxel_blue_noise(leaf_verts, canopy_extent / 20.0, rng, int(total_cards * 0.24))
    outer_idx = _voxel_blue_noise(leaf_verts, canopy_extent / 24.0, rng, int(total_cards * 0.24))

    centers, dirs, sizes, tints = [], [], [], []
    mid_srgb = np.array(pal["mid"], np.float32)
    min_leaf_z = lo[2] + span[2] * 0.12 if traits["shrub"] else canopy_lo[2] + span[2] * 0.02

    def _tint_at(c_lin, brightness):
        # Softly modulate the atlas with local colour variation without muddying the crisp leaf painting
        s = _lin_to_srgb(c_lin)
        ratio = np.clip((s + 0.18) / np.maximum(mid_srgb + 0.18, 0.1), 0.74, 1.30)
        return np.clip(ratio * brightness, 0.48, 1.15)

    # Tier 1: Inner shadow-core cards (larger, deeper shade, recessed slightly inward for lush depth)
    for idx in inner_idx:
        p = leaf_verts[idx]
        out_dir = (p - canopy_center) / np.maximum(canopy_radii, 1e-4)
        out_dir /= max(float(np.linalg.norm(out_dir)), 1e-6)
        pos = p - out_dir * (base_card * 0.38) + rng.uniform(-0.15, 0.15, 3).astype(np.float32) * base_card
        pos[2] = max(pos[2], min_leaf_z)
        centers.append(pos)
        dirs.append(out_dir + rng.uniform(-0.35, 0.35, 3).astype(np.float32))
        sizes.append(base_card * rng.uniform(1.12, 1.38))
        tints.append(_tint_at(leaf_cols[idx], rng.uniform(0.64, 0.80)))

    # Tier 2: Main foliage shell cards following the exact local canopy silhouette
    for idx in shell_idx:
        p = leaf_verts[idx]
        n = leaf_norms[idx]
        out_dir = (p - canopy_center) / np.maximum(canopy_radii, 1e-4)
        out_dir /= max(float(np.linalg.norm(out_dir)), 1e-6)
        d = 0.55 * n + 0.45 * out_dir + np.array([0.0, 0.0, 0.25], np.float32)
        pos = p + rng.uniform(-0.10, 0.10, 3).astype(np.float32) * base_card
        pos[2] = max(pos[2], min_leaf_z)
        sun_bias = 0.86 + 0.20 * float(np.clip((p[2] - canopy_lo[2]) / max(canopy_hi[2] - canopy_lo[2], 1e-4), 0.0, 1.0))
        centers.append(pos)
        dirs.append(d)
        sizes.append(base_card * rng.uniform(0.90, 1.18))
        tints.append(_tint_at(leaf_cols[idx], sun_bias * rng.uniform(0.90, 1.08)))

    # Tier 3: Outer lacy silhouette sprigs extending gently past the crown rim
    for idx in outer_idx:
        p = leaf_verts[idx]
        out_dir = (p - canopy_center) / np.maximum(canopy_radii, 1e-4)
        out_dir /= max(float(np.linalg.norm(out_dir)), 1e-6)
        pos = p + out_dir * (base_card * 0.16) + rng.uniform(-0.08, 0.08, 3).astype(np.float32) * base_card
        pos[2] = max(pos[2], min_leaf_z)
        sun_bias = 0.94 + 0.18 * float(np.clip((p[2] - canopy_lo[2]) / max(canopy_hi[2] - canopy_lo[2], 1e-4), 0.0, 1.0))
        centers.append(pos)
        dirs.append(out_dir + np.array([0.0, 0.0, 0.28], np.float32) + rng.uniform(-0.25, 0.25, 3).astype(np.float32))
        sizes.append(base_card * rng.uniform(0.72, 0.96))
        tints.append(_tint_at(leaf_cols[idx], sun_bias * rng.uniform(0.96, 1.12)))

    # For bushy shrubs, fill the upper center dome (eliminates any hollow top pit) and low ground skirt
    if traits["shrub"]:
        med_leaf = np.median(leaf_cols, axis=0)
        for k in range(130):
            r = math.sqrt(rng.random()) * 0.58
            az = rng.uniform(0.0, math.tau)
            dome_z = 0.22 + 0.68 * (1.0 - r * r * 0.7) + rng.uniform(-0.14, 0.10)
            pos = np.array([
                canopy_center[0] + math.cos(az) * r * canopy_radii[0],
                canopy_center[1] + math.sin(az) * r * canopy_radii[1],
                canopy_lo[2] + np.clip(dome_z, 0.18, 0.96) * (canopy_hi[2] - canopy_lo[2]),
            ], np.float32)
            out_dir = (pos - canopy_center) / np.maximum(canopy_radii, 1e-4) + np.array([0.0, 0.0, 0.65], np.float32)
            centers.append(pos)
            dirs.append(out_dir)
            sizes.append(base_card * rng.uniform(0.95, 1.32))
            tints.append(_tint_at(med_leaf, rng.uniform(0.76, 1.06)))
        for k in range(70):
            az = rng.uniform(0.0, math.tau)
            r = rng.uniform(0.42, 0.88)
            pos = np.array([
                canopy_center[0] + math.cos(az) * r * canopy_radii[0],
                canopy_center[1] + math.sin(az) * r * canopy_radii[1],
                lo[2] + span[2] * rng.uniform(0.10, 0.26),
            ], np.float32)
            out_dir = np.array([math.cos(az), math.sin(az), 0.18], np.float32)
            centers.append(pos)
            dirs.append(out_dir)
            sizes.append(base_card * rng.uniform(0.88, 1.18))
            tints.append(_tint_at(med_leaf, rng.uniform(0.68, 0.88)))

    if not centers:
        # Ensure degenerate inputs always produce a non-empty canopy envelope
        for k in range(12):
            az = k * (math.tau / 12.0)
            d = np.array([math.cos(az), math.sin(az), 0.35], np.float32)
            centers.append(canopy_center + d * (base_card * 0.4))
            dirs.append(d)
            sizes.append(base_card)
            tints.append(np.array([1.0, 1.0, 1.0], np.float32))

    foliage_obj = _build_curved_fronds(centers, dirs, sizes, tints, canopy_center, canopy_radii, seed=seed, name="foliage")
    foliage_obj.data.materials.append(foliage_mat)

    # Remove the original solid blob mesh
    bpy.data.objects.remove(src, do_unlink=True)

    # Ensure ground contact (z_min == 0) and normalize final height after adding leaf cards
    final_obs = [o for o in (wood_obj, foliage_obj) if o is not None and len(o.data.vertices) > 0 and len(o.data.polygons) > 0]
    if not final_obs:
        raise RuntimeError("Degenerate vegetation source produced no output geometry.")
    target_h = float(height) if height else (float(span[2]) if float(span[2]) > 0.05 else None)
    _normalize_and_ground(final_obs, target_h, wood_obj=wood_obj)

    bpy.ops.object.select_all(action="DESELECT")
    for o in final_obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = final_obs[0]
    bpy.ops.export_scene.gltf(
        filepath=str(out_glb),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_extras=True,
        export_image_format="AUTO",
    )
    return {
        "species": traits["species"],
        "shrub": traits["shrub"],
        "leafCards": len(centers),
        "woodTriangles": sum(len(p.vertices) - 2 for p in wood_obj.data.polygons) if wood_obj else 0,
        "foliageTriangles": sum(len(p.vertices) - 2 for p in foliage_obj.data.polygons),
    }


def build_procedural_vegetation(out_glb, prompt="", seed=1, height=None):
    """Build a complete procedural tree or bushy shrub (Method: Code) with gnarled branching wood,
    root flare, bark PBR maps, and layered curved alpha-tested leaf cards."""
    traits = classify_prompt(prompt)
    rng = np.random.default_rng(seed)
    h = max(0.2, float(height or (1.3 if traits["shrub"] else 5.8)))

    bpy.ops.wm.read_factory_settings(use_empty=True)
    pal = _default_palette(traits)
    atlas_rgba, atlas_norm, atlas_rough = make_leaf_atlas(traits, pal, size=1024, seed=seed)
    bark_col, bark_norm, bark_rough = make_bark_textures(traits, pal["bark"], size=512, seed=seed)
    foliage_mat = make_foliage_material("foliage_cards", atlas_rgba, atlas_norm, atlas_rough, use_vcol=True)
    bark_mat = make_bark_material("bark_wood", bark_col, bark_norm, bark_rough)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    tip_nodes = []  # (position, outward_dir, cluster_radius)

    def grow_branch(origin, direction, length, radius, depth, max_depth, sides=8):
        steps = 10 if depth == 0 else (6 if depth == 1 else 4)
        base_rad = radius * (1.0 + 1.65 * 0.38) if depth == 0 else radius
        pts, rads = [origin.copy()], [base_rad]
        cur = origin.copy()
        d = direction / max(float(np.linalg.norm(direction)), 1e-6)
        step_len = length / steps
        # Organic S-curve bend for gnarled deciduous trunks/boughs
        bend_az = rng.uniform(0.0, math.tau)
        bend_axis = np.array([math.cos(bend_az), math.sin(bend_az), 0.0], np.float32)
        for s in range(1, steps + 1):
            t = s / steps
            wobble = rng.uniform(-0.22, 0.22, 3).astype(np.float32) * (0.65 if depth == 0 else 1.05)
            gnarl = bend_axis * (math.sin(t * math.tau) * (0.16 if depth == 0 else 0.12)) if (not traits["shrub"] and traits["species"] != "conifer") else 0.0
            up_pull = -0.18 if traits["species"] == "willow" and depth >= 2 else 0.14
            d = d + wobble + gnarl + np.array([0.0, 0.0, up_pull * 0.25], np.float32)
            d /= max(float(np.linalg.norm(d)), 1e-6)
            cur = cur + d * step_len
            pts.append(cur.copy())
            # Flared base + subtle knot swelling on main trunk
            flare = 1.65 * ((1.0 - t * 3.0) ** 2) if (depth == 0 and t < 0.33) else 0.0
            knot = 0.08 * math.sin(t * math.tau * 2.5) if depth == 0 else 0.0
            rads.append(max(radius * 0.18, radius * ((1.0 - 0.52 * t) + flare * 0.38 + knot)))
        _add_tube(bm, pts, rads, sides=sides, uv_layer=uv_layer, v_scale=2.0 / max(h, 0.5))

        if depth >= max_depth:
            tip_nodes.append((cur.copy(), d.copy(), max(length * 0.85, h * 0.14)))
            return

        n_children = 4 if depth == 0 else (3 if depth == 1 else 2)
        base_az = rng.uniform(0.0, math.tau)
        for c in range(n_children):
            frac = rng.uniform(0.52, 0.98) if depth == 0 else rng.uniform(0.45, 0.98)
            idx = min(len(pts) - 1, max(1, int(round(frac * (len(pts) - 1)))))
            p_start = pts[idx]
            az = base_az + c * (math.tau / n_children) + rng.uniform(-0.35, 0.35)
            spread = rng.uniform(0.45, 0.95) if traits["species"] != "conifer" else rng.uniform(0.85, 1.25)
            child_dir = np.array([math.cos(az) * math.sin(spread), math.sin(az) * math.sin(spread), math.cos(spread)], np.float32)
            child_dir = child_dir * 0.72 + d * 0.28
            child_dir /= max(float(np.linalg.norm(child_dir)), 1e-6)
            grow_branch(p_start, child_dir, length * rng.uniform(0.62, 0.78), rads[idx] * 0.68, depth + 1, max_depth, sides=max(5, sides - 2))
        if depth >= 1:
            tip_nodes.append((cur.copy(), d.copy(), max(length * 0.75, h * 0.12)))

    if traits["shrub"]:
        # Connected woody root collar at z=0 so stems survive aggressive LOD2 cleanup
        _add_tube(
            bm,
            [np.array([0.0, 0.0, 0.0], np.float32), np.array([0.0, 0.0, h * 0.06], np.float32)],
            [h * 0.085, h * 0.06],
            sides=8,
            uv_layer=uv_layer,
            v_scale=2.0 / max(h, 0.5),
        )
        # Asymmetric sub-mounds: low sprawling outer canes, medium arching canes, and 1-2 taller off-center shoots
        base_lobe = rng.uniform(0.0, math.tau)
        lobe_az = [base_lobe + k * (math.tau / 3.0) + rng.uniform(-0.35, 0.35) for k in range(3)]
        n_stems = 9
        for i in range(n_stems):
            base_az = lobe_az[i % 3] + rng.uniform(-0.55, 0.55)
            if i < 2:
                tilt, stem_len = rng.uniform(0.22, 0.45), h * rng.uniform(0.55, 0.72)
            elif i < 5:
                tilt, stem_len = rng.uniform(0.50, 0.85), h * rng.uniform(0.40, 0.56)
            else:
                tilt, stem_len = rng.uniform(0.82, 1.18), h * rng.uniform(0.34, 0.48)
            d = np.array([math.cos(base_az) * math.sin(tilt), math.sin(base_az) * math.sin(tilt), math.cos(tilt)], np.float32)
            origin = np.array([math.cos(base_az) * h * 0.04, math.sin(base_az) * h * 0.04, h * 0.02], np.float32)
            grow_branch(origin, d, stem_len, h * 0.024, 0, 2, sides=6)
    elif traits["species"] == "conifer":
        # Central straight trunk + tiered whorls
        grow_branch(np.array([0.0, 0.0, 0.0], np.float32), np.array([0.0, 0.0, 1.0], np.float32), h * 0.92, h * 0.045, 0, 0, sides=10)
        for tier in range(7):
            tz = 0.22 + (tier / 6.0) * 0.72
            n_b = max(4, 7 - tier // 2)
            b_len = h * (0.36 * (1.0 - 0.78 * (tier / 6.0)))
            for b in range(n_b):
                az = tier * 0.9 + b * (math.tau / n_b) + rng.uniform(-0.2, 0.2)
                d = np.array([math.cos(az) * 0.92, math.sin(az) * 0.92, -0.18 + 0.35 * (tier / 6.0)], np.float32)
                grow_branch(np.array([0.0, 0.0, tz * h], np.float32), d, b_len, h * 0.016 * (1.1 - 0.5 * tz), 1, 2, sides=5)
        tip_nodes.append((np.array([0.0, 0.0, h * 0.95], np.float32), np.array([0.0, 0.0, 1.0], np.float32), h * 0.14))
    else:
        # Deciduous hardwood tree with snaking, organic buttress roots + secondary root spurs
        n_roots = 6
        for r_idx in range(n_roots):
            az = r_idx * (math.tau / n_roots) + rng.uniform(-0.32, 0.32)
            reach = h * rng.uniform(0.17, 0.28)
            start_z = h * rng.uniform(0.11, 0.19)
            curve = rng.uniform(-0.32, 0.32)
            r_pts = []
            for k, frac in enumerate((0.0, 0.25, 0.55, 0.82, 1.0)):
                a = az + curve * math.sin(frac * math.pi)
                rr = h * 0.03 + frac * reach
                rz = max(0.0, start_z * ((1.0 - frac) ** 1.65) + (0.015 * h * math.sin(frac * math.pi) if k == 2 else 0.0))
                r_pts.append(np.array([math.cos(a) * rr, math.sin(a) * rr, rz], np.float32))
            _add_tube(bm, r_pts, [h * 0.044, h * 0.034, h * 0.024, h * 0.014, h * 0.007], sides=6, uv_layer=uv_layer, v_scale=2.0 / max(h, 0.5))
            if r_idx % 2 == 0:
                spur_az = az + rng.choice([-1.0, 1.0]) * rng.uniform(0.35, 0.65)
                spur_pts = [
                    r_pts[2].copy(),
                    r_pts[2] + np.array([math.cos(spur_az) * h * 0.06, math.sin(spur_az) * h * 0.06, -r_pts[2][2] * 0.6], np.float32),
                    np.array([r_pts[2][0] + math.cos(spur_az) * h * 0.12, r_pts[2][1] + math.sin(spur_az) * h * 0.12, 0.0], np.float32),
                ]
                _add_tube(bm, spur_pts, [h * 0.018, h * 0.012, h * 0.005], sides=5, uv_layer=uv_layer, v_scale=2.0 / max(h, 0.5))
        grow_branch(np.array([0.0, 0.0, 0.0], np.float32), np.array([0.0, 0.0, 1.0], np.float32), h * 0.44, h * 0.068, 0, 3, sides=10)

    trunk_me = bpy.data.meshes.new("trunk")
    bm.to_mesh(trunk_me)
    bm.free()
    trunk_me.materials.append(bark_mat)
    trunk_obj = bpy.data.objects.new("trunk", trunk_me)
    bpy.context.scene.collection.objects.link(trunk_obj)

    # Populate dense layered curved foliage fronds around every branch tip cluster
    all_tips = np.array([p for p, _, _ in tip_nodes], np.float32)
    canopy_lo, canopy_hi = all_tips.min(0) - h * 0.12, all_tips.max(0) + h * 0.12
    canopy_center = (canopy_lo + canopy_hi) * 0.5
    canopy_radii = np.maximum((canopy_hi - canopy_lo) * 0.5, 0.1)

    centers, dirs, sizes, tints = [], [], [], []
    per_tip = max(12, int((620 if traits["shrub"] else 920) / max(len(tip_nodes), 1)))
    base_sz = h * (0.24 if traits["shrub"] else 0.145)
    for tip_p, tip_d, rad in tip_nodes:
        for k in range(per_tip):
            v = rng.normal(size=3).astype(np.float32)
            v /= max(float(np.linalg.norm(v)), 1e-6)
            dist = rad * (rng.random() ** 0.55)
            pos = tip_p + v * dist
            pos[2] = max(pos[2], h * (0.08 if traits["shrub"] else 0.28))
            out_dir = (pos - canopy_center) / canopy_radii
            out_dir /= max(float(np.linalg.norm(out_dir)), 1e-6)
            sun = 0.72 + 0.36 * float(np.clip((pos[2] - canopy_lo[2]) / max(canopy_hi[2] - canopy_lo[2], 1e-4), 0.0, 1.0))
            centers.append(pos)
            dirs.append(0.65 * out_dir + 0.35 * v + np.array([0.0, 0.0, 0.22], np.float32))
            sizes.append(base_sz * rng.uniform(0.75, 1.28))
            tints.append(np.clip(np.array([sun, sun, sun], np.float32) * rng.uniform(0.88, 1.12, 3), 0.55, 1.15))

    foliage_obj = _build_curved_fronds(centers, dirs, sizes, tints, canopy_center, canopy_radii, seed=seed, name="foliage")
    foliage_obj.data.materials.append(foliage_mat)

    # Normalize final height to requested `h` and ensure wood + foliage are grounded at z = 0
    _normalize_and_ground([trunk_obj, foliage_obj], h, wood_obj=trunk_obj)

    bpy.ops.object.select_all(action="DESELECT")
    trunk_obj.select_set(True)
    foliage_obj.select_set(True)
    bpy.context.view_layer.objects.active = trunk_obj
    bpy.ops.export_scene.gltf(
        filepath=str(out_glb),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_extras=True,
        export_image_format="AUTO",
    )
    return {
        "species": traits["species"],
        "shrub": traits["shrub"],
        "leafCards": len(centers),
        "woodTriangles": sum(len(p.vertices) - 2 for p in trunk_obj.data.polygons),
        "foliageTriangles": sum(len(p.vertices) - 2 for p in foliage_obj.data.polygons),
    }
