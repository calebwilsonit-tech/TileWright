# SPDX-License-Identifier: GPL-3.0-or-later
"""Brows and lashes as real hairs: thin tapering slivers that stand on the skin and move with it through every face shape."""

import math

import numpy as np

from ..maths import noise, smoothstep, triangles, vertex_normals
from .parts import Part
from .skin import BROW_HALF, brow_line


class Roots:
    """Places on the skin that hairs are rooted in, and how each place moves and turns with every shape."""

    def __init__(self, pos, faces, shapes, allowed):
        self.pos, self.shapes = pos, shapes
        tris = triangles(faces)
        self.tris = tris[allowed[tris].all(1)]
        self.normals = vertex_normals(pos, tris)

    def settle(self, xy, front=True):
        """Drop points straight back onto the front of the face: (triangle, barycentric) of each, and which found one."""
        t = self.pos[self.tris]
        a, b, c = t[:, 0, :2], t[:, 1, :2], t[:, 2, :2]
        det = (b[:, 1] - c[:, 1]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 1] - c[:, 1])
        ok = np.abs(det) > 1e-9
        ids, bary = np.full(len(xy), -1), np.zeros((len(xy), 3))
        depth = t[:, :, 2].mean(1)
        for i, (x, y) in enumerate(xy):
            with np.errstate(divide="ignore", invalid="ignore"):
                w0 = ((b[:, 1] - c[:, 1]) * (x - c[:, 0]) + (c[:, 0] - b[:, 0]) * (y - c[:, 1])) / det
                w1 = ((c[:, 1] - a[:, 1]) * (x - c[:, 0]) + (a[:, 0] - c[:, 0]) * (y - c[:, 1])) / det
            w2 = 1 - w0 - w1
            hit = np.nonzero(ok & (w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6))[0]
            if len(hit):
                k = hit[depth[hit].argmax()]
                ids[i], bary[i] = k, (w0[k], w1[k], w2[k])
        return ids, bary

    def carry(self, part, owner, ids, bary):
        """Give `part` the skin's shapes. `owner`: which hair each vertex belongs to."""
        tri = self.tris[ids]
        rest = self.pos[tri]
        root = (rest * bary[:, :, None]).sum(1)

        def frame(p):
            e = p[:, 1] - p[:, 0]
            e /= np.maximum(np.linalg.norm(e, axis=1, keepdims=True), 1e-9)
            n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
            n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
            return np.stack([e, np.cross(n, e), n], axis=1)

        f0 = frame(rest)
        local = np.einsum("nij,nj->ni", f0[owner], part.verts - root[owner])
        for name, d in self.shapes.items():
            moved = rest + d[tri]
            if np.abs(d[tri]).max() < 0.02:
                continue
            r1 = (moved * bary[:, :, None]).sum(1)
            f1 = frame(moved)
            part.shapes[name] = r1[owner] + np.einsum("nji,nj->ni", f1[owner], local) - part.verts
        return part


def _slivers(paths, widths, facing, name, material):
    """Each path (k, 3) becomes a flat tapering strip turned towards `facing`."""
    verts, faces, tex, owner = [], [], [], []
    for h, (path, width, look) in enumerate(zip(paths, widths, facing)):
        k = len(path)
        run = np.gradient(path, axis=0)
        side = np.cross(run, look)
        side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
        base = len(verts)
        for i in range(k):
            t = i / (k - 1)
            w = width * (1 - t) ** 0.7 / 2
            v = i / (k - 1)
            if i < k - 1:
                verts += [path[i] - side[i] * w, path[i] + side[i] * w]
                owner += [h, h]
            else:
                verts.append(path[i])
                owner.append(h)
            if 0 < i < k - 1:
                a = base + 2 * i
                faces.append([a - 2, a - 1, a + 1, a])
                v0 = (i - 1) / (k - 1)
                tex.append([(0, v0), (1, v0), (1, v), (0, v)])
        a = base + 2 * (k - 1)
        faces.append([a - 2, a - 1, a])
        tex.append([(0, (k - 2) / (k - 1)), (1, (k - 2) / (k - 1)), (0.5, 1)])
    part = Part(name, np.array(verts), faces, tex, material)
    return part, np.array(owner)


