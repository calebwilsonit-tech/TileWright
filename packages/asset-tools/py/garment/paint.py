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
        def image(values, background):
            out = np.full((self.size, self.size) + np.shape(values)[1:], background, np.float32)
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
            return image(np.clip(c, 0, 1), 0.3), None, None
        h = np.zeros((self.size, self.size), np.float32)
        h[self.at] = self.height
        orm = np.stack([0.2 + 0.8 * ao, np.clip(self.rough, 0.05, 1), np.clip(self.metal, 0, 1)], 1)
        colour = np.clip(self.rgb * (0.82 + 0.18 * ao)[:, None], 0, 1)
        return image(colour, 0.3), g.dilate(textures.normal_from_height(h, self.texel, self.mask, strength), self.mask, 10), image(orm, 0.8)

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
    d.rgb = base * (1 + 0.06 * twill + 0.17 * slub + 0.20 * big)[:, None]
    d.height = 0.14 * twill + 0.13 * slub
    d.rough = 0.84 + 0.08 * slub
    # worn denim shows its white threads: paler, and in its own colour, not bluer than it is
    own = base / max(float(base.max()), 1e-3)
    pale = np.clip(base * 0.35 + (0.32 + 0.24 * own) * 0.98, 0, 1)
    wear = np.where(front, 0.62 * np.exp(-((lateral / 48) ** 2) - (((d.y - (knee + 205 * k)) / (125 * k)) ** 2)) + 0.5 * np.exp(-((lateral / 40) ** 2) - (((d.y - knee) / (60 * k)) ** 2)), 0.34 * np.exp(-((lateral / 52) ** 2) - (((d.y - crotch - 55 * k) / (70 * k)) ** 2)))
    q = np.stack([ax, d.y], 1)
    for a, b in (((22, 38), (122, 62)), ((26, 18), (112, 24)), ((30, -4), (100, -16)), ((40, -30), (96, -52))):  # whiskers from the crotch
        s, u = segment(q, (a[0], crotch + 45 * k + a[1] * k), (b[0], crotch + 45 * k + b[1] * k))
        line = np.where(front, np.exp(-((s / 4.5) ** 2)) * np.sin(np.pi * np.clip(u / 95, 0, 1)), 0)
        wear += 0.42 * line
    for up in (18, 0, -20):  # honeycombs behind the knee
        wear += np.where(front, 0, 0.3 * np.exp(-(((d.y - knee - up * k - 6 * np.sin(run / 17)) / 4.0) ** 2) - (lateral / 38) ** 2))
    wear *= np.clip(1 + 1.1 * slub + 0.8 * d.noise(13.0, 5), 0, 2) * (0.35 + 1.3 * worn)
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
    s, u = polyline(q, [(66, band), (80, band - 44 * k), (108, band - 68 * k), (165, band - 74 * k)])
    seam(s, u, front & low, (3.0, 7.4), 1.8)
    inside = front & low & (d.y > band - 66 * k) & (ax > 82) & (s > 1)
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
    for cx, cy, r, where in ((70, band - 7, 4.2, front), (150, band - 80 * k, 4.2, front), (0, (band + waist) / 2, 8.5, front & (ax < 20))):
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


def boot_upper(d, colour, worn=0.5):
    """A pull-on boot: elastic at the sides, a loop behind, a welt above the sole. `d.more`: sole (1 on it), side (1 or -1)."""
    if d.plain:
        worn = -0.27
    t = d.tailor
    base = textures.srgb(colour).astype(float)
    on_sole = d.more["sole"] > 0.5
    left = d.more["side"] > 0
    ankle = np.where(left[:, None], t.at["leftFoot"][None], t.at["rightFoot"][None])
    x, y, z = d.x - ankle[:, 0], d.y - ankle[:, 1], d.z - ankle[:, 2]
    foot = ankle[:, 1] - t.floor
    top = d.edge["top"]
    grain = d.noise(2.4, 1) * d.fine(3.0) + 0.6 * d.noise(5.5, 2)
    big = d.noise(60.0, 3) + 0.6 * d.noise(18.0, 4)
    flex = np.exp(-(((z - 78) / 26) ** 2)) * S(-0.45 * foot, 0, y + 25) * np.exp(-((d.noise(9.0, 5, (3.2, 1.0, 0.8)) / 0.05) ** 2))
    d.rgb = base * (1 + 0.15 * grain + 0.26 * big - 0.28 * flex)[:, None]
    d.height, d.rough = 0.20 * grain - 0.7 * flex, 0.50 + 0.15 * d.noise(10.0, 6) + 0.10 * grain
    scuff = worn * (S(120, 190, z) * S(-0.2, 0.35, d.noise(7.0, 7)) + 0.6 * S(-40, -62, z) * S(-0.1, 0.4, d.noise(8.0, 8)))
    d.mix(np.clip(base * 1.45 + 0.08, 0, 1), 0.45 * np.clip(scuff, 0, 1) * ~on_sole)
    d.rough += 0.2 * np.clip(scuff, 0, 1)
    up = ~on_sole
    # the elastic: a tongue of ribbed knit from the top down to the ankle, on both sides
    v = np.clip((y + 0.12 * foot) / np.maximum(1, 95 + 0.12 * foot), 0, 1.4)
    half = 8 + 24 * v
    gore = np.abs(z - 2) - half
    stretch = up & (gore < 0) & (y > -0.12 * foot) & (np.abs(x) > 18)
    ribs = np.sin(TAU * z / max(3.0, 2.6 * d.dot)) * (0 if d.plain else 1)
    d.rgb = np.where(stretch[:, None], base * 0.34 * (1 + 0.35 * ribs)[:, None] + 0.012, d.rgb)
    d.height, d.rough = np.where(stretch, 0.6 * ribs - 1.2, d.height), np.where(stretch, 0.92, d.rough)
    around = np.maximum(gore, -0.12 * foot - y)
    d.seam(around, y, up & (np.abs(x) > 18), (3.0, 6.5), 1.2)
    d.seam(np.abs(x), y, up & (z < 0), (3.5,), 1.2)
    # the welt
    welt = d.y - t.floor - 3
    d.height += np.where(up, 1.2 * S(8, 5, welt), 0)
    d.seam(welt - 8, z + x, up, (), 1.4)
    d.stitched(welt, x + z, 4.0, 6.0, 1.3, where=up)
    d.stitched(top, x + z, 4.0, where=up)
    # the sole: rubber, worn at its edge, and lugs under it
    rubber = np.array([0.055, 0.048, 0.042]) if not d.plain else base * 0.42
    lugs = np.maximum(np.sin(TAU * z / 17.0), -0.2) * (np.abs(d.y - (t.floor - t.sole)) < 3.0)
    d.rgb = np.where(on_sole[:, None], rubber * (1 + 0.5 * d.noise(9.0, 9) + 0.25 * lugs)[:, None] + 0.05 * np.clip(d.noise(20.0, 10), 0, 1)[:, None], d.rgb)
    d.height = np.where(on_sole, 1.4 * lugs + 0.25 * d.noise(3.0, 11), d.height)
    d.rough = np.where(on_sole, 0.88, d.rough)
    d.sew(np.clip(base * 0.5 + 0.18, 0, 1), 0.6)
