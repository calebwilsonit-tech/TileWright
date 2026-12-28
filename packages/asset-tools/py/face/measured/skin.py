# SPDX-License-Identifier: GPL-3.0-or-later
"""The pictures: skin, eyes and mouth, all painted by rule. Skin detail is worked out in 3D, from where each texel sits on the face, so it
fits any face the recipe makes and has no seams or stretching."""

import math
import os
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from .lips import MOUTH
from ..maths import bell, cells, curve, fbm, noise, smoothstep, to_polyline
from .parts import GUM_BOX, IRIS_SHARE, TONGUE_BOX

def rgb(hex_):
    h = hex_.lstrip("#")
    c = np.array([int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)])
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def encode(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def rasterise(tex, values, faces, size):
    """Corner values drawn into texture space. `values`: (verts, k). Returns (size, size, k) and the mask; row 0 is v = 0."""
    out = np.zeros((size, size, values.shape[1]), np.float32)
    mask = np.zeros((size, size), bool)
    for f, uv in zip(faces, tex):
        for i in range(1, len(f) - 1):
            ids = (f[0], f[i], f[i + 1])
            (x0, y0), (x1, y1), (x2, y2) = (uv[c] * size - 0.5 for c in (0, i, i + 1))
            det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
            if abs(det) < 1e-9:
                continue
            xa, xb = max(int(min(x0, x1, x2)), 0), min(int(max(x0, x1, x2)) + 1, size - 1)
            ya, yb = max(int(min(y0, y1, y2)), 0), min(int(max(y0, y1, y2)) + 1, size - 1)
            if xb < xa or yb < ya:
                continue
            xs, ys = np.arange(xa, xb + 1)[None, :], np.arange(ya, yb + 1)[:, None]
            a = ((y1 - y2) * (xs - x2) + (x2 - x1) * (ys - y2)) / det
            b = ((y2 - y0) * (xs - x2) + (x0 - x2) * (ys - y2)) / det
            c = 1 - a - b
            m = (a >= -0.03) & (b >= -0.03) & (c >= -0.03)
            yi, xi = np.nonzero(m)
            if not len(yi):
                continue
            v = a[m][:, None] * values[ids[0]] + b[m][:, None] * values[ids[1]] + c[m][:, None] * values[ids[2]]
            out[ya + yi, xa + xi] = v
            mask[ya + yi, xa + xi] = True
    return out, mask


def grow(image, mask, steps=10):
    """Carry the edges of texture islands outwards, so filtering never picks up the background."""
    image, mask = image.copy(), mask.copy()
    for _ in range(steps):
        total, count = np.zeros_like(image), np.zeros(mask.shape, np.float32)
        for shift in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            m = np.roll(mask, shift, (0, 1))
            total += np.roll(image, shift, (0, 1)) * m[..., None]
            count += m
        new = ~mask & (count > 0)
        image[new] = total[new] / count[new][:, None]
        mask |= new
    return image


def bumps(height, position, mask, strength=1.0):
    """A tangent-space normal map (+Y up) from a height in the model's units, using the real size of each texel in each direction."""
    def slope(axis):
        a, b = np.roll(height, -1, axis), np.roll(height, 1, axis)
        pa, pb = np.roll(position, -1, axis), np.roll(position, 1, axis)
        ok = mask & np.roll(mask, 1, axis) & np.roll(mask, -1, axis)
        length = np.linalg.norm(pa - pb, axis=2)
        ok &= (length > 1e-6) & (length < 3.0)
        return np.where(ok, (a - b) / np.maximum(length, 0.02), 0)

    nx, ny = -slope(1) * strength, -slope(0) * strength
    n = np.stack([nx, ny, np.ones_like(nx)], axis=2)
    return (n / np.linalg.norm(n, axis=2, keepdims=True) * 0.5 + 0.5).astype(np.float32)


HAIRLINE = [(0, 62), (14, 63), (26, 60), (36, 50), (46, 36), (56, 24), (64, 8), (70, -8), (74, -16), (80, -8), (88, 16), (100, 24), (112, 8), (126, -28), (148, -58), (180, -66)]


def hair_cover(p, soft=5.0):
    """0..1: where the hair of the head grows, by angle round the head and height."""
    q = p - (0, 0, -78)
    turn = np.degrees(np.abs(np.arctan2(q[:, 0], q[:, 2])))
    line = np.interp(turn, [a for a, _ in HAIRLINE], [h for _, h in HAIRLINE])
    line = line + 2.5 * noise(p / 7.0, 71) + 1.6 * noise(p / 2.2, 72)
    return smoothstep(line - soft, line + soft * 1.6, p[:, 1])


def beard_cover(p, clay):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    turn = np.degrees(np.arctan2(x, z + 78))
    # the upper edge runs from the wing of the nose past the corner of the mouth, along the cheek to the sideburn
    top = np.interp(turn, [0, 12, 17, 22, 30, 42, 56, 66, 72, 80], [-52, -51, -55, -64, -70, -62, -44, -20, -8, -20])
    low = np.interp(turn, [0, 30, 60, 90], [-140, -138, -118, -84])
    cover = smoothstep(top + 5, top - 7, y) * smoothstep(low - 12, low + 8, y) * smoothstep(84, 70, turn)
    cover *= 1 - 0.75 * np.exp(-(((x - 19) / 5.5) ** 2) - ((y + 86) / 5) ** 2)  # thin beside the lower lip
    cover *= 1 - 0.5 * np.exp(-((x / 3.0) ** 2) - ((y + 55) / 7) ** 2)
    cover *= np.where(x < 24, smoothstep(-48.5, -53, y), 1)  # none on the nose
    return cover * (0.75 + 0.25 * noise(p / 9.0, 73))


BROW = [(10.5, 17.4), (15, 18.8), (22, 20.6), (30, 22.0), (38, 22.6), (45, 20.8), (52, 16.4)]


BROW_HALF = ((0, 0.12, 0.35, 0.65, 1), (3.7, 4.7, 4.7, 3.7, 1.3))  # half its height along it


def brow_line(f, eye, count):
    """The middle line of the left eyebrow for these face settings."""
    line = np.array(BROW) * (eye[0] / 31.6, 1)
    line[:, 1] += f["browHeight"] + f["browTilt"] * np.linspace(-0.4, 0.6, len(line))
    return curve(line, count)


def brow_distance(p, info, spec):
    """(distance from the brow's middle line, place along it 0..1, half its height there)."""
    line = brow_line(info["clay"].f, info["eye"], 60)
    d, at = to_polyline(np.column_stack([np.abs(p[:, 0]), p[:, 1]]), line)
    half = np.interp(at, *BROW_HALF) * 1.06 * spec["browThickness"]
    return d, at, half


def paint_skin(pos, faces, tex, marks, info, spec, size, seed=1):
    """(colour, normal, occlusion-roughness-metal) pictures. `marks` = (verts, 5): occlusion, lips, wet, ear pit, inside."""
    maps, mask = rasterise(tex, np.concatenate([pos, marks], axis=1), faces, size)
    at = np.nonzero(mask)
    texels = maps[at].astype(float)
    # every texel is worked out on its own, so they are shared out between threads (NumPy lets them run side by side)
    pieces = np.array_split(texels, max(1, len(texels) // 40000))
    with ThreadPoolExecutor(max(1, min(12, (os.cpu_count() or 2) - 2))) as pool:
        done = list(pool.map(lambda piece: _texels(piece, info, spec, seed), pieces))
    skin, h, rough, ao = (np.concatenate([d[k] for d in done]) for k in range(4))

    colour = np.zeros((size, size, 3), np.float32)
    colour[at] = encode(skin)
    height = np.zeros((size, size), np.float32)
    height[at] = h
    normal = bumps(height, maps[..., :3], mask)
    orm = np.zeros((size, size, 3), np.float32)
    orm[at] = np.stack([0.25 + 0.75 * np.clip(ao, 0, 1), np.clip(rough, 0.12, 0.95), np.zeros(len(ao))], axis=1)
    flat = np.tile(np.array([0.5, 0.5, 1.0], np.float32), (size, size, 1))
    normal = np.where(mask[..., None], normal, flat)
    return grow(colour, mask), normal, grow(orm, mask)


def _texels(texels, info, spec, seed):
    """Colour, height, roughness and occlusion of skin at (n, 8) points: position, then the five marks."""
    p = texels[:, :3]
    ao, lip, wet, pit, inner = texels[:, 3:8].T
    x, y, z = p.T
    eye = info["eye"]
    vary = spec["variation"]
    base = rgb(spec["tone"])
    skin = np.tile(base, (len(p), 1))

    def near(c, r, both=True):
        c = np.array(c, float)
        q = np.column_stack([np.abs(x), y, z]) if both else p
        return np.exp(-(((q - c) / np.array(r, float)) ** 2).sum(1))

    front = smoothstep(-70, -20, z)
    # --- colour comes from blood, fat and melanin: warm where vessels are near, sallow over bone, cool where hair grows below
    blood = 0.95 * near((0, -39, 38), (13, 9, 14)) + 0.7 * near((16, -41, 26), (7, 7, 9)) + 0.8 * near((38, -30, 12), (17, 14, 26)) + 0.35 * near((0, -102, 22), (15, 11, 16))
    blood -= 0.25 * near((30, -14, 12), (13, 6, 12))
    blood += 0.9 * smoothstep(74, 80, np.abs(x)) + 0.35 * near((0, -12, 25), (7, 14, 14)) + 0.3 * near((30, -13, 12), (13, 5, 10))
    blood += 0.35 * smoothstep(-128, -170, y) * front
    blood = blood + vary * (0.32 * fbm(p / 11.0, seed + 1, 3) + 0.18 * fbm(p / 3.0, seed + 2, 3))
    blood *= spec["redness"]
    skin *= np.exp(blood[:, None] * np.array([0.0, -0.24, -0.20]))
    sallow = near((0, 45, 20), (40, 22, 30)) * 0.8 + near((0, -8, 26), (4, 12, 10)) * 0.5
    skin *= 1 + vary * sallow[:, None] * np.array([0.05, 0.045, -0.02])
    # thin skin round the eyes is darker and a little violet
    socket = near((eye[0] - 5, -10.5, 12), (12, 5.5, 10)) * 0.8 + near((eye[0] - 14.5, 1, 9), (6, 8, 9)) * 0.75 + near((eye[0], 9.5, 12), (16, 6, 10)) * 0.65
    skin *= np.exp(-vary * socket[:, None] * np.array([0.17, 0.25, 0.18]))
    skin *= np.exp(vary * (0.10 * fbm(p / 24.0, seed + 3, 3) + 0.07 * fbm(p / 1.7, seed + 4, 2))[:, None] * np.array([0.8, 1.0, 1.05]))
    # freckles and a few moles
    f1, _ = cells(p / 3.1, seed + 5)
    some = smoothstep(0.1, 0.55, noise(p / 5.0, seed + 6)) * (0.35 + near((0, -14, 24), (42, 22, 40)))
    skin *= np.exp(-(smoothstep(0.34, 0.12, f1) * some * spec["freckles"])[:, None] * np.array([1.0, 1.7, 2.0]))
    f2, _ = cells(p / 21.0 + 5.5, seed + 7)
    skin *= np.exp(-min(1, vary) * (0.6 * smoothstep(0.05, 0.026, f2) * smoothstep(0.15, 0.3, noise(p / 21.0, seed + 8)))[:, None] * np.array([1.0, 1.5, 1.7]))

    # --- lips
    lip_edge = np.clip(lip + 0.10 * fbm(p / 1.6, seed + 9, 2) * bell(lip - 0.5, 0.4), 0, 1)
    cover = smoothstep(0.2, 0.85, lip_edge)
    lines = np.abs(noise(np.column_stack([x / 1.15, y / 9.0, z / 9.0]), seed + 10))
    lines = smoothstep(0.35, 0.0, lines)
    red = rgb(spec["lipColor"]) * np.exp(vary * (0.16 * fbm(p / 4.0, seed + 11, 2) - 0.14 * lines)[:, None] * np.array([0.8, 1.1, 1.0]))
    red = red * np.where((y > MOUTH)[:, None], (0.90, 0.86, 0.87), (1.05, 1.04, 1.04))
    strength = 0.72 * cover[:, None]
    skin = skin * (1 - strength) + red * strength

    # --- hair in the skin: scalp, beard and brows
    hair = rgb(spec["hairColor"])
    root, _ = cells(p / 0.62, seed + 12)
    dots = smoothstep(0.62, 0.18, root)
    beard = beard_cover(p, None) * spec["stubble"] * (1 - lip) * (1 - inner)
    skin = skin * (1 - 0.34 * beard[:, None] * np.array([1.0, 0.86, 0.72])) + np.array([0.030, 0.036, 0.042]) * (0.34 * beard)[:, None]
    shade = (0.7 * dots * beard)[:, None]
    skin = skin * (1 - shade) + hair * shade
    ear = smoothstep(0.02, 0.2, marks_ear(p, info))
    scalp = hair_cover(p) * spec["scalp"] * (1 - ear)
    streak = 0.75 + 0.25 * noise(np.column_stack([x / 0.7, y / 2.4, z / 0.9]), seed + 13)
    shade = np.clip(scalp * (0.72 + 0.4 * dots) * streak * 1.15, 0, 0.97)[:, None]
    skin = skin * (1 - shade) + hair * 0.8 * shade
    d, along, half = brow_distance(p, info, spec)
    under = smoothstep(1.15, 0.35, d / half) * smoothstep(-8, 4, z) * smoothstep(0.0, 0.1, along) * smoothstep(1.0, 0.85, along)
    under *= 0.5 * spec["browDensity"] * (0.75 + 0.35 * noise(p / 1.1, seed + 14))
    skin = skin * (1 - under[:, None]) + hair * under[:, None]
    # where the lashes stand, along both edges
    skin = skin * (1 - 0.30 * wet[:, None] * np.array([0.0, 0.7, 0.5]))

    # --- the wet edge of the lids, the nostrils and the mouth
    flesh = np.array([0.50, 0.215, 0.185])
    skin = skin * (1 - 0.55 * smoothstep(0.35, 1, wet)[:, None]) + flesh * (0.55 * smoothstep(0.35, 1, wet))[:, None]
    skin = skin * (1 - inner[:, None]) + np.array([0.21, 0.045, 0.04]) * inner[:, None]
    # shade held in creases: light that goes into skin comes out red, so it is warm, never grey
    deep = np.clip(1 - ao, 0, 1) * (0.45 + 0.55 * min(1, vary))
    skin *= np.exp(-deep[:, None] * np.array([0.35, 0.72, 0.8]))
    skin *= np.exp(-pit[:, None] * np.array([0.25, 0.5, 0.5]))

    # --- relief
    pores = spec["pores"]
    oily = near((0, -30, 34), (17, 20, 24)) + 0.25 * near((26, -26, 14), (16, 13, 16)) + 0.45 * near((0, 40, 22), (34, 22, 20)) + 0.4 * near((0, -102, 22), (16, 12, 14))
    c1, c2 = cells(p / 0.95, seed + 15)
    pits = smoothstep(0.40, 0.0, c1) * smoothstep(-0.35, 0.5, noise(p / 1.6, seed + 16))
    nets = smoothstep(0.16, 0.0, c2 - c1)  # the fine diamond net all skin has
    h = -0.060 * pits * (0.35 + oily) - 0.014 * nets + 0.016 * fbm(p / 0.5, seed + 17, 2) + 0.05 * fbm(p / 2.6, seed + 18, 3) + 0.05 * fbm(p / 7.0, seed + 19, 2)
    h *= pores * (1 - cover) * (1 - inner)
    # expression lines, faint at rest: forehead, crow's feet, under the eyes, neck
    def rows(q, scale, seed_, sharp):
        return -smoothstep(sharp, 0, np.abs(noise(q / scale, seed_)))
    relief = min(1.5, pores)
    h += relief * 0.10 * rows(np.column_stack([x, y, z]), np.array([60, 8.5, 60]), seed + 20, 0.16) * near((0, 48, 20), (34, 17, 24))
    q = np.column_stack([np.abs(x) - eye[0] - 12, y - 1])
    fan = np.arctan2(q[:, 1], np.maximum(q[:, 0], 0.1))
    h += relief * 0.09 * rows(np.column_stack([fan, np.zeros(len(p)), np.zeros(len(p))]), np.array([0.30, 1, 1]), seed + 21, 0.22) * near((eye[0] + 21, 0, 0), (7, 9, 12))
    h += relief * 0.05 * rows(np.column_stack([x * 0.35 + y, x * 0.1, z * 0.1]), 2.4, seed + 22, 0.25) * near((eye[0], -10, 12), (14, 4.5, 9))
    h += relief * 0.16 * rows(np.column_stack([x, y, z]), np.array([70, 15, 70]), seed + 23, 0.10) * smoothstep(-126, -138, y) * smoothstep(-198, -180, y) * front
    h += min(1, pores) * cover * (-0.11 * lines + 0.03 * fbm(p / 1.2, seed + 24, 2))
    h += 0.07 * dots * beard + 0.05 * dots * scalp

    rough = spec["roughness"] + 0.05 * fbm(p / 5.0, seed + 25, 2) + 0.07 * (c1 - 0.45) - 0.12 * np.clip(oily, 0, 1) - 0.04 * near((eye[0], 9, 13), (14, 6, 8))
    rough += 0.10 * np.clip(beard, 0, 1) + 0.12 * scalp
    rough = rough * (1 - cover) + (0.36 + 0.10 * lines) * cover
    rough = rough * (1 - wet) + 0.16 * wet
    rough = rough * (1 - inner) + 0.22 * inner

    return skin, h, rough, ao


def marks_ear(p, info):
    """0..1: how surely a point is on an ear, which has no hair."""
    y0, z0, lean = info["clay"].PLACE
    k = 1.0
    dy, dz = (p[:, 1] - y0) / k, (z0 - p[:, 2]) / k
    a, b = dz * math.cos(lean) - dy * math.sin(lean), dy * math.cos(lean) + dz * math.sin(lean)
    return smoothstep(1.25, 0.95, np.hypot((a - 3) / 18, b / 33)) * smoothstep(60, 66, np.abs(p[:, 0]))


def paint_eye(spec, size, seed=4):
    """Colour, normal and roughness for the eyeball. The iris is a bowl, so its normals lean inwards; the clear coat over it stays smooth."""
    g = (np.arange(size) + 0.5) / size - 0.5
    x, y = np.meshgrid(g, g)
    r, a = np.hypot(x, y), np.arctan2(y, x)
    q = r / (IRIS_SHARE * spec["irisSize"])  # 1 at the edge of the iris
    flat = np.column_stack([x.ravel(), y.ravel(), np.zeros(size * size)])
    turn = np.column_stack([np.cos(a).ravel(), np.sin(a).ravel()])

    def rays(count, stretch, s):
        return fbm(np.column_stack([turn * count, q.ravel() * stretch]), s, 3).reshape(size, size)

    white = np.array([0.66, 0.62, 0.585]) * np.exp((0.05 * fbm(flat * 9, seed, 3)).reshape(size, size))[..., None]
    pink = smoothstep(1.15, 1.55, q)[..., None] * np.array([0.02, 0.22, 0.24])
    white = white * np.exp(-pink)
    # vessels: thin wandering lines from the corners, fading before the iris
    w = np.zeros((size, size))
    for k, scale in enumerate((9, 17, 30)):
        bend = flat + 0.035 * np.column_stack([noise(flat * 11, seed + 40 + k), noise(flat * 11 + 9, seed + 50 + k), np.zeros(len(flat))])
        line = np.abs(fbm(bend * np.array([scale * 0.55, scale * 1.5, 1]), seed + 30 + k, 2)).reshape(size, size)
        w += smoothstep(0.030, 0.0, line) * (0.9, 0.6, 0.35)[k]
    w *= min(1, spec["variation"]) * smoothstep(1.12, 1.5, q) * smoothstep(0.2, 0.75, np.abs(x) / np.maximum(r, 1e-6))
    white = white * np.exp(-w[..., None] * np.array([0.10, 0.75, 0.75]))

    tint = rgb(spec["eyeColor"])
    fibre = rays(9, 1.2, seed + 1) * 0.5 + rays(22, 2.0, seed + 2) * 0.6
    pupil = 0.33 * spec["pupilSize"]
    edge = max(0.60, pupil + 0.12) + 0.05 * rays(5, 0.5, seed + 3)  # the ruffle between the inner and outer iris
    light = 0.95 + 0.85 * fibre + 0.5 * bell(q - edge + 0.10, 0.08) - 0.25 * bell(q - edge - 0.03, 0.05)
    iris = tint * np.clip(light, 0.25, 2.2)[..., None]
    warm = smoothstep(edge + 0.04, pupil + 0.04, q)[..., None]
    iris = iris * (1 - 0.55 * warm) + iris * np.array([1.55, 0.98, 0.55]) * 0.55 * warm
    pits = smoothstep(0.30, 0.55, rays(7, 3.0, seed + 6)) * smoothstep(0.9, 0.7, q)
    iris *= (1 - 0.4 * pits)[..., None]
    iris *= (1 - 0.80 * smoothstep(0.80, 1.0, q))[..., None]  # the dark ring
    hole = smoothstep(pupil + 0.025, pupil - 0.02, q)[..., None]
    iris = iris * (1 - hole) + 0.0025 * hole
    m = smoothstep(1.05, 0.93, q + 0.015 * rays(4, 0.5, seed + 7))[..., None]
    colour = white * (1 - m) + iris * m
    # the lids shade the ball from above
    colour *= (1 - 0.42 * smoothstep(0.02, 0.27, y))[..., None]

    height = 0.10 * fibre * m[..., 0] * (1 - hole[..., 0])
    gy, gx = np.gradient(height * size / 300)
    bowl = 0.30 * q * smoothstep(1.02, 0.9, q) * smoothstep(pupil, pupil + 0.1, q)
    nx, ny = -gx - bowl * np.cos(a), -gy - bowl * np.sin(a)
    n = np.stack([nx, ny, np.ones_like(nx)], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    orm = np.stack([np.ones_like(q), 0.30 + 0.25 * m[..., 0], np.zeros_like(q)], axis=2)
    return encode(colour).astype(np.float32), (n * 0.5 + 0.5).astype(np.float32), orm.astype(np.float32)


def paint_mouth(spec, size, seed=6):
    """Teeth (left half), gums (top right) and tongue (bottom right)."""
    g = (np.arange(size) + 0.5) / size
    u, v = np.meshgrid(g, g)
    p = np.column_stack([u.ravel() * 20, v.ravel() * 20, np.zeros(size * size)])
    n1, n2 = fbm(p, seed, 4).reshape(size, size), fbm(p * 5, seed + 1, 3).reshape(size, size)
    tooth = rgb(spec["toothColor"])
    root = smoothstep(0.55, 0.12, v)[..., None]
    tip = smoothstep(0.80, 0.97, v)[..., None]
    c = tooth * (1 - root * np.array([0.10, 0.22, 0.42])) * (1 - tip * np.array([0.16, 0.10, 0.02]))
    c = c * (1 + 0.05 * n1)[..., None]
    gum = np.array([0.40, 0.125, 0.12]) * (1 + 0.20 * n1 + 0.08 * n2)[..., None]
    k = np.column_stack([u.ravel() * size / 9, v.ravel() * size / 9, np.zeros(size * size)])
    bud, _ = cells(k, seed + 2)
    bud = bud.reshape(size, size)
    middle = bell((u - 0.625), 0.012)  # the groove along the top
    tongue = np.array([0.36, 0.105, 0.095]) * (1 + 0.16 * n1)[..., None] * (1 + 0.35 * (bud - 0.45))[..., None] * (1 - 0.22 * middle)[..., None]
    c = np.where((u < TONGUE_BOX[0])[..., None], c, np.where((v > GUM_BOX[1])[..., None], gum, tongue))
    h = np.where(u < 0.5, 0.15 * n1, np.where(v > 0.5, 0.5 * n1 + 0.2 * n2, -1.6 * bud + 0.5 * n2)) * size / 512
    gy, gx = np.gradient(h)
    n = np.stack([-gx, -gy, np.ones_like(gx)], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    rough = np.where(u < 0.5, 0.16 + 0.05 * n1, np.where(v > 0.5, 0.24 + 0.08 * n2, 0.36 + 0.10 * n2))
    orm = np.stack([np.ones_like(u), np.clip(rough, 0.05, 1), np.zeros_like(u)], axis=2)
    return encode(c).astype(np.float32), (n * 0.5 + 0.5).astype(np.float32), orm.astype(np.float32)