def brows(roots, info, spec, seed=11):
    rng = np.random.default_rng(seed)
    out_paths, widths, looks, spots, bary = [], [], [], [], []
    for side in (1, -1):
        count = int(620 * spec["browDensity"])
        line = brow_line(info["clay"].f, info["eye"], 200)
        t = rng.beta(1.05, 1.15, count)
        half = np.interp(t, *BROW_HALF) * spec["browThickness"]
        off = np.clip(rng.normal(0, 0.45, count), -1, 1)
        k = np.clip((t * 199).astype(int), 0, 198)
        run = line[k + 1] - line[k]
        run /= np.linalg.norm(run, axis=1, keepdims=True)
        across = np.stack([-run[:, 1], run[:, 0]], axis=1)
        at = line[k] + across * (off * half)[:, None]
        at[:, 1] += rng.normal(0, 0.35, count)
        ids, b = roots.settle(at * (side, 1))
        good = ids >= 0
        at, t, off, run, ids, b = at[good], t[good], off[good], run[good], ids[good], b[good]
        tri = roots.tris[ids]
        p = (roots.pos[tri] * b[:, :, None]).sum(1)
        n = (roots.normals[tri] * b[:, :, None]).sum(1)
        for i in range(len(ids)):
            # inner hairs stand up, the rest lie along the brow; those above point down, those below point up, so they meet in a ridge
            up = np.interp(t[i], [0, 0.10, 0.3, 1], [1.3, 0.75, 0.22, -0.05]) - 0.42 * off[i]
            d = np.array([(run[i, 0]) * side, run[i, 1] + up, 0.0]) + rng.normal(0, 0.11, 3)
            d -= n[i] * (d @ n[i])
            d /= np.linalg.norm(d)
            length = np.interp(t[i], [0, 0.2, 0.6, 1], [5.4, 7.4, 7.6, 4.6]) * rng.uniform(0.55, 1.1)
            s = np.linspace(0, 1, 5)[:, None]
            bend = np.array([side * run[i, 0], run[i, 1] - 0.25, 0.0]) * 0.35
            path = p[i] + (d * s + bend * s**2) * length * 0.88 + n[i] * (0.05 + 1.15 * np.sin(s * math.pi * 0.62) * 0.8 - 0.32 * s**2)
            out_paths.append(path)
            widths.append(rng.uniform(0.07, 0.13) * spec["hairWidth"])
            looks.append(n[i])
            spots.append(ids[i])
            bary.append(b[i])
    part, owner = _slivers(out_paths, widths, looks, "brows", "hair")
    return roots.carry(part, owner, np.array(spots), np.array(bary))


