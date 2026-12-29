# SPDX-License-Identifier: GPL-3.0-or-later
"""Painting a garment: weave, seams, stitches, pockets, wear. Everything is worked out from where a texel lay on the body before the cloth fell, so
that a seam follows every fold. Millimetres."""

import numpy as np

from character import geometry as g
from character import sdf, textures
from character.cloth import polyline, seam_height, segment, stitch

S = g.smoothstep
TAU = 2 * np.pi


class Dye:
    """What is being painted: one value per covered texel. `edge`: how far it is to each opening, by name."""

    def __init__(self, tailor, part, columns, size, seed, style):
        names = list(columns)
        self.style, self.plain = style, not style.real
        self.line = 0.0 if style.kind == "facets" else max(1.1, 0.55 * style.outline * tailor.figure.unit) if self.plain else 0.0
        data, self.mask, texel = g.rasterise(part, np.column_stack([columns[n] for n in names]), size)
        self.size, self.texel, self.at, self.seed, self.tailor = size, texel, np.nonzero(self.mask), seed, tailor
        rows = data[self.at].astype(float)
        self.p = rows[:, :3]
        self.x, self.y, self.z = self.p.T
        self.more = {n: rows[:, i] for i, n in enumerate(names[1:], 3)}
        self.edge = {n[5:]: v for n, v in self.more.items() if n.startswith("edge:")}
        self.n = len(rows)
        self.dot = float(np.median(texel[self.at]))  # millimetres a texel covers: what is finer than two of them only shimmers
        self.height, self.rough, self.metal, self.thread = (np.full(self.n, v) for v in (0.0, 0.85, 0.0, 0.0))
        self.rgb = np.zeros((self.n, 3))
        self.drawn = np.zeros(self.n)  # ink, on a garment that is drawn

    def noise(self, scale, k, stretch=(1, 1, 1)):
        if self.plain:
            return np.zeros(self.n)
        return g.value_noise(self.p / (np.array(stretch) * scale), self.seed * 31 + k) - 0.5

    def fine(self, wave):
        """How much of a pattern this fine the picture can hold."""
        return 0.0 if self.plain else float(np.clip((wave / self.dot - 2.0) / 1.5, 0, 1))

    def ink(self, distance, where=True, much=1.0, wide=1.0):
        if self.line:
            half = max(self.line * wide, self.dot) / 2
            self.drawn = np.maximum(self.drawn, np.where(where, much * S(half + 0.6 * self.dot, half - 0.6 * self.dot, np.abs(distance)), 0))

    def stitched(self, distance, run, offset, dash=4.6, width=1.0, where=True):
        """A row of stitches beside a line; on a drawn garment a thin line."""
        if self.plain:
            return self.ink(distance - offset, where, 0.55, 0.6)
        row = stitch(distance, run, offset, max(width, self.dot * 0.75), max(dash, self.dot * 4))
        self.thread = np.maximum(self.thread, np.where(where, row, 0))

    def seam(self, distance, run, where=True, offsets=(4.0,), depth=1.0, dark=0.28, dash=4.6, width=1.0):
        d = np.where(where, distance, 1e3)
        if self.plain:
            return self.ink(d, True, min(1.0, 0.45 + 0.4 * depth))
        pucker = 1 + 0.7 * np.sin(run / 5.5 + 3 * self.noise(16.0, 90) * 4) * np.exp(-((np.abs(d) / 9.0) ** 2))
        self.height += depth * seam_height(d) * pucker
        wide = max(width, self.dot * 0.75)
        for o in offsets:
            self.thread = np.maximum(self.thread, stitch(np.abs(d), run, o, wide, max(dash, self.dot * 4)) * min(1, width / wide + 0.25))
        self.rgb *= (1 - dark * np.exp(-((d / max(1.4, self.dot)) ** 2)))[:, None]

    def sew(self, colour, relief=0.5):
        if self.plain:
            return
        t = np.clip(self.thread * 1.3 - 0.15, 0, 1)
        self.rgb += (np.asarray(colour, float) - self.rgb) * t[:, None]
        self.height += relief * self.thread

    def mix(self, colour, much):
        self.rgb += (np.asarray(colour, float) - self.rgb) * np.clip(much, 0, 1)[:, None]

    def done(self, strength=1.0):
        """(colour, normal, occlusion-roughness-metal), row 0 at the bottom; a drawn garment has only its colour."""
        def image(values):
            # a face smaller than a dot has none of its own: it finds plain cloth there
            out = np.full((self.size, self.size) + np.shape(values)[1:], np.median(values, 0), np.float32)
            out[self.at] = values
            return g.dilate(out, self.mask, 10)

        ao = np.clip(self.more["ao"], 0, 1)
        if self.plain:
            c = self.rgb.copy()
            for i, q in enumerate(self.style.passes):
                size, much = float(q.get("size", 10)) * 2.2, float(q.get("amount", 0.1))
                stretch = {"brush": (0.3, 3.0, 0.3), "wash": (3.0, 3.0, 3.0)}.get(q.get("kind"), (0.4, 0.4, 0.4))
                c *= (1 + 1.4 * much * (g.value_noise(self.p / (np.array(stretch) * size), self.seed * 17 + i) - 0.5))[:, None]
            ink = np.array([int(self.style.ink[i : i + 2], 16) / 255 for i in (1, 3, 5)])
            c += (ink - c) * (self.drawn * 0.9)[:, None]
            c *= (1 - 0.22 * S(0.75, 0.25, ao))[:, None] if self.style.kind != "facets" else 1
            return image(np.clip(c, 0, 1)), None, None
        h = np.zeros((self.size, self.size), np.float32)
        h[self.at] = self.height
        orm = np.stack([0.2 + 0.8 * ao, np.clip(self.rough, 0.05, 1), np.clip(self.metal, 0, 1)], 1)
        colour = np.clip(self.rgb * (0.82 + 0.18 * ao)[:, None], 0, 1)
        return image(colour), g.dilate(textures.normal_from_height(h, self.texel, self.mask, strength), self.mask, 10), image(orm)

    # --- where things are

    def round(self):
        """Along the outline of the trunk from the middle of the front, in mm; and round an arm."""
        return np.arctan2(self.x, self.z - self.tailor.neck[2] + 5) * 150


