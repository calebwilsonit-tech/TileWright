# SPDX-License-Identifier: GPL-3.0-or-later
"""The head's mesh: a grid laid over the measured surface, with loops of edges round the eyes, the mouth, the nostrils and
the ears, the way skin creases when a face moves. Every vertex knows where on the surface it is, so smoothing the layout never
changes the shape."""

import math

import numpy as np

from . import sculpt
from .lips import EYE, LID, MOUTH, Lids, Lips
from ..maths import Cubic, bell, chord, edges, relax, smoothstep
from .sections import Head

MAIN = 0.86  # the share of the texture's width the head itself has; ears, mouth and nostrils are in the strip beside it

COLUMNS = [0, 2.6, 5.2, 7.8, 10.4, 13.1, 15.9, 18.8, 21.8, 24.9, 28.1, 31.4, 34.8, 38.4, 42.2, 46.2, 50.4, 55]
AROUND = [0.45, 0.9, 1.4, 1.9, 2.4, 2.95, 3.5, 4.0, 4.4, 4.8, 5.2, 5.6, 6.0, 6.4, 7.0, 7.8, 8.7, 9.6, 10.6, 11.8]
CROWN = [0.35, 0.72, 1.1, 1.5, 1.9, 2.35, 2.8, 3.3, 3.8, 4.3, 4.8, 5.3, 5.8, 6.25, 6.65]
UNDER = [27.4, 27.9, 28.4, 28.9, 29.4, 29.9, 30.5, 31.1, 31.7, 32.4, 33.2, 34.0, 35.0]


class Mesh:
    def __init__(self, head):
        self.head = head
        self.uv, self.pos, self.tag = [], [], []
        self.faces, self.tex = [], []

    def add(self, uv, pos=None, **tag):
        self.uv.append(np.asarray(uv, float))
        self.pos.append(None if pos is None else np.asarray(pos, float))
        self.tag.append(tag)
        return len(self.uv) - 1


