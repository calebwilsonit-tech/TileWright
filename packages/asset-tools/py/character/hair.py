# SPDX-License-Identifier: GPL-3.0-or-later
"""Hair for any head surface: strand cards that grow from the skin, follow a combing direction and rest on the head, or
one solid sculpted shape for styles where strands would look wrong. Millimetres, origin between the eyes."""

import math

import numpy as np

from . import geometry as g

CENTRE = np.array([0.0, 12.0, -85.0])  # the middle of the skull

# length: multiplies every card; volume: how far the top stands off; sweep: where the top is combed
STYLES = {
    "short": {"length": 1.0, "volume": 1.0, "part": 30.0, "gravity": 0.12, "sweep": "side", "curl": 0.0},
    "crop": {"length": 0.55, "volume": 0.45, "part": 0.0, "gravity": 0.1, "sweep": "forward", "curl": 0.05},
    "swept": {"length": 1.35, "volume": 1.5, "part": 0.0, "gravity": 0.1, "sweep": "back", "curl": 0.0},
    "curly": {"length": 1.0, "volume": 1.6, "part": 0.0, "gravity": 0.05, "sweep": "back", "curl": 1.0},
    "bob": {"length": 2.6, "volume": 1.1, "part": 26.0, "gravity": 0.55, "sweep": "down", "curl": 0.0},
}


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


def build(verts, faces, spec, seed, density, inland):
    """Hair as strand cards, or None when the recipe asks for none. `verts`, `faces` are the head (also for collisions),
    in millimetres with the origin between the eyes; `density` says per vertex how much grows there, and `inland` how far
    inside the hairline it is."""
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
    amount = float(spec.get("density", 1.0))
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


def _pairs(faces):
    """Both directions of every open edge."""
    seen = {}
    for f in faces:
        for i in range(len(f)):
            key = tuple(sorted((f[i], f[(i + 1) % len(f)])))
            seen[key] = seen.get(key, 0) + 1
    e = np.array([k for k, n in seen.items() if n == 1])
    return np.concatenate([e, e[:, ::-1]]) if len(e) else np.zeros((0, 2), int)


def solid(verts, faces, density, spec, seed):
    """Hair as one sculpted shell with chunky locks."""
    name = spec.get("style", "short")
    if name == "bald":
        return None
    volume = {"short": 1.0, "crop": 0.55, "swept": 1.5, "curly": 1.7, "bob": 1.4}[name] * float(spec.get("volume", 1.0))
    normals = g.vertex_normals(verts, faces)
    top = g.smoothstep(40, 95, verts[:, 1])
    front = g.smoothstep(-70, -10, verts[:, 2]) * top
    locks = g.value_noise(verts / np.array([13.0, 30.0, 30.0]), seed + 90) - 0.5
    lift = (4.0 + 9.0 * top + 9.0 * front) * volume * (1 + 0.7 * locks)
    lift *= g.smoothstep(0.3, 1.0, density) * 0.85 + 0.15
    if name == "curly":
        lift += 6 * (g.value_noise(verts / 9.0, seed + 91) - 0.5)
    chosen = [f for f in faces if density[f].mean() > 0.4]
    ids = sorted({v for f in chosen for v in f})
    index = {v: i for i, v in enumerate(ids)}
    new = [[index[v] for v in f] for f in chosen]
    points = verts[ids] + normals[ids] * lift[ids][:, None]
    if name == "bob":
        low = (points[:, 1] < 20) & (points[:, 2] < -60)
        points[low, 1] -= 55 * float(spec.get("length", 1.0))
    edge = _pairs(new)
    if not len(edge):
        return None
    border = np.unique(edge[:, 0])
    # walk the hairline smooth, so it is a line and not a saw
    for _ in range(6):
        total = np.zeros_like(points)
        np.add.at(total, edge[:, 0], points[edge[:, 1]])
        count = np.maximum(np.bincount(edge[:, 0], minlength=len(points)), 1)
        points[border] += (total[border] / count[border][:, None] - points[border]) * 0.5
    under = {int(v): len(points) + i for i, v in enumerate(border)}
    points = np.vstack([points, verts[ids][border] - normals[ids][border] * 1.5])
    seen = {}
    for f in new:
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            seen.setdefault((min(a, b), max(a, b)), []).append((a, b))
    new += [[b, a, under[a], under[b]] for a, b in (e[0] for e in seen.values() if len(e) == 1)]
    return g.Part("hair", points, new, [np.zeros((len(f), 2)) for f in new])