def armhole(t, p):
    """How far past the seam between trunk and sleeve a point is: below nought on the trunk."""
    out = np.full(len(p), -1e3)
    for s, x in t.figure.sides.items():
        limb = t.arm[s]
        u = limb.at(0.1)[1]
        turn = np.arctan2(-u[1], u[0] * x) - np.radians(28)  # the seam stands steeper than the sleeve is cut
        n = np.array([np.cos(turn) * x, -np.sin(turn), 0])
        d = np.full(len(p), np.inf)  # from the arm, bent as it is, and its line on past both ends
        last = len(limb.points) - 2
        for i in range(last + 1):
            a, v = limb.points[i], limb.points[i + 1] - limb.points[i]
            k = np.clip((p - a) @ v / (v @ v), -np.inf if i == 0 else 0, np.inf if i == last else 1)
            d = np.minimum(d, np.linalg.norm(p - a - k[:, None] * v, axis=1))
        out = np.maximum(out, np.where(p[:, 0] * x > 0, sdf.smin((p - limb.points[0] - 6 * n) @ n, t.thick[s] + 42 - d, 30.0), -1e3))
    return out


def jersey(d, colour):
    base = textures.srgb(colour).astype(float)
    run = d.round()
    knit = np.sin(TAU * run / 1.9) * d.fine(1.9)
    heather = d.noise(1.5, 1, (1, 3.0, 1)) * d.fine(2.5) + 0.5 * d.noise(4.0, 2, (1, 2.5, 1))
    big = d.noise(90.0, 3) + 0.5 * d.noise(28.0, 4)
    d.rgb = base * (1 + 0.03 * knit + 0.10 * heather + 0.07 * big)[:, None]
    d.height = 0.10 * knit + 0.12 * heather
    d.rough = 0.9 + 0.05 * heather
    return base


def tee(d, colour):
    base = jersey(d, colour)
    t, x = d.tailor, d.x
    around = d.round()
    neck, hem = d.edge["neck"], d.edge["hem"]
    cuff = np.minimum(d.edge["leftCuff"], d.edge["rightCuff"])
    # the neck: a ribbed band sewn on, twin stitched below
    band = neck < 17
    turn = np.arctan2(x, d.z - t.neck[2]) * 95
    ribs = np.sin(TAU * turn / 3.0) * d.fine(3.0)
    d.height = np.where(band, 0.55 * ribs + 1.3 * S(17.5, 15.0, neck), d.height)
    d.rgb = np.where(band[:, None], base * (0.94 + 0.05 * ribs)[:, None] * (0.86 if d.plain else 1), d.rgb)
    d.seam(neck - 17, turn, True, (3.0,), 0.9, dash=3.8)
    # shoulder, armhole and side seams
    hole = armhole(t, d.p)
    d.seam(d.z - t.neck[2] + 14, x, (d.y > t.shoulder - 55) & (hole < 0) & (neck > 17), (), 0.7)
    d.seam(hole, d.y + d.z, True, (3.2,), 0.9)
    d.seam((d.z - t.neck[2] + 4), d.y, (d.y < t.shoulder - 150) & (hole < -6), (), 0.6)
    # turned-up hems, stitched twice
    for e, run in ((hem, around), (cuff, d.z + d.x)):
        d.height += 0.5 * S(21, 19, e)
        d.stitched(e, run, 17.0, 4.0, 0.9)
        if not d.plain:
            d.stitched(e, run + 2, 12.5, 4.0, 0.9)
        d.height -= 0.35 * np.exp(-(((e - 14.7) / 3.6) ** 2)) * (1 + 0.8 * np.sin(run / 6.0 + 9 * d.noise(20.0, 9)))
    d.sew(base * 0.9 + 0.03, 0.25)
    d.rgb *= (1 + 0.10 * S(3, 0, np.minimum(np.minimum(neck, hem), cuff)))[:, None]