def build(f, layout=None):
    """Everything about the head's skin: positions, faces, texture coordinates and what each vertex is. `layout`: the info["layout"] of
    another head, to get exactly its vertices and faces in this one's shape."""
    head = Head(f)
    clay = sculpt.Clay(f, head)
    lids, lips = Lids(f), Lips(f)
    eye = clay.eye
    # --- the grid
    st = np.arange(len(head.u), dtype=float)
    from .sections import STATIONS

    us = [float(np.interp(np.interp(x, STATIONS, np.arange(len(STATIONS))), st, head.u)) for x in COLUMNS]
    us += [float(np.interp(len(STATIONS) - 1 + a, st, head.u)) for a in AROUND]
    half = len(us)
    us = np.array([-u for u in us[::-1]][:-1] + us + [1.0])  # one column at the very back
    zero = half - 1
    nc = len(us)
    rowv = lambda r: np.interp(r, np.arange(len(head.vk)), head.vk)  # noqa: E731
    probe = np.linspace(rowv(6.6), rowv(27.4), 600)
    ys = head.at(np.full(600, us[zero + 10]), probe)[:, 1]
    top, bottom = float(ys[0]), float(ys[-1])
    n = 57
    # closer rows round the tip and the wings of the nose, and at the eyes
    level = np.linspace(top, bottom, 2000)
    crowd = 1 + 0.75 * bell(level + 41, 7) + 0.25 * bell(level, 12)
    share = np.concatenate([[0], np.cumsum((crowd[1:] + crowd[:-1]) / 2)])
    level = np.interp(np.linspace(0, share[-1], n + 1)[1:-1], share, level)
    face_v = np.interp(-level, -ys, probe)
    vs = np.concatenate([[rowv(r) for r in CROWN], face_v, [rowv(r) for r in UNDER]])
    nr = len(vs)
    grid = np.arange(nr * nc).reshape(nr, nc)
    V, U = np.meshgrid(vs, us, indexing="ij")
    base = head.at(U, V).reshape(nr, nc, 3)
    m = Mesh(head)
    for j in range(nr):
        for i in range(nc):
            m.add((us[i], vs[j]), region="skin")

    cols = np.concatenate([us, [us[0] + 2]])

    def tex(uv):
        """Texture place: by grid cell, so the crowded middle of the face gets the most of the picture."""
        u = np.where(uv[:, 0] < us[0] - 1e-9, uv[:, 0] + 2, uv[:, 0])
        return np.stack([np.interp(u, cols, np.arange(nc + 1)) / nc * MAIN, 1 - np.interp(uv[:, 1], np.concatenate([[0], vs]), np.arange(nr + 1)) / nr], axis=1)

    def col(x, row):
        return int(zero + np.argmin(np.abs(base[row, zero : zero + half - 6, 0] - x)))

    def row(y, c):
        return int(np.argmin(np.abs(base[:, c, 1] - y)))

    # --- where the loops go: (first column, last column, top row, bottom row) on the left side
    mid = zero + 10
    r0, r1 = row(eye[1] + 14.5, mid), row(eye[1] - 15.5, mid)
    level = row(0, mid)
    eye_block = (col(eye[0] - 19.5, level), col(eye[0] + 19.6, level), r0, r1)
    m0, m1 = row(-54.5, mid - 8), row(-88.5, mid - 8)
    lip_row = row(MOUTH, mid - 8)
    corner = col(lips.half + 7.5, lip_row) - zero
    mouth_block = (zero - corner, zero + corner, m0, m1)
    nose_top, nose_low = clay.nostril_rows(us, vs, zero)
    nostril_block = (zero + 1, zero + 5, nose_top, nose_low)
    ear_block = clay.ear_block(us, vs, base, zero)
    lid_ends = {}
    if layout:
        eye_block, mouth_block, nostril_block, ear_block, lip_row, lid_ends = (layout[k] for k in ("eye", "mouth", "nostril", "ear", "lips", "lid ends"))

    flip = lambda b: (2 * zero - b[1], 2 * zero - b[0], b[2], b[3])  # noqa: E731
    sided = [("eye", eye_block), ("nostril", nostril_block)] + ([("ear", ear_block)] if ear_block else [])
    gone = np.zeros((nr - 1, nc), bool)
    for _, b in sided:
        for c in (b, flip(b)):
            gone[c[2] : c[3], c[0] : c[1]] = True
    gone[mouth_block[2] : mouth_block[3], mouth_block[0] : mouth_block[1]] = True

    for j in range(nr - 1):
        for i in range(nc):
            if not gone[j, i]:
                k = (i + 1) % nc
                m.faces.append([int(grid[j + 1, i]), int(grid[j + 1, k]), int(grid[j, k]), int(grid[j, i])])
                m.tex.append(None)
    pole = m.add((0, 0), head.crown, region="skin")
    for i in range(nc):
        m.faces.append([int(grid[0, i]), int(grid[0, (i + 1) % nc]), pole])
        m.tex.append(("pole", i))

    def rim(b):
        """The block's edge, anticlockwise as seen from outside, from its lower right cell corner."""
        c0, c1, t, d = b
        cells = [(c, d) for c in range(c0, c1)] + [(c1, r) for r in range(d, t, -1)] + [(c, t) for c in range(c1, c0, -1)] + [(c0, r) for r in range(t, d)]
        return [int(grid[r, c]) for c, r in cells], cells

    def stitch(loop, ring, island=None, turned=False):
        k = len(loop)
        for i in range(k):
            j = (i + 1) % k
            face = [loop[i], loop[j], ring[j], ring[i]]
            m.faces.append(face[::-1] if turned else face)
            m.tex.append(island and (island[0], i, island[1], turned))

    pinned = {}  # vertex -> (position it must have, how far its neighbours are drawn along)
    inside = {}  # vertices off the surface: position only
    lid_loops = {}

    def mirrored(uv, side):
        return np.stack([uv[:, 0] * side, uv[:, 1]], axis=1)

    # --- eyes
    for side in (1, -1):
        b = eye_block if side > 0 else flip(eye_block)
        loop, cells = rim(b)
        ids0 = loop
        start = np.array([m.uv[i] for i in loop]) * (side, 1)
        p0 = head.at(start[:, 0], start[:, 1]) - eye
        s, is_top, lid_ends[side] = lid_spacing(p0, lids, lid_ends.get(side))
        y = lids.y_of(s, is_top)
        x = lids.x_of(s)
        skin_edge = lids.edge(x, y, LID)
        # the skin's edge of the lid stands a little back from the wet one, so the edge itself can be seen
        skin_edge[:, 1] += np.where(is_top, 0.55, -0.5) * np.sin(math.pi * s) ** 0.6
        goal = clay.locate(skin_edge[:, :2] + eye[:2], "front")
        steps = (0.15, 0.29, 0.42, 0.53, 0.63, 0.72, 0.8, 0.875, 0.94, 1.0)
        for k, t in enumerate(steps):
            uv = start * (1 - t) + goal * t
            ring = [m.add(mirrored(uv[i : i + 1], side)[0], region="lid", side=side, ring=k, t=t, s=float(s[i]), top=bool(is_top[i])) for i in range(len(s))]
            stitch(loop, ring)
            loop = ring
        for i, v in enumerate(loop):
            pinned[v] = (skin_edge[i] + eye) * (side, 1, 1)
        for k, (out, back) in enumerate(((LID * 0.93, 0.0), (LID * 0.5, 0.0), (0.22, 0.0), (0.02, 0.35), (0.05, 2.4), (0.3, 5.5))):
            q = lids.edge(x, y, out)
            if k == 0:
                q[:, 1] += np.where(is_top, 0.2, -0.18) * np.sin(math.pi * s) ** 0.6
            if back:
                q[:, 1] += np.where(is_top, 1, -1) * back * np.sin(math.pi * s) ** 0.5
                d = np.linalg.norm(q, axis=1, keepdims=True)
                q = np.where(d < 13.6, q / d * (12.12 + out), q - (0, 0, back * 0.8))
            ring = [m.add(m.uv[v], region="lid", side=side, ring=10 + k, t=1.0, s=float(s[i]), top=bool(is_top[i]), wet=min(1.0, k / 2)) for i, v in enumerate(loop[: len(s)])]
            for i, v in enumerate(ring):
                inside[v] = (q[i] + eye) * (side, 1, 1)
            stitch(loop, ring, ("rim", k))
            loop = ring
        lid_loops[side] = {"edge": ids0}

    # --- mouth
    loop, cells = rim(mouth_block)
    count = len(loop)
    c0, c1, t, d = mouth_block
    right = next(i for i, c in enumerate(cells) if c == (c0, lip_row))
    left = next(i for i, c in enumerate(cells) if c == (c1, lip_row))
    s, is_top = np.zeros(count), np.zeros(count, bool)
    for a, z, up in ((left, right, True), (right, left, False)):
        arc = [a]
        while arc[-1] != z:
            arc.append((arc[-1] + 1) % count)
        w = np.linspace(0, 1, len(arc))
        w = 0.7 * w + 0.3 * (1 - np.cos(math.pi * w)) / 2
        for i, value in zip(arc, 1 - 2 * w if up else 2 * w - 1):
            s[i], is_top[i] = value, up if i not in (a, z) else True
    border = lips.border(s, is_top)
    start = np.array([m.uv[i] for i in loop])
    goal = clay.locate(border[:, :2] * (np.sign(border[:, :1]) + (border[:, :1] == 0), 1) if False else np.abs(border[:, :2]) * (1, -1), "front")
    goal[:, 0] *= np.where(s < 0, -1, 1)
    for k, t in enumerate((0.2, 0.39, 0.56, 0.71, 0.835, 0.93, 1.0)):
        uv = start * (1 - t) + goal * t
        ring = [m.add(uv[i], region="muzzle", ring=k, t=t, s=float(s[i]), top=bool(is_top[i])) for i in range(count)]
        stitch(loop, ring)
        loop = ring
    for i, v in enumerate(loop):
        pinned[v] = border[i]
    for k, t in enumerate((0.12, 0.27, 0.44, 0.61, 0.77, 0.9, 1.0)):
        q = lips.roll(s, is_top, t)
        uv = goal
        centre = clay.locate(np.abs(lips.line(s)[:, :2]) * (1, -1), "front")
        centre[:, 0] *= np.where(s < 0, -1, 1)
        uv = goal * (1 - t) + centre * t
        ring = [m.add(uv[i], region="lip", ring=k, t=t, s=float(s[i]), top=bool(is_top[i])) for i in range(count)]
        for i, v in enumerate(ring):
            inside[v] = q[i]
        stitch(loop, ring)
        loop = ring
    line = lips.line(s)
    a = np.abs(s)
    open_ = np.clip(1 - a**4, 0, 1)
    way = np.where(is_top, 1.0, -1.0)
    # the wet side of the lips, over the gums to the back of the mouth
    lining = ((1.6, 0.25, 0.99, 0.1), (3.6, 1.6, 0.975, 0.2), (5.6, 5.5, 0.965, 0.32), (7.4, 11.0, 0.96, 0.45), (13, 17.0, 1.0, 0.6), (26, 19.0, 1.0, 0.78), (42, 15.0, 0.85, 0.92), (52, 7.0, 0.5, 1.0))
    for k, (back, rise, wide, deep) in enumerate(lining):
        q = line.copy()
        q[:, 0] *= wide
        q[:, 1] += way * rise * (0.12 + 0.88 * open_)
        q[:, 2] -= back * (0.55 + 0.45 * open_) if k < 4 else back
        ring = [m.add(goal[i], region="mouth", ring=k, deep=deep, s=float(s[i]), top=bool(is_top[i])) for i in range(count)]
        for i, v in enumerate(ring):
            inside[v] = q[i]
        stitch(loop, ring, ("mouth", k))
        loop = ring
    end = m.add((0, 0.5), region="mouth", ring=99, deep=1.0, s=0.0, top=False)
    inside[end] = np.mean([inside[v] for v in loop], axis=0) - (0, 0, 2)
    for i in range(count):
        m.faces.append([loop[i], loop[(i + 1) % count], end])
        m.tex.append(("mouthend", i))

    # --- nostrils
    for side in (1, -1):
        b = nostril_block if side > 0 else flip(nostril_block)
        loop, cells = rim(b)
        start = np.array([m.uv[i] for i in loop]) * (side, 1)
        shape = clay.nostril(start)
        for i, v in enumerate(loop):
            m.uv[v] = shape["uv"][i] * (side, 1)
            m.tag[v]["hold"] = True
            m.tag[v]["nostril"] = 0.5
        for k, q in enumerate(shape["rings"]):
            ring = [m.add(m.uv[v], region="nostril", side=side, ring=k) for v in loop[: len(q)]]
            for i, v in enumerate(ring):
                inside[v] = q[i] * (side, 1, 1)
            stitch(loop, ring, ("nostril", k))
            loop = ring
        end = m.add(m.uv[loop[0]], region="nostril", side=side, ring=9)
        inside[end] = np.mean([inside[v] for v in loop], axis=0) + (0, 1.0, 0)
        for i in range(len(loop)):
            m.faces.append([loop[i], loop[(i + 1) % len(loop)], end])
            m.tex.append(("nostrilend", i))

    # --- ears
    if ear_block:
        for side in (1, -1):
            b = ear_block if side > 0 else flip(ear_block)
            loop, cells = rim(b)
            start = np.array([m.uv[i] for i in loop]) * (side, 1)
            shape = clay.ear(start, side)
            for i, v in enumerate(loop):
                m.uv[v] = shape["uv"][i] * (side, 1)
                m.tag[v]["hold"] = True
            for k, q in enumerate(shape["rings"]):
                ring = [m.add(m.uv[v], region="ear", side=side, ring=k, flat=shape["flat"][k][i], pit=float(shape["pit"][k][i])) for i, v in enumerate(loop)]
                for i, v in enumerate(ring):
                    inside[v] = q[i] * (side, 1, 1)
                stitch(loop, ring, ("ear", k))
                loop = ring
            end = m.add(m.uv[loop[0]], region="ear", side=side, ring=99, flat=np.array([0.0, 0.0]), pit=1.0)
            inside[end] = shape["end"] * (side, 1, 1)
            for i in range(len(loop)):
                m.faces.append([loop[i], loop[(i + 1) % len(loop)], end])
                m.tex.append(("earend", i))

    # --- even out the layout: move vertices along the surface only
    total = len(m.uv)
    uv = np.array(m.uv)
    region = np.array([t["region"] for t in m.tag])
    pairs = edges(m.faces)
    free = np.zeros(total)
    free[(region == "skin") | (region == "lid") | (region == "muzzle")] = 1
    for v in list(pinned) + list(inside) + [pole]:
        free[v] = 0
    for v, t in enumerate(m.tag):
        if t.get("hold") or (region[v] == "skin" and (uv[v, 1] <= vs[1] or uv[v, 1] >= vs[-2])):
            free[v] = 0
    if len(us):
        free[np.abs(uv[:, 0]) > 0.62] = 0
    middle = np.abs(uv[:, 0]) < 1e-9
    # work in units of cells, or the wide cells would pull the narrow ones
    warp = np.stack([np.interp(uv[:, 0], us, np.arange(nc)), np.interp(uv[:, 1], vs, np.arange(nr))], axis=1)
    warp = relax(warp, pairs, 14, 0.5, free * 0.8)
    warp[middle, 0] = zero
    uv = np.stack([np.interp(warp[:, 0], np.arange(nc), us), np.interp(warp[:, 1], np.arange(nr), vs)], axis=1)
    pos = clay.surface(uv)
    pos[pole] = head.crown

    # --- lid and lip edges are exact; the loops round them ease onto the surface
    for r, share in (("lid", 1.0), ("muzzle", 1.0)):
        off = {}
        for v, p in pinned.items():
            if region[v] == r:
                t = m.tag[v]
                off[(t.get("side"), round(t["s"], 6), t["top"])] = p - pos[v]
        for v in np.nonzero(region == r)[0]:
            t = m.tag[v]
            if v in inside:
                continue
            key = (t.get("side"), round(t["s"], 6), t["top"])
            ease = smoothstep(0.25 if r == "lid" else 0.0, 1.0, t["t"])
            pos[v] += off[key] * ease * share
    for v, p in pinned.items():
        pos[v] = p
    for v, p in inside.items():
        pos[v] = p
    shell = np.array([t["region"] == "ear" and t["ring"] > 3 for t in m.tag])
    pos = relax(pos, pairs, 2, 0.45, shell.astype(float))
    pos = clay.finish(pos, region, m.tag, uv)

    # --- texture coordinates
    main = tex(uv)
    texcoords = []
    strip = MAIN + 0.01
    wide = 1 - strip - 0.004
    for f_, how in zip(m.faces, m.tex):
        if how is None:
            t = main[f_].copy()
            if t[:, 0].max() - t[:, 0].min() > 0.5 * MAIN:
                t[t[:, 0] < 0.5 * MAIN, 0] += MAIN
        elif how[0] == "pole":
            i = how[1]
            t = np.array([main[f_[0]], main[f_[0]] + (MAIN / nc, 0), (main[f_[0], 0] + MAIN / nc / 2, 1.0)])
        else:
            t = np.zeros((len(f_), 2))
            kind, i = how[0], how[1]
            tag = m.tag[f_[-1]]
            if kind in ("ear", "earend"):
                x0, y0 = strip + wide / 2, (0.17 if tag["side"] > 0 else 0.5)
                for c, v in enumerate(f_):
                    flat = m.tag[v].get("flat")
                    if flat is None:
                        flat = shape_root(m.tag[f_[3 - c if len(f_) == 4 else 0]]["flat"])
                    t[c] = (x0 + flat[0] * wide / 2, y0 + flat[1] * 0.158)
            else:
                k = how[2] if len(how) > 2 else 8
                loops = 9
                first = tag.get("side", 1) > 0
                n_ = count if kind.startswith("mouth") else len(lid_loops[1]["edge"]) if kind == "rim" else 16
                loops = 6 if kind == "rim" else 9
                y0, tall = (0.68, 0.075) if kind.startswith("mouth") else (0.765 if first else 0.832, 0.06) if kind == "rim" else (0.9 if first else 0.95, 0.045)
                a0, a1 = i / n_, (i + 1) / n_
                lo, hi = k / loops, (k + 1) / loops
                corners = [(a0, lo), (a1, lo), (a1, hi), (a0, hi)] if len(f_) == 4 else [(a0, 8 / 9), (a1, 8 / 9), ((a0 + a1) / 2, 1)]
                for c in range(len(f_)):
                    t[c] = (strip + corners[c][0] * wide, y0 + corners[c][1] * tall)
        texcoords.append(t)
    info = {"head": head, "clay": clay, "lids": lids, "lips": lips, "eye": eye, "grid": grid, "uv": uv, "region": region, "bottom": [int(v) for v in grid[-1]], "zero": zero}
    info["layout"] = {"eye": eye_block, "mouth": mouth_block, "nostril": nostril_block, "ear": ear_block, "lips": lip_row, "lid ends": lid_ends}
    return pos, m.faces, texcoords, m.tag, info