def lashes(pos, faces, tags, shapes, info, spec, seed=12):
    """Upper lashes fan out and curl up; lower ones are shorter and sparser. Rooted along the outer edge of each lid."""
    rng = np.random.default_rng(seed)
    index = {}
    for v, t in enumerate(tags):
        if t["region"] == "lid" and t["ring"] in (9, 10):
            index[(t["side"], round(t["s"], 6), t["top"], t["ring"])] = v
    paths, widths, looks, rows = [], [], [], []
    size = 0.86 * spec["lashLength"]
    for side in (1, -1):
        eye = info["eye"] * (side, 1, 1)
        for top, count in ((True, 84), (False, 44)):
            edge = sorted((k[1], v, index.get((side, k[1], k[2], 10))) for k, v in index.items() if k[0] == side and k[2] == top and k[3] == 9)
            s = np.array([e[0] for e in edge])
            outer, inner = np.array([e[1] for e in edge]), np.array([e[2] if e[2] is not None else e[1] for e in edge])
            lo, hi = (0.13, 0.985) if top else (0.2, 0.95)
            for q in np.sort(rng.uniform(lo, hi, count)):
                j = int(np.clip(np.searchsorted(s, q) - 1, 0, len(s) - 2))
                w = (q - s[j]) / max(s[j + 1] - s[j], 1e-9)
                mix = rng.uniform(0.15, 0.75)
                ids = np.array([outer[j], outer[j + 1], inner[j], inner[j + 1]])
                share = np.array([(1 - w) * (1 - mix), w * (1 - mix), (1 - w) * mix, w * mix])
                p = share @ pos[ids]
                out = (p - eye) * (1, 1, 1)
                out /= np.linalg.norm(out)
                fan = (q - 0.42) * 1.25 * side
                clump = 0.2 * math.sin(q * 95) * side
                length = (np.interp(q, [0, 0.3, 0.75, 1], [4.0, 6.4, 7.8, 5.6]) if top else np.interp(q, [0, 0.5, 0.85, 1], [2.0, 3.2, 3.9, 2.8])) * rng.uniform(0.6, 1.08) * size
                d = np.array([fan + clump, -0.22 if top else -0.42, 0.0]) + out * (1, 0.25, 1) + rng.normal(0, 0.05, 3)
                d /= np.linalg.norm(d)
                t = np.linspace(0, 1, 6)[:, None]
                curl = np.array([0, 0.95 if top else -0.28, -0.10])
                path = p + (d * t + curl * t**2.0 * 0.95) * length * 0.86
                paths.append(path)
                widths.append((rng.uniform(0.13, 0.19) if top else rng.uniform(0.09, 0.13)) * spec["hairWidth"])
                looks.append(np.array([side * 0.25, 0.45 if top else -0.3, 1.0]))
                rows.append((ids, share, side, top))
    part, owner = _slivers(paths, widths, looks, "lashes", "hair")
    ids = np.array([r[0] for r in rows])
    share = np.array([r[1] for r in rows])
    sides, tops = np.array([r[2] for r in rows]), np.array([r[3] for r in rows])
    root = (pos[ids] * share[:, :, None]).sum(1)
    centre = info["eye"] * np.stack([sides, np.ones(len(sides)), np.ones(len(sides))], axis=1)
    local = part.verts - root[owner]

    def rise(p):
        d = p - centre
        return np.arctan2(d[:, 1], np.hypot(d[:, 0], d[:, 2]))

    for name, d in shapes.items():
        if np.abs(d[ids]).max() < 0.02:
            continue
        moved = root + (d[ids] * share[:, :, None]).sum(1)
        # the lash turns with the lid's edge as it swings over the eye, a little less far than the edge itself
        turn = (rise(moved) - rise(root)) * np.where(tops, 0.75, 0.6)
        c, q = np.cos(-turn)[owner], np.sin(-turn)[owner]
        y = local[:, 1] * c - local[:, 2] * q
        z = local[:, 1] * q + local[:, 2] * c
        part.shapes[name] = moved[owner] + np.column_stack([local[:, 0], y, z]) - part.verts
    return part


def crop(pos, faces, shapes, normals, cover, spec, seed=13):
    """A close crop: short hairs that lie on the scalp, combed forward from the crown, over the painted roots."""
    rng = np.random.default_rng(seed)
    count, length = int(spec["hairCount"]), float(spec["hairLength"])
    tris = triangles(faces)
    share = cover[tris].mean(1)
    a, b, c = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2 * share
    pick = rng.choice(len(tris), count, p=area / area.sum())
    r1, r2 = np.sqrt(rng.random(count)), rng.random(count)
    bary = np.stack([1 - r1, r1 * (1 - r2), r1 * r2], axis=1)
    here = (cover[tris[pick]] * bary).sum(1)
    keep = rng.random(count) < here**0.7
    pick, bary, here = pick[keep], bary[keep], here[keep]
    p = (pos[tris[pick]] * bary[:, :, None]).sum(1)
    n = (normals[tris[pick]] * bary[:, :, None]).sum(1)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    # away from the whorl at the back of the crown, falling at the sides
    whorl = np.array([6.0, 108, -108])
    d = p - whorl
    d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-6)
    d[:, 1] -= 0.5 * smoothstep(80, 20, p[:, 1])
    swirl = np.stack([noise(p / 17.0, 81), noise(p / 17.0, 82), noise(p / 17.0, 83)], axis=1)
    d = d + 0.35 * swirl + rng.normal(0, 0.16, d.shape)
    d -= n * (d * n).sum(1, keepdims=True)
    d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-6)
    # longer on top than at the sides and the nape
    long = length * (0.38 + 0.62 * smoothstep(25, 78, p[:, 1])) * rng.uniform(0.65, 1.1, len(p)) * (0.45 + 0.55 * here)
    t = np.array([0, 0.36, 0.7, 1.0])[None, :, None]
    lift = 0.52 + 0.25 * smoothstep(60, 100, p[:, 1])
    paths = p[:, None] + (d[:, None] * t + n[:, None] * (lift[:, None, None] * t * (1 - 0.42 * t))) * long[:, None, None]
    part, owner = _slivers(paths, rng.uniform(0.34, 0.6, len(p)) * spec["hairWidth"], n, "hair", "hair")
    return part