def denim(d, colour, worn=0.55):
    if d.plain:
        worn = -0.27  # wear is a thing of photographs
    t = d.tailor
    base = textures.srgb(colour).astype(float)
    side = np.where(d.x > 0, 1.0, -1.0)
    legs = {s: t.leg[s].points for s in t.leg}
    mid = np.where(d.x > 0, np.interp(d.y, legs["left"][::-1, 1], legs["left"][::-1, 0]), -np.interp(d.y, legs["right"][::-1, 1], legs["right"][::-1, 0]))
    ax = np.abs(d.x)
    lateral = ax - mid
    k = t.scale
    waist, crotch = t.waist, t.crotch
    knee = t.at["leftLowerLeg"][1]
    axis_z = np.interp(d.y, legs["left"][::-1, 1], legs["left"][::-1, 2])
    front = d.z > np.where(d.y > crotch, t.neck[2] - 28, axis_z)
    run = np.arctan2(lateral, d.z - axis_z) * 80
    twill = np.sin(TAU * (d.y + run * 0.9) / 2.8) * d.fine(2.8)
    slub = d.noise(1.6, 1, (6.0, 1.0, 6.0)) * d.fine(3.0) + 0.6 * d.noise(3.5, 2, (1.0, 9.0, 1.0))
    big = d.noise(80.0, 3) + 0.5 * d.noise(24.0, 4)
    d.rgb = base * (1 + 0.06 * twill + 0.13 * slub + 0.11 * big)[:, None]
    d.height = 0.14 * twill + 0.13 * slub
    d.rough = 0.84 + 0.08 * slub
    # creases: behind the knee, where the leg stands on the shoe, and pulled out from the crotch
    e = np.minimum(d.edge["leftCuff"], d.edge["rightCuff"])
    low_ = np.exp(-(((e - 48) / 40) ** 2)) * (t.low < t.floor + 200)
    behind = np.exp(-(((d.y - knee) / (62 * k)) ** 2)) * np.where(front, 0.30, 1.0)
    pull = np.exp(-(((d.y - crotch + 12 * k) / (52 * k)) ** 2)) * np.where(front, 0.8, 0.55) * S(8, 40, ax)
    ridge = lambda n: S(0.02, 0.30, n) - 0.5 * S(0.05, -0.25, n)  # noqa: E731
    turn = np.stack([lateral / 3.0, d.y + 0.35 * lateral * S(-30, 40, d.z - axis_z), (d.z - axis_z) / 3.0 + side * 900], 1)
    rings = ridge(g.value_noise(turn / 17.0, d.seed * 31 + 40) - 0.5)
    fan = ridge(g.value_noise(np.stack([ax / 3.2, d.y - 0.32 * ax, side * 900 + d.z / 5], 1) / 15.0, d.seed * 31 + 41) - 0.5)
    crease = 0.0 if d.plain else rings * np.maximum(low_, 0.8 * behind) + fan * pull * 0.8
    d.height += 6.0 * crease
    d.rgb *= (1 + 0.16 * crease)[:, None] if not d.plain else 1
    # worn denim shows its white threads: paler, and in its own colour, not bluer than it is
    own = base / max(float(base.max()), 1e-3)
    pale = np.clip(base * 0.35 + (0.32 + 0.24 * own) * 0.98, 0, 1)
    wear = np.where(front, 0.34 * np.exp(-((lateral / 48) ** 2) - (((d.y - (knee + 205 * k)) / (125 * k)) ** 2)) + 0.22 * np.exp(-((lateral / 40) ** 2) - (((d.y - knee) / (60 * k)) ** 2)), 0.16 * np.exp(-((lateral / 52) ** 2) - (((d.y - crotch - 55 * k) / (70 * k)) ** 2)))
    q = np.stack([ax, d.y], 1)
    for a, b in (((22, 38), (122, 62)), ((26, 18), (112, 24)), ((30, -4), (100, -16)), ((40, -30), (96, -52))):  # whiskers from the crotch
        s, u = segment(q, (a[0], crotch + 45 * k + a[1] * k), (b[0], crotch + 45 * k + b[1] * k))
        line = np.where(front, np.exp(-((s / 4.5) ** 2)) * np.sin(np.pi * np.clip(u / 95, 0, 1)), 0)
        wear += 0.20 * line
    for up in (18, 0, -20):  # honeycombs behind the knee
        wear += np.where(front, 0, 0.12 * np.exp(-(((d.y - knee - up * k - 6 * np.sin(run / 17)) / 4.0) ** 2) - (lateral / 38) ** 2))
    wear *= np.clip(1 + 0.45 * slub + 0.25 * d.noise(34.0, 5), 0, 2) * (0.35 + 1.3 * worn)
    d.mix(pale, np.clip(wear, 0, 0.72))
    puff = lambda s: np.exp(-(((np.abs(s) - 6) / 3.2) ** 2)) * S(-0.12, 0.3, d.noise(7.0, 6))  # noqa: E731

    def seam(s, u, where, offsets, depth=1.5):
        d.seam(s, u, where, offsets, depth, 0.3)
        d.mix(pale, np.where(where, 0.38 * worn * puff(s), 0))  # folded cloth takes the wear

    band = waist - 40 * k
    low = d.y < band
    seam(d.z - axis_z + 4, d.y, (lateral > 18) & low & (d.y < crotch + 60), (3.5,))
    seam(d.z - (t.neck[2] - 24), d.y, (ax > 90) & low & (d.y >= crotch + 60), (3.5,))
    seam(d.z - axis_z - 2, d.y, (lateral < -18) & (d.y < crotch - 10), (3.2, 8.0))
    seam(np.where(front, d.x + 2, d.x), d.y + d.z, low & (d.y > crotch - 40), (3.2, 7.4))
    # the yoke behind, the pockets, the fly
    seam(d.y - (band - 42 * k - 0.16 * (130 - ax)), d.x, ~front & low & (d.y > crotch), (3.0, 7.0))
    level = (d.y > crotch + 60) & (d.y < waist)
    hip = float(np.percentile(ax[level], 98)) if level.any() else 165.0
    deep = float(np.percentile((d.z - t.neck[2] + 24)[level], 98)) if level.any() else 110.0
    bent = hip * np.arctan2(ax / hip, np.maximum(d.z - t.neck[2] + 24, 0) / max(deep, 1.0))  # round the hip, or a line would smear where the cloth turns away
    s, u = polyline(np.stack([bent, d.y], 1), [(70, band), (86, band - 44 * k), (124, band - 68 * k), (1.62 * hip, band - 76 * k)])
    seam(s, u, front & low, (3.0, 7.4), 1.8)
    inside = front & low & (d.y > band - 66 * k) & (bent > 90) & (s > 1)
    d.height += np.where(inside, -0.7, 0)
    top = band - 78 * k
    pocket = [(34, top), (122, top + 6 * k), (118, top - 96 * k), (77, top - 124 * k), (38, top - 100 * k), (34, top)]
    s, u = polyline(q, pocket)
    in_x, in_y = (ax > 34) & (ax < 121), (d.y < top + 4 * k) & (d.y > top - 100 * k - 24 * k * (1 - np.abs(ax - 77) / 43))
    d.height += np.where(~front & in_x & in_y, 1.6, 0)
    seam(s, u, ~front, (3.0, 7.0), 1.8)
    s, u = polyline(q, [(40, top - 34 * k), (77, top - 52 * k), (118, top - 30 * k)])
    d.stitched(s, u, 0.0, where=~front & in_x & in_y)
    s, u = polyline(np.stack([d.x, d.y], 1), [(34, band), (34, band - 95 * k), (24, band - 122 * k), (2, band - 138 * k)])
    d.stitched(s, u, 0.0, where=front & low)
    d.stitched(s, u, 5.0, where=front & low)
    d.height += np.where(front & low & (d.x > 0) & (d.x < 34) & (d.y > band - 120 * k), 0.7, 0)
    # the waistband, and the hems below
    around = np.arctan2(d.x, d.z - t.neck[2] + 28) * 140
    d.height += 1.4 * S(band - 0.8, band + 0.8, d.y)
    seam(d.y - band, around, True, (3.2,), 1.2)
    d.stitched(waist - d.y, around, 4.0)
    e = np.minimum(d.edge["leftCuff"], d.edge["rightCuff"])
    rope = np.sin((run + 0.8 * e) / 5.0 + 5 * d.noise(18.0, 8))
    d.height += 1.3 * S(14.5, 12.5, e) * (1 + 0.35 * rope)
    d.stitched(e, run, 11.5)
    d.mix(pale, worn * (0.55 * S(4, 0, e) + 0.4 * S(13, 9, e) * S(-0.1, 0.8, rope)) * S(-0.3, 0.3, d.noise(8.0, 9)))
    d.sew([0.62, 0.41, 0.17], 0.6)
    brass = np.array([0.72, 0.53, 0.30])
    for cx, cy, r, where in ((70, band - 7, 4.2, front), (0, (band + waist) / 2, 8.5, front & (ax < 20))):
        far = np.hypot(ax - cx, d.y - cy)
        dot = where & (far < r)
        d.rgb = np.where(dot[:, None], brass * (0.8 + 0.25 * S(r, r * 0.4, far))[:, None], d.rgb)
        d.height = np.where(dot, d.height + 1.8 * S(r, r * 0.6, far), d.height)
        d.metal, d.rough = np.where(dot, 1.0, d.metal), np.where(dot, 0.38, d.rough)