def shape_root(flat):
    d = np.linalg.norm(flat)
    return flat / d if d > 0 else flat


def lid_spacing(p0, lids, ends=None):
    """Which point of the lid's edge each vertex of the block's rim runs to: by its share of the way round. `ends`: which two run to the corners."""
    count = len(p0)
    x0, x1 = lids.xs[0], lids.xs[-1]
    inner = int(np.argmin(p0[:, 0] * 10 + np.abs(p0[:, 1] - lids.up[0])))
    left = p0[:, 0] < p0[:, 0].min() + 1.5
    inner = int(np.where(left, np.abs(p0[:, 1] - lids.up[0]), 99).argmin())
    right = p0[:, 0] > p0[:, 0].max() - 1.5
    outer = int(np.where(right, np.abs(p0[:, 1] - lids.up[-1]), 99).argmin())
    inner, outer = ends or (inner, outer)
    s, top = np.zeros(count), np.zeros(count, bool)
    # the rim runs the same way for both eyes once mirrored or not: walk both ways from the inner corner
    for step in (1, -1):
        arc = [inner]
        while arc[-1] != outer:
            arc.append((arc[-1] + step) % count)
        up = p0[arc[len(arc) // 2], 1] > 0
        w = np.linspace(0, 1, len(arc))
        # by equal steps along the edge, a little closer at the corners
        ex = np.linspace(x0, x1, 300)
        ey = lids.y_of((ex - x0) / (x1 - x0), np.full(300, up))
        length = np.concatenate([[0], np.cumsum(np.hypot(np.diff(ex), np.diff(ey)))])
        w = 0.75 * w + 0.25 * (1 - np.cos(math.pi * w)) / 2
        for i, a in zip(arc, np.interp(w * length[-1], length, ex)):
            s[i] = (a - x0) / (x1 - x0)
            if i not in (inner, outer):
                top[i] = up
    top[inner] = top[outer] = True
    return s, top, (inner, outer)
