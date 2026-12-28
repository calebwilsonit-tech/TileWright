# SPDX-License-Identifier: GPL-3.0-or-later
"""Painting the clothes and the hands, all of it computed from where each texel sits on the body: weave, seams,
stitching, pockets, a zipper, wear and creases. Millimetres. Every painter returns albedo, normal and
occlusion-roughness-metal arrays."""

import math

import numpy as np

from . import geometry as g
from . import textures

S = lambda a, b, x: g.smoothstep(a, b, x)  # noqa: E731


def edge_distance(part, limit=80.0):
    """How far each vertex is from an open edge of its piece, walking along the mesh."""
    import heapq

    count = {}
    for f in part.faces:
        for i in range(len(f)):
            key = tuple(sorted((f[i], f[(i + 1) % len(f)])))
            count[key] = count.get(key, 0) + 1
    near = [[] for _ in part.verts]
    for a, b in count:
        d = float(np.linalg.norm(part.verts[a] - part.verts[b]))
        near[a].append((b, d))
        near[b].append((a, d))
    out = np.full(len(part.verts), limit)
    queue = []
    for (a, b), n in count.items():
        if n == 1:
            for v in (a, b):
                out[v] = 0
                queue.append((0.0, v))
    heapq.heapify(queue)
    while queue:
        d, v = heapq.heappop(queue)
        if d > out[v]:
            continue
        for other, step in near[v]:
            if d + step < out[other]:
                out[other] = d + step
                heapq.heappush(queue, (d + step, other))
    return out


class Sheet:
    """A texture being painted: one row of values per covered texel."""

    def __init__(self, parts, size, extras):
        columns = 3 + extras[0].shape[1]
        out = np.zeros((size, size, columns), dtype=np.float32)
        self.mask = np.zeros((size, size), dtype=bool)
        self.texel = np.zeros((size, size), dtype=np.float32)
        for part, extra in zip(parts, extras):
            maps, m, t = g.rasterise(part, np.concatenate([part.verts, extra], axis=1), size)
            out[m], self.texel[m] = maps[m], t[m]
            self.mask |= m
        self.size = size
        self.at = np.nonzero(self.mask)
        data = out[self.at].astype(np.float64)
        self.p, self.extra = data[:, :3], data[:, 3:]
        self.n = len(self.p)

    def noise(self, scale, seed, stretch=(1, 1, 1)):
        return g.value_noise(self.p / (np.array(stretch) * scale), seed) - 0.5

    def finish(self, rgb, rough, height, metal=None, strength=1.0):
        def image(values, background):
            values = np.asarray(values)
            out = np.full((self.size, self.size) + values.shape[1:], background, dtype=np.float32)
            out[self.at] = values
            return g.dilate(out, self.mask, 8)

        albedo = image(np.clip(rgb, 0, 1), 0.3)
        orm = np.ones((self.n, 3))
        orm[:, 0] = np.clip(self.extra[:, 0], 0, 1) * 0.75 + 0.25
        orm[:, 1] = np.clip(rough, 0.04, 1)
        orm[:, 2] = 0 if metal is None else metal
        h = np.zeros((self.size, self.size), dtype=np.float32)
        h[self.at] = height
        normal = textures.normal_from_height(h, self.texel, self.mask, strength)
        return albedo, g.dilate(normal, self.mask, 8), image(orm, 0.8)


def stitch(distance, along, offset=4.5, width=0.9, dash=4.2):
    """A row of stitches `offset` from a seam: how much thread is at each point."""
    return np.exp(-(((distance - offset) / width) ** 2)) * S(-0.55, 0.1, np.sin(2 * math.pi * along / dash))


def seam_height(distance):
    """A felled seam: a shallow furrow with the cloth puffed either side."""
    return -0.9 * np.exp(-((distance / 1.3) ** 2)) + 0.45 * np.exp(-(((np.abs(distance) - 4.5) / 2.6) ** 2))


