# SPDX-License-Identifier: GPL-3.0-or-later
"""Hair made of cards: curved strips that grow from the skin, follow a combing direction and rest on the head. Also
eyebrows (short cards) and eyelashes (a curved strip along each lid edge). Millimetres, head space.

The hairline is a curve round the head given in relation to the eyes, so it fits any head the recipe shapes."""

import math

import numpy as np

from . import geometry as g
from . import textures

# (degrees round from the front, height above the eyes) for an adult man's hairline
HAIRLINE = [(0, 66), (16, 68), (30, 70), (42, 60), (52, 44), (62, 22), (70, -6), (76, -20), (80, 8), (88, 24), (102, 22), (114, 2), (128, -24), (148, -48), (180, -56)]
CENTRE = np.array([0.0, 12.0, -85.0])
EAR = np.array([74.0, -20.0, -93.0])

# length: multiplies every card; volume: how far the top stands off; sweep: where the top is combed
STYLES = {
    "short": {"length": 1.0, "volume": 1.0, "part": 30.0, "gravity": 0.12, "sweep": "side", "curl": 0.0},
    "crop": {"length": 0.55, "volume": 0.45, "part": 0.0, "gravity": 0.1, "sweep": "forward", "curl": 0.05},
    "swept": {"length": 1.35, "volume": 1.5, "part": 0.0, "gravity": 0.1, "sweep": "back", "curl": 0.0},
    "curly": {"length": 1.0, "volume": 1.6, "part": 0.0, "gravity": 0.05, "sweep": "back", "curl": 1.0},
    "bob": {"length": 2.6, "volume": 1.1, "part": 26.0, "gravity": 0.55, "sweep": "down", "curl": 0.0},
}


def scalp(points, recede=0.0, soft=4.0):
    """0..1 per point: how much hair grows there."""
    p = points - CENTRE
    theta = np.degrees(np.abs(np.arctan2(p[:, 0], p[:, 2])))
    line = np.interp(theta, [a for a, _ in HAIRLINE], [h for _, h in HAIRLINE])
    line = line + recede * 26 * np.exp(-(((theta - 38) / 18) ** 2))
    line += 2.6 * (g.value_noise(points / 8.0, 77) - 0.5) * 2
    out = g.smoothstep(line - soft, line + soft, points[:, 1])
    # nothing grows on the ears
    near = ((points[:, 1] - EAR[1]) / 36) ** 2 + ((points[:, 2] - EAR[2]) / 22) ** 2
    out *= np.where(np.abs(points[:, 0]) > 58, g.smoothstep(0.8, 1.5, near), 1)
    return out


def _unit(v):
    return v / max(float(np.linalg.norm(v)), 1e-9)