def coat(d, colour, fabric="canvas", worn=0.5):
    """A short zipped jacket: canvas, or leather."""
    if d.plain:
        worn = -0.27
    t, ax = d.tailor, np.abs(d.x)
    base = textures.srgb(colour).astype(float)
    leather = fabric == "leather"
    front = d.z > np.interp(d.y, t.spine[:, 1], t.spine[:, 2])
    hole = armhole(t, d.p)
    trunk = hole < 0
    around = d.round()
    gap = t.slit(d.p)  # from the front edge
    edge, hem = d.edge["open"], d.y - t.low
    cuff = np.minimum(d.edge["leftCuff"], d.edge["rightCuff"])
    big = d.noise(85.0, 3) + 0.5 * d.noise(26.0, 4)
    if leather:
        grain = d.noise(2.6, 1) * d.fine(3.0) + 0.7 * d.noise(6.0, 2)
        crease = np.exp(-((d.noise(19.0, 7) / 0.035) ** 2)) * 0.6
        d.rgb = base * (1 + 0.16 * grain + 0.22 * big - 0.18 * crease)[:, None]
        d.height, d.rough = 0.22 * grain - 0.35 * crease, 0.46 + 0.16 * d.noise(12.0, 5) + 0.10 * grain
        pale = np.clip(base * 1.5 + 0.07, 0, 1)
    else:
        weave = np.sin(TAU * around / 2.2) * np.sin(TAU * d.y / 2.2) * d.fine(2.2)
        slub = d.noise(1.7, 1, (1, 5, 1)) * d.fine(3.0) + 0.6 * d.noise(4.0, 2, (6, 1, 6))
        d.rgb = base * (1 + 0.05 * weave + 0.13 * slub + 0.16 * big)[:, None]
        d.height, d.rough = 0.13 * weave + 0.13 * slub, 0.82 + 0.07 * slub
        pale = np.clip(base * 1.3 + 0.10, 0, 1)

    def seam(s, u, where, offsets=(3.5,), depth=1.4):
        d.seam(s, u, where, offsets, depth, 0.32)
        d.mix(pale, np.where(where, 0.4 * worn * np.exp(-(((np.abs(s) - 5) / 3.0) ** 2)) * S(-0.15, 0.3, d.noise(8.0, 6)), 0))

    seam(hole, d.y + d.z, True, (3.5, 8.0), 1.6)
    mid = np.interp(d.y, t.spine[:, 1], t.spine[:, 2])
    seam(d.z - mid + 4, d.y, trunk & (d.y < t.shoulder - 130) & (ax > 60), (3.5,))
    seam(d.z - t.neck[2] + 10, d.x, trunk & (d.y > t.shoulder - 40) & (d.y < t.neck[1] + 5), (3.5,))
    # a yoke across the back, and across the chest
    seam(d.y - (t.shoulder - 70), d.x, trunk & ~front, (3.5, 8.0))
    seam(d.y - (t.shoulder - 78 - 0.12 * ax), d.x, trunk & front & (gap > 24), (3.5, 8.0))
    # welt pockets, slanting
    s, u = segment(np.stack([ax, d.y], 1), (118, t.low + 205), (150, t.low + 75))
    long = np.hypot(32, 130)
    inside = front & trunk & (u > 0) & (u < long) & (np.abs(s) < 11)
    d.height += np.where(inside, 1.5 * S(11, 9.5, np.abs(s)), 0)
    box = np.maximum(np.abs(s) - 11, np.maximum(-u, u - long))
    seam(np.where(front & trunk & (ax > 95) & (np.abs(box) < 30), box, 1e3), u, True, (-3.0, 3.0), 1.0)
    d.rgb *= (1 - 0.35 * np.where(front & trunk & (u > 2) & (u < long - 2), np.exp(-(((s + 9.5) / 1.6) ** 2)), 0))[:, None]
    # the hem band and the cuffs
    seam(hem - 46, around, trunk, (3.5, 8.0), 1.8)
    seam(cuff - 48, d.y, True, (3.5, 8.0), 1.8)
    # the collar is sewn on
    seam(d.y - (t.neck[1] - 14 - 0.45 * (d.z - t.neck[2])), d.x, trunk & (d.y > t.neck[1] - 110) & (ax < t.neck_wide[0] + 45), (3.5,), 1.6)
    # the zip: tape and teeth along both front edges
    zipped = front & (gap < 9) & (d.y < t.neck[1] + 60) & trunk
    teeth = zipped & (gap < 5.5)
    seam(gap - 13, d.y, front & trunk, (4.0,), 1.4)
    tooth = 0.5 + 0.5 * np.sin(TAU * d.y / max(3.4, 3.2 * d.dot)) if not d.plain else np.full(d.n, 0.7)
    d.rgb = np.where(zipped[:, None], base * 0.35, d.rgb)
    d.rgb = np.where(teeth[:, None], np.array([0.55, 0.50, 0.42]) * (0.45 + 0.55 * tooth)[:, None], d.rgb)
    d.metal, d.rough = np.where(teeth, 0.9 * (tooth > 0.35), d.metal), np.where(teeth, 0.36, d.rough)
    d.height = np.where(teeth, 0.9 * tooth, d.height)
    # what rubs: every edge, and the elbows
    d.mix(pale, worn * (0.5 * S(5, 0, np.minimum(edge, cuff)) + 0.22 * S(0.1, 0.4, d.noise(30.0, 8)) * (hole > 40)) * S(-0.35, 0.25, d.noise(6.0, 9)) * ~teeth)
    d.sew(base * 0.55 if leather else np.clip(base * 1.25 + 0.05, 0, 1), 0.5)