def segment(points, a, b):
    """(distance, position along) for 2D points against the segment a-b."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    ab = b - a
    length = np.linalg.norm(ab)
    t = np.clip((points - a) @ ab / length**2, 0, 1)
    return np.linalg.norm(points - a - np.outer(t, ab), axis=1), t * length


def polyline(points, corners):
    best, along = np.full(len(points), 1e9), np.zeros(len(points))
    start = 0.0
    for a, b in zip(corners[:-1], corners[1:]):
        d, t = segment(points, a, b)
        closer = d < best
        best, along = np.where(closer, d, best), np.where(closer, start + t, along)
        start += float(np.linalg.norm(np.subtract(b, a)))
    return best, along


def jacket(part, body, colour, ao, seed, size):
    k, w = body.sk.scale, body.sk.build
    arms = {side: body.arm_coords(part.verts, side) for side in ("left", "right")}
    armness = {side: body.armness(part.verts, side) for side in ("left", "right")}
    left = armness["left"] >= armness["right"]
    arm = np.where(left, armness["left"], armness["right"])
    along = np.where(left, arms["left"][0], arms["right"][0])
    turn = np.where(left, arms["left"][2], arms["right"][2])
    sheet = Sheet([part], size, [np.stack([ao, edge_distance(part), arm, along, turn], axis=1)])
    p = sheet.p
    edge, arm, along, turn = (sheet.extra[:, i] for i in range(1, 5))
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    ax = np.abs(x)
    front = z > 10
    trunk = arm < 0.5
    base = textures.srgb(colour).astype(np.float64)

    twill = np.sin(2 * math.pi * (y * 0.8 + x * 0.55 + z * 0.55) / 2.9)
    grain = sheet.noise(1.7, seed + 1)
    patch = sheet.noise(55.0, seed + 2) + 0.55 * sheet.noise(13.0, seed + 3)
    crease = np.abs(sheet.noise(24.0, seed + 4, (1.0, 0.45, 1.0)))
    rgb = base * (1 + 0.04 * twill + 0.12 * grain + 0.09 * patch)[:, None]
    height = 0.09 * twill + 0.22 * grain + 0.5 * np.clip(0.09 - crease, 0, 1) * 8
    rgb *= (1 + 0.45 * np.clip(0.035 - crease, 0, 1) * 6)[:, None]  # waxed cloth whitens where it creases
    rough = 0.78 + 0.14 * patch + 0.08 * grain
    thread = np.zeros(sheet.n)

    def seam(distance, run, where, offsets=(4.5,)):
        nonlocal height, thread, rgb
        d = np.where(where, distance, 1e3)
        height = height + seam_height(d)
        for offset in offsets:
            thread = np.maximum(thread, stitch(np.abs(d), run, offset))
        rgb *= (1 - 0.3 * np.exp(-((d / 1.4) ** 2)))[:, None]

    around = np.arctan2(x, z + 5) * 150
    seam((arm - 0.5) * 55, y + z, (arm > 0.08) & (arm < 0.92))
    seam(z + 12, y, trunk & (ax > 100 * w) & (y < 1330 * k))
    seam(z + 14, x, trunk & (y > 1400 * k))
    seam((np.abs(turn - 0.5)) * 260, along, ~trunk & (along > 20))
    seam(y - 1345 * k, around, trunk & (z < -40))  # the back yoke
    seam(ax - 92 * w, y, trunk & front & (y < 1310 * k), (4.5,))

    # ribbed waistband and cuffs
    hem = (trunk & (y < 1000 * k)) | (~trunk & (along > (sk_length(body) - 52)))
    ribs = np.sin(2 * math.pi * np.where(trunk, around, turn * 230) / 5.2)
    height = np.where(hem, height * 0.3 + 0.9 * ribs, height)
    rgb = np.where(hem[:, None], rgb * (0.82 + 0.12 * ribs)[:, None], rgb)
    rough = np.where(hem, 0.9, rough)
    seam(y - 1000 * k, around, trunk & (y < 1030 * k))
    seam(along - (sk_length(body) - 52), turn * 230, ~trunk)

    # two chest flaps and two welted hand pockets
    q = np.stack([ax, y], axis=1)
    on_front = trunk & front
    flap = [(62, 1298), (140, 1300), (139, 1262), (101, 1250), (63, 1262), (62, 1298)]
    flap = [(a * w, b * k) for a, b in flap]
    d, t = polyline(q, flap)
    inside = on_front & (ax > 62 * w) & (ax < 140 * w) & (y < 1299 * k) & (y > 1250 * k + np.abs(ax - 101 * w) * 0.3)
    height = height + np.where(inside, 1.3, 0)
    seam(d, t, on_front, (3.6,))
    button = np.hypot(ax - 101 * w, y - 1264 * k)
    snap = on_front & (button < 6.5)
    d, t = segment(q, (146 * w, 1045 * k), (112 * w, 1160 * k))
    height = height - np.where(on_front, 1.8 * np.exp(-((d / 2.2) ** 2)) - 0.9 * np.exp(-(((d - 7) / 3.5) ** 2)), 0)
    rgb *= (1 - np.where(on_front, 0.45 * np.exp(-((d / 2.0) ** 2)), 0))[:, None]
    for offset in (5.0, 11.0):
        thread = np.maximum(thread, np.where(on_front, stitch(d, t, offset), 0))

    # the zipper down both open edges
    opening = np.interp(y, np.array([940, 1150, 1290, 1380, 1450, 1540]) * k, np.array([27, 33, 46, 64, 80, 92]) * w)
    from_edge = ax - opening
    band = on_front & (from_edge < 11) & (y < 1430 * k)
    teeth = band & (from_edge < 4.0)
    tooth = S(-0.2, 0.5, np.sin(2 * math.pi * y / 4.4))
    rgb = np.where((band & ~teeth)[:, None], rgb * 0.8, rgb)
    metal = np.zeros(sheet.n)
    metal[teeth] = tooth[teeth]
    rgb = np.where(teeth[:, None], np.where(tooth[:, None] > 0.5, np.array([0.3, 0.27, 0.21]), base * 0.4), rgb)
    height = np.where(teeth, 0.9 * tooth, height)
    rough = np.where(teeth, 0.38, rough)

    rgb = np.where(snap[:, None], np.array([0.36, 0.3, 0.2]) * (0.8 + 0.3 * S(6.5, 2, button))[:, None], rgb)
    metal[snap] = 1
    rough = np.where(snap, 0.42, rough)
    height = np.where(snap, 2.0 * S(6.5, 4.0, button), height)

    # worn pale along edges and over the shoulders and elbows
    wear = S(9, 1, edge) * S(-0.1, 0.25, sheet.noise(6.0, seed + 8))
    wear = np.maximum(wear, 0.5 * np.exp(-(((y - 1430 * k) / 45) ** 2)) * S(0.0, 0.3, sheet.noise(16.0, seed + 9)))
    wear = np.maximum(wear, 0.7 * np.exp(-(((along - sk_upper(body)) / 40) ** 2)) * ~trunk * S(-0.1, 0.3, sheet.noise(10.0, seed + 10)))
    rgb = rgb * (1 + 0.42 * wear)[:, None]

    rgb = np.where((thread > 0.3)[:, None] & ~teeth[:, None], base * 1.55 + 0.05, rgb)
    height = height + 0.55 * thread
    return sheet.finish(rgb, rough, height, metal, 1.25)


def sk_length(body):
    from . import skeleton as sk

    return (sk.UPPER_ARM + sk.FOREARM) * body.sk.scale


def sk_upper(body):
    from . import skeleton as sk

    return sk.UPPER_ARM * body.sk.scale


def shirt(part, body, colour, ao, seed, size):
    k = body.sk.scale
    sheet = Sheet([part], size, [np.stack([ao, edge_distance(part)], axis=1)])
    p, edge = sheet.p, sheet.extra[:, 1]
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    base = textures.srgb(colour).astype(np.float64)
    knit = np.sin(2 * math.pi * x / 2.4) * (0.6 + 0.4 * np.sin(2 * math.pi * y / 1.9))
    heather = sheet.noise(1.6, seed + 11, (1.0, 2.4, 1.0))
    rgb = base * (1 + 0.03 * knit + 0.26 * heather + 0.06 * sheet.noise(30.0, seed + 12))[:, None]
    height = 0.12 * knit + 0.2 * heather
    # the ribbed crew neck: a band following the neckline
    radial = np.hypot(x, (z + 8) * 1.05)
    collar = (radial < 81) & (y > 1420 * k)
    ribs = np.sin(2 * math.pi * np.arctan2(x, z + 8) * 75 / 3.4)
    height = np.where(collar, 0.7 * ribs + 0.6, height)
    rgb = np.where(collar[:, None], rgb * (0.86 + 0.09 * ribs)[:, None], rgb)
    for offset in (84.5, 88.0):
        height = height - np.where(y > 1400 * k, 0.5 * np.exp(-(((radial - offset) / 0.9) ** 2)), 0)
    return sheet.finish(rgb, np.full(sheet.n, 0.92), height, strength=1.0)


def collar(part, body, colour, ao, seed, size):
    sheet = Sheet([part], size, [np.stack([ao, edge_distance(part)], axis=1)])
    p, edge = sheet.p, sheet.extra[:, 1]
    base = textures.srgb(colour).astype(np.float64) * 0.82
    turn = np.arctan2(p[:, 0], p[:, 2] + 8) * 90
    cord = np.sin(2 * math.pi * turn / 3.6)
    patch = sheet.noise(14.0, seed + 13) + 0.5 * sheet.noise(2.0, seed + 14)
    rgb = base * (1 + 0.12 * cord + 0.2 * patch)[:, None]
    thread = stitch(edge, turn, 5.0)
    rgb = np.where((thread > 0.3)[:, None], base * 1.5 + 0.04, rgb)
    return sheet.finish(rgb, np.full(sheet.n, 0.85), 0.5 * cord + 0.3 * patch + 0.4 * thread)


def jeans(part, body, colour, ao, seed, size):
    k, w = body.sk.scale, body.sk.build
    sheet = Sheet([part], size, [np.stack([ao, edge_distance(part)], axis=1)])
    p, edge = sheet.p, sheet.extra[:, 1]
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    ax = np.abs(x)
    base = textures.srgb(colour).astype(np.float64)
    centre = 89 * w
    lateral = (ax - centre)

    twill = np.sin(2 * math.pi * (y + np.abs(lateral) * 0.9 + z * 0.4) / 2.7)
    slub = sheet.noise(1.6, seed + 15, (6.0, 1.0, 6.0))  # weft threads of uneven thickness
    fade = sheet.noise(70.0, seed + 16) + 0.5 * sheet.noise(20.0, seed + 17)
    rgb = base * (1 + 0.07 * twill + 0.14 * slub + 0.2 * fade)[:, None]
    height = 0.16 * twill + 0.15 * slub
    pale = np.array([0.46, 0.56, 0.69])

    front = z > 0
    wear = np.zeros(sheet.n)
    wear += np.where(front, 0.55 * np.exp(-(((lateral) / 55) ** 2) - (((y - 735 * k) / 135) ** 2)), 0)  # thighs
    wear += np.where(front, 0.45 * np.exp(-((lateral / 40) ** 2) - (((y - 515 * k) / 55) ** 2)), 0)  # knees
    wear += np.where(~front, 0.35 * np.exp(-((lateral / 55) ** 2) - (((y - 880 * k) / 60) ** 2)), 0)  # seat
    # whiskers fanning out from the crotch
    q = np.stack([ax, y], axis=1)
    for i, (a, b) in enumerate((((26, 902), (112, 924)), ((30, 880), (100, 884)), ((34, 862), (84, 848)))):
        d, t = segment(q, (a[0] * w, a[1] * k), (b[0] * w, b[1] * k))
        line = np.where(front, np.exp(-((d / 3.2) ** 2)) * np.sin(math.pi * np.clip(t / 90, 0, 1)), 0)
        wear += 0.55 * line
        height -= 0.6 * line
    wear *= np.clip(1 + 0.7 * slub + 0.5 * sheet.noise(14.0, seed + 18), 0, 2)
    rgb += (pale - rgb) * np.clip(wear, 0, 0.75)[:, None]
    thread = np.zeros(sheet.n)

    def seam(distance, run, where, offsets):
        nonlocal height, thread, rgb
        d = np.where(where, distance, 1e3)
        height = height + seam_height(d) * 1.3
        for offset in offsets:
            thread = np.maximum(thread, stitch(np.abs(d), run, offset, 0.85, 4.6))
        rgb *= (1 - 0.25 * np.exp(-((d / 1.5) ** 2)))[:, None]
        # seams fade where the folded cloth takes the wear
        rgb += (pale - rgb) * (0.22 * np.exp(-(((np.abs(d) - 7) / 3.0) ** 2)) * S(-0.1, 0.3, sheet.noise(7.0, seed + 19)))[:, None]

    outer = lateral > 20
    inner = lateral < -20
    seam(z + 6, y, outer & (y < 990 * k), (3.5,))
    seam(z + 4, y, inner & (y < 840 * k), (3.5, 8.0))
    seam(np.where(x > -3, x, 1e3), y + z, y > 800 * k, (5.0,))  # front and back rise
    seam(y - 972 * k, x + z, y > 950 * k, (3.5,))
    seam(y - 130 * k, np.arctan2(lateral, z) * 52, y < 160 * k, (3.5,))

    d, t = polyline(q, [(62 * w, 968 * k), (75 * w, 928 * k), (105 * w, 903 * k), (152 * w, 895 * k)])
    seam(d, t, front, (3.0, 7.0))
    pocket = [(38, 938), (138, 946), (132, 858), (88, 828), (44, 850), (38, 938)]
    d, t = polyline(q, [(a * w, b * k) for a, b in pocket])
    seam(d, t, ~front, (3.0, 6.8))
    d, t = polyline(q, [(26 * w, 966 * k), (27 * w, 900 * k), (20 * w, 874 * k), (3 * w, 862 * k)])
    seam(np.where(x > 0, d, 1e3), t, front, (1.6, 6.0))
    for px, py in ((62, 965), (150, 896)):
        rivet = np.hypot(ax - px * w, y - py * k)
        dot = front & (rivet < 4.5)
        rgb = np.where(dot[:, None], np.array([0.55, 0.36, 0.2]), rgb)
        height = np.where(dot, 1.6 * S(4.5, 2.5, rivet), height)

    metal = np.zeros(sheet.n)
    rgb = np.where((thread > 0.3)[:, None], np.array([0.66, 0.44, 0.19]), rgb)
    height = height + 0.6 * thread
    return sheet.finish(rgb, 0.82 + 0.12 * slub, height, metal, 1.25)


def belt(part, body, colour, ao, seed, size):
    k = body.sk.scale
    sheet = Sheet([part], size, [np.stack([ao, part.metal], axis=1)])
    p, metal = sheet.p, sheet.extra[:, 1] > 0.5
    base = textures.srgb(colour).astype(np.float64)
    pebble = g.cells(p / 2.1, seed + 20)
    patch = sheet.noise(25.0, seed + 21) + 0.4 * sheet.noise(4.0, seed + 22)
    rgb = base * (1 + 0.35 * patch - 0.2 * S(0.55, 0.9, pebble))[:, None]
    height = -0.35 * pebble
    around = np.arctan2(p[:, 0], p[:, 2] + 5) * 140
    thread = np.zeros(sheet.n)
    for line in (975, 1003):
        d = np.abs(p[:, 1] - line * k)
        height -= 0.5 * np.exp(-((d / 1.0) ** 2))
        thread = np.maximum(thread, stitch(d, around, 0.0, 0.8, 4.0))
    rgb = np.where((thread > 0.35)[:, None], base * 1.7 + 0.08, rgb)
    steel = np.array([0.62, 0.59, 0.53]) * (1 + 0.25 * sheet.noise(6.0, seed + 23))[:, None]
    rgb = np.where(metal[:, None], steel, rgb)
    rough = np.where(metal, 0.34 + 0.2 * sheet.noise(3.0, seed + 24), 0.55 + 0.2 * patch)
    return sheet.finish(rgb, rough, np.where(metal, 0.0, height + 0.5 * thread), metal.astype(float))


def boots(parts, laces, body, colour, ao, seed, size):
    """Both boots and their laces on one sheet."""
    everything = parts + laces
    extras = []
    for part, shade in zip(everything, ao):
        lace = part.name.startswith("laces")
        rel = part.verts - (getattr(part, "centre", np.zeros(3)))
        extras.append(np.stack([shade, rel[:, 0], rel[:, 2], np.full(len(part.verts), 1.0 if lace else 0.0)], axis=1))
    sheet = Sheet(everything, size, extras)
    p = sheet.p
    rx, rz, lace = sheet.extra[:, 1], sheet.extra[:, 2], sheet.extra[:, 3] > 0.5
    y = p[:, 1]
    base = textures.srgb(colour).astype(np.float64)

    pebble = g.cells(p / 2.6, seed + 25)
    patch = sheet.noise(34.0, seed + 26) + 0.55 * sheet.noise(9.0, seed + 27)
    rgb = base * (1 + 0.34 * patch - 0.16 * S(0.55, 0.9, pebble))[:, None]
    height = -0.4 * pebble
    rough = 0.5 + 0.28 * patch
    scuff = (S(115, 185, rz) + S(-40, -72, rz)) * S(75, 30, y) * S(-0.05, 0.3, sheet.noise(5.0, seed + 28))
    rgb += (base * 1.9 - rgb) * np.clip(scuff, 0, 0.6)[:, None]
    rough = rough + 0.25 * np.clip(scuff, 0, 1)
    # creases where the toes bend
    bend = np.exp(-(((rz - 92) / 26) ** 2)) * S(30, 55, y)
    waves = np.sin(2 * math.pi * (rz + 7 * sheet.noise(14.0, seed + 29)) / 13)
    height += 1.1 * bend * waves
    rgb *= (1 - 0.18 * bend * np.clip(-waves, 0, 1))[:, None]
    thread = np.zeros(sheet.n)
    around = np.arctan2(rx, rz - 40) * 90

    def seam(distance, run, where, offsets=(3.0,)):
        nonlocal height, thread, rgb
        d = np.where(where, distance, 1e3)
        height = height - 0.8 * np.exp(-((d / 1.0) ** 2))
        for offset in offsets:
            thread = np.maximum(thread, stitch(np.abs(d), run, offset, 0.8, 4.2))
        rgb *= (1 - 0.35 * np.exp(-((d / 1.2) ** 2)))[:, None]

    seam(rz - 128 - rx * rx / 120, rx, y > 34, (3.0, 6.5))  # toe cap
    seam(rz + 30 - (y - 40) * 0.25, y, (y > 34) & (y < 130), (3.0, 6.5))  # heel counter
    seam(y - 150, around, y > 130, (4.0,))
    seam(np.abs(rx) - 24, y + rz, (y > 70) & (rz > -10) & (rz < 110), (3.0,))  # eyelet facings
    for i in range(6):
        t = i / 5
        ey, ez = 148 - 72 * t, 4 + 92 * t
        d = np.sqrt((np.abs(rx) - 19) ** 2 + (((y - ey) * 0.75 - (rz - ez) * 0.0) ** 2) + ((rz - ez - (148 - 72 * t - y) * 0.0) ** 2) * 0.25)
        eye = (d < 4.6) & ~lace
        rgb = np.where(eye[:, None], np.where((d < 2.0)[:, None], base * 0.2, np.array([0.45, 0.38, 0.24])), rgb)
        height = np.where(eye, 1.2 * S(4.6, 3.0, d) * S(1.4, 2.6, d), height)

    metal = np.zeros(sheet.n)
    rgb = np.where((thread > 0.3)[:, None], np.array([0.62, 0.48, 0.28]), rgb)
    height += 0.55 * thread

    # sole: black rubber with a welt above it
    rocker = 9 * S(110, 196, rz)
    sole = (y < 27 + rocker * 0.7) & ~lace
    welt = (np.abs(y - (29 + rocker * 0.7)) < 3.2) & ~lace
    grit = sheet.noise(1.5, seed + 30)
    rgb = np.where(sole[:, None], np.array([0.075, 0.068, 0.062]) * (1 + 0.6 * grit + 0.5 * patch)[:, None], rgb)
    rough = np.where(sole, 0.82, rough)
    height = np.where(sole, 0.3 * grit - np.where(y < 14, 1.6 * S(0.2, 0.8, np.sin(2 * math.pi * rz / 17)), 0), height)
    dash = S(-0.4, 0.2, np.sin(2 * math.pi * around / 5.0))
    rgb = np.where(welt[:, None], np.where(dash[:, None] > 0.5, np.array([0.6, 0.47, 0.25]), base * 0.6), rgb)
    height = np.where(welt, 1.0 * dash, height)

    weave = np.sin(2 * math.pi * (p[:, 0] + p[:, 1] + p[:, 2]) / 2.2)
    rgb = np.where(lace[:, None], np.array([0.11, 0.08, 0.06]) * (1 + 0.25 * weave)[:, None], rgb)
    height = np.where(lace, 0.3 * weave, height)
    rough = np.where(lace, 0.8, rough)
    return sheet.finish(rgb, rough, height, metal, 1.2)


def hands(parts, body, skin, ao, seed, size):
    """Skin for both hands: knuckle and palm creases, warmer knuckles and fingertips, nails and faint veins."""
    from . import skeleton as sk

    tone = textures.srgb(skin.get("tone", "#bd8b72")).astype(np.float64)
    extras = []
    for part, shade in zip(parts, ao):
        normals = g.vertex_normals(part.verts, part.faces)
        back = -(normals @ body.sk.arm[part.side]["n"])
        extras.append(np.concatenate([shade[:, None], part.local, back[:, None]], axis=1))
    sheet = Sheet(parts, size, extras)
    local, back = sheet.extra[:, 1:4], sheet.extra[:, 4]
    u, t, n = local[:, 0], local[:, 1], local[:, 2]
    p = sheet.p

    rgb = np.tile(tone, (sheet.n, 1))
    red_patch = sheet.noise(7.0, seed + 1) + 0.6 * sheet.noise(2.6, seed + 2)
    rgb *= 1 + red_patch[:, None] * np.array([0.02, -0.07, -0.055])
    rgb *= 1 + (sheet.noise(24.0, seed + 4) + 0.4 * sheet.noise(1.8, seed + 6))[:, None] * 0.11
    height = 0.11 * (g.cells(p / 1.5, seed + 31) - 0.5) + 0.12 * sheet.noise(0.9, seed + 32)
    rough = 0.52 + 0.1 * sheet.noise(4.0, seed + 33)
    red = np.zeros(sheet.n)
    palm = S(0.25, -0.35, back)
    rgb *= 1 + palm[:, None] * np.array([0.03, -0.01, 0.0])

    def joints():
        for finger, (knuckle, lengths, spread, radius) in sk.FINGERS.items():
            joint = np.array(knuckle, float)
            direction = sk._unit((1.0, spread, 0.0))
            points = [joint]
            for i, length in enumerate(lengths):
                joint = joint + sk._unit(direction + (0, 0, 0.09 * (i + 1))) * length
                points.append(joint)
            yield points, radius
        base, lengths, directions, radius = sk.THUMB
        joint = np.array(base, float)
        points = [joint]
        for length, direction in zip(lengths, directions):
            joint = joint + sk._unit(direction) * length
            points.append(joint)
        yield points[1:], radius * 0.82

    for points, radius in joints():
        for i, joint in enumerate(points[:-1]):
            d = local - joint
            axis = sk._unit(points[i + 1] - points[i])
            along = d @ axis
            wide = np.linalg.norm(d - np.outer(along, axis), axis=1) < radius * 1.5
            where = wide & (np.abs(along) < radius * 1.6)
            knuckle = np.where(where, np.exp(-((along / (radius * 0.75)) ** 2)) * S(0.0, 0.6, back), 0)
            red += knuckle * (0.7 if i else 0.55)
            wave = along + 1.3 * sheet.noise(4.0, seed + 34) * 2
            for offset in (-2.6, 0.0, 2.8):
                line = knuckle * np.exp(-(((wave - offset) / 0.55) ** 2))
                height -= 0.45 * line
                rgb *= (1 - 0.1 * line)[:, None]
            crease = np.where(where, S(0.0, -0.5, back), 0)
            for offset in (-1.4, 1.6):
                line = crease * np.exp(-(((wave - offset) / 0.7) ** 2))
                height -= 0.6 * line
                rgb *= (1 - 0.13 * line)[:, None]
        # the nail, on the back of the last bone
        start, end = points[-2], points[-1]
        axis = sk._unit(end - start)
        side = sk._unit(np.cross(axis, (0.0, 0.0, 1.0)))
        d = local - (start + (end - start) * 0.68)
        along, across = d @ axis, d @ side
        shape = (along / 8.4) ** 2 + (across / (radius * 0.66)) ** 2
        near = (np.abs(along) < 14) & (np.abs(across) < radius) & (np.linalg.norm(d, axis=1) < radius * 1.7) & (back > 0.25)
        nail = np.where(near, S(1.15, 0.85, shape), 0)
        nail_rgb = tone * np.array([1.03, 0.95, 0.95])
        tipside = S(4.6, 6.4, along)[:, None]
        nail_rgb = nail_rgb * (1 - tipside) + np.array([0.82, 0.74, 0.66]) * tipside
        rgb += (nail_rgb - rgb) * nail[:, None]
        rgb *= (1 - 0.18 * np.where(near, np.exp(-(((shape - 1.15) / 0.22) ** 2)), 0))[:, None]
        rough = rough * (1 - nail) + 0.4 * nail
        height = height * (1 - nail) + nail * (0.7 - 0.35 * shape) - np.where(near, 0.5 * np.exp(-(((shape - 1.15) / 0.2) ** 2)), 0)
        tip = np.linalg.norm(local - end, axis=1)
        red += 0.3 * np.exp(-((tip / 11) ** 2))

    # the lines of the palm
    q = np.stack([u, t], axis=1)
    for corners in (((78, -42), (70, -14), (76, 14), (88, 24)), ((30, 36), (58, 16), (64, -10), (60, -34)), ((28, 26), (46, 4), (48, -26))):
        d, _ = polyline(q, corners)
        line = np.exp(-((d / 0.9) ** 2)) * palm * (u < 100)
        height -= 0.7 * line
        rgb *= (1 - 0.14 * line)[:, None]
    red += palm * 0.3 * (np.exp(-(((u - 40) / 32) ** 2 + ((t - 26) / 18) ** 2)) + np.exp(-(((u - 45) / 40) ** 2 + ((t + 28) / 14) ** 2)))
    rgb *= 1 + np.clip(red, 0, 1.2)[:, None] * np.array([0.015, -0.1, -0.08])
    # veins across the back of the hand, and a little hair on it
    on_back = S(0.3, 0.8, back) * S(-10, 15, u) * S(92, 70, u)
    vein = np.exp(-((np.sin((t + 9 * sheet.noise(30.0, seed + 35) * 2) / 7.5) / 0.22) ** 2)) * on_back
    rgb *= 1 - vein[:, None] * np.array([0.05, 0.015, -0.01])
    height += 0.5 * vein
    return sheet.finish(rgb, rough, height, None, 1.1)