def _scatter(verts, faces, normals, density, count, spacing, rng):
    """Points on a mesh, about `spacing` apart, where `density` (per vertex) says hair grows."""
    tris = np.array([[f[0], f[i], f[i + 1]] for f in faces for i in range(1, len(f) - 1)])
    d = density[tris].mean(axis=1)
    keep = d > 0.02
    tris, d = tris[keep], d[keep]
    p = verts[tris]
    share = np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) / 2 * d
    share /= share.sum()
    grid, points, out_normals, amounts = {}, [], [], []
    for t in rng.choice(len(tris), size=count * 14, p=share):
        r1, r2 = math.sqrt(rng.random()), rng.random()
        bary = np.array([1 - r1, r1 * (1 - r2), r1 * r2])
        q = bary @ verts[tris[t]]
        key = tuple((q // spacing).astype(int))
        close = any(
            np.sum((points[other] - q) ** 2) < spacing * spacing
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            for dz in (-1, 0, 1)
            for other in grid.get((key[0] + dx, key[1] + dy, key[2] + dz), ())
        )
        if close:
            continue
        grid.setdefault(key, []).append(len(points))
        points.append(q)
        out_normals.append(_unit(bary @ normals[tris[t]]))
        amounts.append(float(bary @ density[tris[t]]))
        if len(points) >= count:
            break
    return points, out_normals, amounts


def _comb(style, p):
    """The direction hair is combed at a point of the scalp."""
    q = p - CENTRE
    theta = math.degrees(abs(math.atan2(q[0], q[2])))
    top = float(g.smoothstep(55, 85, np.array(p[1])))
    front = max(0.0, q[2]) / (abs(q[2]) + abs(q[0]) + 1e-6)
    side = 1.0 if q[0] >= 0 else -1.0
    part = style["part"]
    if style["sweep"] == "forward":
        crown = np.array([0.1 * side, -0.1, 1.0])
    elif style["sweep"] == "back":
        crown = np.array([0.12 * side, 0.25 * front, -1.0])
    elif style["sweep"] == "down":
        crown = np.array([1.0 if q[0] > part else -1.0, -0.25, -0.15])
    else:  # a side parting: across the top away from the part, lifting a little at the front
        away = -1.0 if p[0] < part else 1.0
        crown = np.array([away * (1.0 if away < 0 else 0.8), 0.3 * front, -0.55 - 0.3 * (1 - front)])
    if theta < 120:
        flank = np.array([0.12 * side, -0.65, -0.75 if style["sweep"] != "down" else -0.2])
    else:
        flank = np.array([0.05 * side, -1.0, -0.12])
    return _unit(crown * top + flank * (1 - top))


class _Cards:
    def __init__(self):
        self.verts, self.faces, self.uvs, self.normals = [], [], [], []

    def add(self, path, surface, wide, u0, u1, soft_from=None, crown=0.09, taper=0.22):
        """A three-wide strip along `path`, lying on a surface with normals `surface`."""
        segments = len(path) - 1
        start = len(self.verts)
        for k, (pt, nrm) in enumerate(zip(path, surface)):
            s = k / segments
            along = _unit(path[min(k + 1, segments)] - path[max(k - 1, 0)])
            across = _unit(np.cross(along, nrm))
            half = wide * (0.5 - taper * s * s) * (0.4 + 0.6 * min(1.0, s * 3.5)) * (1.0 - 0.45 * max(0.0, s - 0.6) / 0.4)
            soft = nrm if soft_from is None else _unit(0.55 * _unit(pt - soft_from) + 0.45 * nrm)
            for offset, rise in ((-half, 0), (0, 1), (half, 0)):
                self.verts.append(pt + across * offset + nrm * wide * crown * rise)
                self.normals.append(_unit(soft + across * (offset / max(half, 1e-6)) * 0.25))
        for k in range(segments):
            a = start + k * 3
            v0, v1 = k / segments, (k + 1) / segments
            for j, (ua, ub) in enumerate(((u0, (u0 + u1) / 2), ((u0 + u1) / 2, u1))):
                self.faces.append([a + j, a + j + 1, a + j + 4, a + j + 3])
                self.uvs.append(np.array([[ua, v0], [ub, v0], [ub, v1], [ua, v1]]))

    def part(self, name):
        part = g.Part(name, np.array(self.verts), self.faces, self.uvs)
        part.normals = np.array(self.normals)
        return part


def build(verts, faces, spec, seed):
    """The hair part, or None when the recipe asks for none. `verts`, `faces` are the head (also for collisions)."""
    from mathutils.bvhtree import BVHTree

    name = spec.get("style", "short")
    if name == "bald":
        return None
    style = dict(STYLES[name])
    for key in ("length", "volume"):
        style[key] *= float(spec.get(key, 1.0))
    if "part" in spec:
        style["part"] = float(spec["part"])
    rng = np.random.default_rng(seed + 100)
    tree = BVHTree.FromPolygons([tuple(v) for v in verts], faces)
    normals = g.vertex_normals(verts, faces)
    density = scalp(verts, float(spec.get("recede", 0.0)))
    amount = float(spec.get("density", 1.0))
    inland = scalp(verts, float(spec.get("recede", 0.0)), 15.0)  # how far inside the hairline
    cards = _Cards()
    locks = []  # guide paths that neighbouring cards gather towards, so hair falls in locks and not as one shell
    # (name, how many, spacing, length, width, root lift, tip lift, atlas strips, segments)
    layers = [
        ("base", int(1000 * amount), 6.8, 24, 12, 0.4, 2.0, (0, 4), 3),
        ("main", int(520 * amount), 9.6, 52, 11, 1.2, 8.0, (0, 5), 4),
        ("top", int(230 * amount), 9.0, 62, 8.5, 2.5, 11, (3, 6), 5),
        ("edge", int(420 * amount), 3.4, 10, 3.6, 0.1, 0.8, (5, 7), 2),
        ("stray", int(70 * amount), 14.0, 34, 3.2, 3.0, 16, (6, 8), 4),
    ]
    for layer, count, spacing, length, width, root_lift, tip_lift, strips, segments in layers:
        if layer in ("top", "stray"):
            d = density * g.smoothstep(60, 85, verts[:, 1]) * (inland > 0.8)
        elif layer == "edge":
            d = np.where((density > 0.55) & (density < 0.98), 1.0, 0.0)
        else:
            d = np.where((density > 0.6) & (inland > (0.7 if layer == "base" else 0.55)), density, 0.0)
        if d.max() <= 0:
            continue
        points, roots, _ = _scatter(verts, faces, normals, d, count, spacing, rng)
        for p, n in zip(points, roots):
            q = p - CENTRE
            theta = math.degrees(abs(math.atan2(q[0], q[2])))
            top = float(g.smoothstep(50, 95, np.array(p[1])))
            # short at the nape and sides, longer on top
            long = 0.62 + 0.38 * top if style["sweep"] != "down" else 1.0
            if layer != "edge" and theta > 140 and style["sweep"] != "down":
                long *= 0.85
            reach = length * style["length"] * long * rng.uniform(0.75, 1.2)
            if layer == "edge":
                reach = length * min(style["length"], 1.4) * rng.uniform(0.6, 1.2)
            combed = _comb(style, p)
            if layer == "edge" and theta < 55 and style["sweep"] in ("side", "back"):
                combed = _unit(combed + np.array([0.0, 0.9, -0.5]))  # the front hairline grows up and back
            direction = _unit(combed + rng.normal(0, {"edge": 0.08, "stray": 0.3}.get(layer, 0.11), 3))
            lift_scale = style["volume"] * (0.3 + 0.7 * top)
            if style["sweep"] in ("side", "back"):
                lift_scale *= 1 + 0.9 * top * max(0.0, (q[2] - 25) / 100)
            point = p + n * 0.2
            path, surface = [point], [n]
            phase = rng.uniform(0, 2 * math.pi)
            step = reach / segments
            for k in range(1, segments + 1):
                s = k / segments
                _, nrm, _, _ = tree.find_nearest(tuple(point))
                nrm = np.array(nrm)
                tangent = direction - nrm * float(direction @ nrm)
                direction = _unit(tangent + nrm * 0.04 + np.array([0, -style["gravity"] * (0.4 + s), 0]))
                if style["curl"]:
                    axis = _unit(np.cross(direction, nrm))
                    direction = _unit(direction + style["curl"] * 0.9 * (axis * math.sin(phase + s * 9) + nrm * math.cos(phase + s * 9)))
                point = point + direction * step
                loc, nrm, _, _ = tree.find_nearest(tuple(point))
                loc, nrm = np.array(loc), np.array(nrm)
                lift = root_lift + (tip_lift - root_lift) * math.sin(math.pi * min(s * 0.75, 1.0)) * lift_scale
                off = float((point - loc) @ nrm)
                falling = style["gravity"] > 0.3
                if off < lift or (not falling and off > lift * 1.25 + 1.0):
                    point = point + nrm * (lift - off)
                path.append(point)
                surface.append(nrm)
            if layer in ("main", "top"):
                path = _gather(path, locks, 13.0, 0.8 if not style["curl"] else 0.4)
            # thin, see-through cards near the hairline so it feathers out instead of ending in scales
            edge_here = float(inland[int(np.argmin(np.sum((verts - p) ** 2, axis=1)))]) < 0.85
            strip = int(rng.integers(4, 8) if edge_here else rng.integers(strips[0], strips[1]))
            u0, u1 = strip / 8 + 0.003, (strip + 1) / 8 - 0.003
            if rng.random() < 0.5:
                u0, u1 = u1, u0
            # short hair takes narrow cards, or each one reads as a petal
            slim = min(1.0, max(0.5, reach / 34))
            cards.add(path, surface, width * rng.uniform(0.75, 1.25) * slim * (0.6 if edge_here else 1.0), u0, u1, soft_from=CENTRE)
    return cards.part("hair")


def _gather(path, locks, reach, pull):
    """Draw a card's far end towards the nearest lock that starts close by and runs the same way; or start a lock."""
    best, near = None, reach
    for guide in locks:
        d = float(np.linalg.norm(guide[0] - path[0]))
        if d < near and len(guide) >= 3 and float(_unit(guide[-1] - guide[0]) @ _unit(path[-1] - path[0])) > 0.7:
            best, near = guide, d
    if best is None:
        locks.append(path)
        return path
    out = [path[0]]
    for k in range(1, len(path)):
        s = k / (len(path) - 1)
        at = s * (len(best) - 1)
        i = min(int(at), len(best) - 2)
        target = best[i] + (best[i + 1] - best[i]) * (at - i)
        out.append(path[k] + (target - path[k]) * pull * s**1.5)
    return out


def brows(verts, faces, spec, seed):
    """Short hairs along each brow, lying on the skin and brushed outwards."""
    from mathutils.bvhtree import BVHTree

    rng = np.random.default_rng(seed + 200)
    tree = BVHTree.FromPolygons([tuple(v) for v in verts], faces)
    normals = g.vertex_normals(verts, faces)
    density = textures.brow_mask(verts, spec)
    points, roots, _ = _scatter(verts, faces, normals, density, int(520 * float(spec.get("browThickness", 1.0))), 1.05, rng)
    cards = _Cards()
    for p, n in zip(points, roots):
        side = 1.0 if p[0] >= 0 else -1.0
        x = abs(p[0])
        # up at the inner end, out along the arch, down at the tail
        lean = np.interp(x, [9, 16, 30, 44, 56], [1.25, 0.8, 0.3, -0.05, -0.45]) + rng.normal(0, 0.12)
        direction = _unit(np.array([side * math.cos(lean), math.sin(lean), 0.0]))
        length = rng.uniform(6.5, 11.0) * float(np.interp(x, [9, 16, 44, 56], [0.8, 1.0, 1.0, 0.7]))
        point = p + n * 0.15
        path, surface = [point], [n]
        for k in range(1, 3):
            direction = _unit(direction - n * float(direction @ n) + np.array([0, -0.12 if lean > 0.2 else 0, 0]))
            point = point + direction * length / 2
            loc, nrm, _, _ = tree.find_nearest(tuple(point))
            loc, nrm = np.array(loc), np.array(nrm)
            point = loc + nrm * (0.3 + 0.5 * k)
            path.append(point)
            surface.append(nrm)
        strip = int(rng.integers(5, 8))
        u0, u1 = strip / 8 + 0.02, (strip + 1) / 8 - 0.02
        cards.add(path, surface, rng.uniform(0.8, 1.3), u0, u1, crown=0.05, taper=0.3)
    return cards.part("brows")


def lashes(verts, lids, ex):
    """A curved strip along each lid edge. Returns the part and, per vertex, the head vertex it moves with."""
    all_verts, faces, uvs, roots = [], [], [], []
    for side, lid in sorted(lids.items()):
        ids, u, top = np.array(lid["margin"]), lid["u"], lid["top"]
        for upper in (True, False):
            mine = np.nonzero((top == upper) & (u > 0.04) & (u < 0.985))[0]
            mine = mine[np.argsort(u[mine])]
            length = 8.2 if upper else 4.2
            rows = 5
            start = len(all_verts)
            for index in mine:
                root = verts[ids[index]]
                out = root - np.array([side * ex, 0, 0])
                out = out / np.linalg.norm(out)
                along = float(u[index])
                long = length * (0.55 + 0.45 * math.sin(math.pi * min(0.97, 0.1 + 0.85 * along)))
                flare = np.array([side * (along - 0.45) * 0.9, 0, 0])
                point = root - out * 0.25
                for r in range(rows):
                    t = r / (rows - 1)
                    if r:
                        # leaves the lid forwards and a little down (up, for the lower), then curls away
                        bend = (-0.32 + 1.25 * t) * (1 if upper else -1) - (0 if upper else 0.25)
                        direction = out * np.array([0.6, 0.35, 1.0]) + np.array([0, bend, 0]) + flare * t
                        direction = direction / np.linalg.norm(direction)
                        point = point + direction * long / (rows - 1)
                    all_verts.append(point)
                    roots.append(int(ids[index]))
            for c in range(len(mine) - 1):
                for r in range(rows - 1):
                    a, b = start + c * rows + r, start + (c + 1) * rows + r
                    face = [a, b, b + 1, a + 1]
                    coords = [(float(u[mine[c]]), r / (rows - 1)), (float(u[mine[c + 1]]), r / (rows - 1)),
                              (float(u[mine[c + 1]]), (r + 1) / (rows - 1)), (float(u[mine[c]]), (r + 1) / (rows - 1))]
                    if (side > 0) != upper:
                        face, coords = face[::-1], coords[::-1]
                    faces.append(face)
                    uvs.append(np.array(coords))
    part = g.Part("lashes", np.array(all_verts), faces, uvs)
    return part, np.array(roots)