LACE = 19.0  # from one pair of eyelets to the next


def eyelets(last):
    """How far down the lacing each pair of eyelets sits."""
    end = last["throat"][1][-1] - 12
    return np.linspace(9, end, max(int(round((end - 9) / LACE)) + 1, 2))


def boot_upper(d, colour, worn=0.5):
    """A laced boot: a cap over the toes, facings with eyelets, a counter round the heel, a padded edge. `d.more`: sole (1 on it), side (1 or -1),
    lace (1 on a lace)."""
    if d.plain:
        worn = -0.27
    t = d.tailor
    base = textures.srgb(colour).astype(float)
    on_sole, lace = d.more["sole"] > 0.5, d.more["lace"] > 0.5
    up = ~on_sole & ~lace
    a, off, wide, s, q, ahead, across, block = (np.zeros(d.n) for _ in range(8))
    q[:] = 1e3
    pairs = np.full(d.n, 1e3), np.zeros(d.n), np.full(d.n, 1e3)  # the eyelets; the laces: how far off one, and which way over it is
    end = np.full(d.n, 100.0)
    for side, x in t.figure.sides.items():
        m, last = np.nonzero((d.more["side"] > 0.5) == (x > 0))[0], t.last[side]
        if not len(m):
            continue
        a[m], off[m], wide[m] = last["inside"](d.p[m])
        ahead[m], across[m], block[m] = d.p[m][:, [0, 2]] @ last["ahead"], d.p[m][:, [0, 2]] @ last["across"], last["block"]
        if last["throat"] is None:
            continue
        line, far = last["throat"]
        near = np.full(len(m), 1e9)
        for i in range(len(line) - 1):
            v = line[i + 1] - line[i]
            long = max(float(np.linalg.norm(v)), 1e-6)
            k = np.clip((d.p[m] - line[i]) @ v / long**2, 0, 1)
            e = np.linalg.norm(d.p[m] - line[i] - k[:, None] * v, axis=1)
            s[m], near = np.where(e < near, far[i] + k * long, s[m]), np.minimum(near, e)
        q[m] = np.where(near < 45, near, 1e3) * np.sign(off[m] + 1e-9)  # to one side of the lacing or the other
        end[m] = far[-1]
        rows = eyelets(last)
        for i, r in enumerate(rows):
            pairs[0][m] = np.minimum(pairs[0][m], np.hypot(np.abs(q[m]) - 15, s[m] - r))
            for sign in (1, -1) if i else ():
                e, along = segment(np.stack([q[m] * sign, s[m]], 1), (-15, rows[i - 1]), (15, r))
                pairs[2][m], pairs[1][m] = np.where(e < pairs[2][m], e, pairs[2][m]), np.where(e < pairs[2][m], along, pairs[1][m])
    y, top, aq = d.y - t.floor, d.edge["top"], np.abs(q)
    foot = np.where(d.more["side"] > 0.5, t.at["leftFoot"][1], t.at["rightFoot"][1]) - t.floor
    grain = d.noise(2.4, 1) * d.fine(3.0) + 0.6 * d.noise(5.5, 2)
    big = d.noise(60.0, 3) + 0.6 * d.noise(18.0, 4)
    flex = np.exp(-(((a - 0.67) / 0.05) ** 2)) * S(0.15, 0.5, y / foot) * np.exp(-((d.noise(9.0, 5, (3.2, 1.0, 0.8)) / 0.05) ** 2))
    d.rgb = base * (1 + 0.13 * grain + 0.22 * big - 0.24 * flex)[:, None]
    d.height, d.rough = 0.18 * grain - 0.6 * flex, 0.47 + 0.13 * d.noise(10.0, 6) + 0.09 * grain
    scuff = worn * (S(0.86, 1.0, a) * S(-0.2, 0.35, d.noise(7.0, 7)) + 0.6 * S(0.12, 0.0, a) * S(0.7, 0.2, y / foot) * S(-0.1, 0.4, d.noise(8.0, 8)))
    d.mix(np.clip(base * 1.45 + 0.08, 0, 1), 0.40 * np.clip(scuff, 0, 1) * up)
    d.rough += 0.2 * np.clip(scuff, 0, 1)
    # the tongue between the facings, darker and lower; the facings, one leather higher
    down = end + 9
    tongue = up & (aq < 8.5) & (s < down - 6)
    d.rgb = np.where(tongue[:, None], base * (0.62 + 0.1 * grain)[:, None], d.rgb)
    d.height = np.where(tongue, d.height - 1.6, d.height)
    facing = np.maximum(aq - 27, s - down)
    d.height += 1.1 * S(1.0, -1.0, facing) * (up & ~tongue)
    if not d.plain:
        d.rgb *= (1 - 0.5 * np.exp(-(((aq - 8.5) / 1.6) ** 2)) * (up & (s < down)))[:, None]
    d.seam(facing, s + q, up, (), 1.0, 0.35)
    for o in (3.2, 6.2):
        d.stitched(-facing, np.where(aq > 24, s, q), o, 4.6, 1.0, where=up & (facing < 0))
    # the cap over the toes and the counter round the heel, each stitched twice
    cap = (a - 0.755 + 0.05 * (off / np.maximum(wide, 1)) ** 2) * 260
    counter = ((np.clip(a / 0.31, 0, None) ** 2.6 + np.clip(y / (0.92 * foot), 0, None) ** 2.6) ** (1 / 2.6) - 1) * 80
    for edge in (-cap, counter):
        d.height += 1.0 * S(1.0, -1.0, edge) * up
        d.seam(edge, off + y, up & (aq > 27), (), 1.0, 0.34)
        for o in (3.0, 6.0):
            d.stitched(-edge, off + y, o, 4.6, 1.0, where=up & (edge < 0))
    # up the back a strap, round the top a padded edge
    strap = np.where((a < 0.3) & (y > 0.86 * foot), np.abs(off) - 8, 1e3)
    d.height += 0.9 * S(1.0, -1.0, strap) * up
    d.seam(strap, y, up, (-2.8,), 0.8, 0.3)
    d.seam(top - 17, off + ahead, up & (facing > 0), (3.0,), 1.3)
    d.height += np.where(up & (facing > 0) & (top < 17), 1.4 * np.sin(np.pi * np.clip(top / 17, 0, 1)), 0)
    # laces lie on it, even where they are too thin to be modelled
    cord = np.array([0.105, 0.085, 0.065]) if not d.plain else base * 0.35
    twist = 0.75 + 0.25 * np.sin(TAU * (pairs[1] + pairs[2] * 0.8) / 3.4) * d.fine(3.4)
    on = S(2.9, 2.1, pairs[2]) * up
    shade = np.exp(-((np.clip(pairs[2] - 2.0, 0, None) / 2.2) ** 2)) * up
    d.rgb *= (1 - (0.0 if d.plain else 0.45) * shade)[:, None]
    d.mix(cord, on)
    d.rgb = np.where((on > 0.5)[:, None], cord * twist[:, None], d.rgb)
    d.height += 1.7 * on * twist
    d.rgb = np.where(lace[:, None], cord * (1 + 0.5 * np.sin(TAU * (ahead + across + d.y) / 3.0) * d.fine(3.0) + 0.3 * d.noise(3.0, 12))[:, None], d.rgb)
    ringed = up & (pairs[0] < 4.2)
    brass = np.array([0.42, 0.34, 0.22])
    d.rgb = np.where(ringed[:, None], np.where(pairs[0] < 1.9, 0.1, 1.0)[:, None] * brass, d.rgb)
    d.metal, d.rough = np.where(ringed, 0.9, d.metal), np.where(ringed, 0.4, np.where(lace | (on > 0.5), 0.9, d.rough))
    d.height = np.where(ringed, d.height + 1.4 * S(4.2, 3.0, pairs[0]) * S(1.6, 2.4, pairs[0]), d.height)
    # leather darkens into the seam above the sole
    d.rgb *= (1 - 0.35 * np.exp(-((np.clip(y - 1, 0, None) / 4.0) ** 2)) * up)[:, None]
    # the welt, stitched all round; below it stacked leather at the heel and rubber with lugs
    welt = on_sole & (y > -5.8)
    rubber = np.array([0.050, 0.044, 0.040]) if not d.plain else base * 0.42
    tan = np.clip(base * 0.75 + 0.03, 0, 1)
    lugs = np.maximum(np.sin(TAU * ahead / 17.0), -0.2) * (y < 3.0 - t.sole)
    layers = np.exp(-(((d.y - t.floor + t.sole * 0.62) / 0.9) ** 2)) + (a < block + 0.02) * np.exp(-(((d.y - t.floor + t.sole * 0.36) / 0.9) ** 2))
    d.rgb = np.where(on_sole[:, None], rubber * (1 + 0.5 * d.noise(9.0, 9) + 0.25 * lugs - 0.4 * layers)[:, None] + 0.04 * np.clip(d.noise(20.0, 10), 0, 1)[:, None], d.rgb)
    d.rgb = np.where(welt[:, None], tan * (1 + 0.2 * d.noise(5.0, 13))[:, None], d.rgb)
    d.height = np.where(on_sole, 1.4 * lugs + 0.25 * d.noise(3.0, 11) - 1.0 * layers, d.height)
    d.rough = np.where(on_sole, np.where(welt, 0.7, 0.88), d.rough)
    if not d.plain:
        d.thread = np.maximum(d.thread, np.where(on_sole & (np.abs(y - 1.0) < 0.9), S(-0.2, 0.3, np.sin(TAU * (ahead + across) / 7.0)), 0))
    d.sew(np.clip(base * 0.55 + 0.20, 0, 1), 0.6)


def laces(last, verts, faces):
    """The laces of one boot as thin cords, crossed from eyelet to eyelet and tied at the top: (corners, faces, which strand each face is of)."""
    from mathutils.bvhtree import BVHTree

    if last["throat"] is None:
        return None
    line, far = last["throat"]
    tree = BVHTree.FromPolygons(verts.tolist(), [list(map(int, f)) for f in faces])
    side = np.array([last["across"][0], 0, last["across"][1]])
    at = lambda s: np.array([np.interp(s, far, line[:, k]) for k in range(3)])  # noqa: E731

    def on(s, q, lift):
        """A place on the leather, `q` to the side of the lacing: stepped off along it, for a narrow ankle turns away under a straight line."""
        p, n, _, _ = tree.find_nearest(at(s).tolist())
        go = side * np.sign(q)
        for _ in range(int(np.ceil(abs(q) / 3))):
            go = go - np.array(n) * (go @ np.array(n))
            go /= max(np.linalg.norm(go), 1e-6)
            p, n, _, _ = tree.find_nearest((np.array(p) + go * abs(q) / np.ceil(abs(q) / 3)).tolist())
        return np.array(p) + np.array(n) * lift, np.array(n)

    rows, strands = eyelets(last), []
    for i in range(1, len(rows)):
        for sign in (1, -1):
            k = np.linspace(0, 1, 7)
            strands.append([on(rows[i - 1] + (rows[i] - rows[i - 1]) * e, sign * (30 * e - 15), 0.2 + 2.0 * np.sin(np.pi * e) ** 0.5 + (0.9 if sign > 0 else 0) * np.exp(-(((e - 0.5) / 0.2) ** 2))) for e in k])
    # tied: two loops that hang, two ends that hang longer
    knot, out = on(rows[0], 0, 4.5)
    down = at(rows[0] + 20) - at(rows[0])
    down /= np.linalg.norm(down)
    for sign in (1, -1):
        loop = [(0, 0, 0), (9, 1, 3), (20, 9, 4), (26, 20, 3), (21, 27, 2.4), (13, 20, 2.6), (6, 9, 2.8), (0, 1, 1)]
        tail = [(0, 0, 0.5), (4, 9, 2.6), (8, 20, 2.0), (9, 33, 1.6), (12, 44, 1.4)]
        for shape in (loop, tail):
            k = np.linspace(0, len(shape) - 1, 4 * len(shape) - 3)  # close enough together not to cut through a narrow ankle
            q, s, lift = (np.interp(k, np.arange(len(shape)), c) for c in np.array(shape, float).T)
            strands.append([on(rows[0] + b, sign * a, c + 1.6 + 0.04 * a) for a, b, c in zip(q, s, lift)])
    strands.append([(knot + side * x, out) for x in (-4.5, -1.5, 1.5, 4.5)])
    v, f, which, total = [], [], [], 0
    for i, pts in enumerate(strands):
        c, n = np.array([p for p, _ in pts]), np.array([m for _, m in pts])
        go = np.gradient(c, axis=0)
        go /= np.maximum(np.linalg.norm(go, axis=1, keepdims=True), 1e-6)
        flat = np.cross(go, n)
        flat /= np.maximum(np.linalg.norm(flat, axis=1, keepdims=True), 1e-6)
        r, h = (3.6, 3.0) if i == len(strands) - 1 else (2.1, 1.3)
        ring = np.stack([c + flat * r, c + n * h, c - flat * r, c - n * h], 1)
        many = len(c)
        v.append(ring.reshape(-1, 3))
        for a in range(many - 1):
            for b in range(4):
                e = (b + 1) % 4
                f.append([total + 4 * a + b, total + 4 * a + e, total + 4 * a + 4 + e, total + 4 * a + 4 + b])
                which.append(2 * i + (b > 1))
        f += [[total + 3, total + 2, total + 1, total], [total + 4 * many - 4 + b for b in range(4)]]
        which += [2 * i, 2 * i]
        total += 4 * many
    return np.concatenate(v), f, np.array(which)
