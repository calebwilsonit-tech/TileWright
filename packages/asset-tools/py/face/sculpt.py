# SPDX-License-Identifier: GPL-3.0-or-later
"""Sculpting on the measured surface: creases, folds and pads as strokes along anatomical lines, and the shapes of the nostrils
and the ears."""

import math

import numpy as np

from .lips import EYE, LID
from .maths import Cubic, bell, chord, curve, fbm, smoothstep, to_polyline
from .sections import settle


class Clay:
    def __init__(self, f, head):
        self.f, self.head = f, head
        self.eye = EYE * (f["width"], 1, 1)
        self._windows = {}

    # --- finding places on the surface ---------------------------------------------------------------------------------

    def rows(self, r):
        return np.interp(r, np.arange(len(self.head.vk)), self.head.vk)

    def _window(self, name):
        if name not in self._windows:
            h = self.head
            u1, v0, v1, axes = {"front": (0.36, self.rows(6), self.rows(28), (0, 1)), "under": (0.1, self.rows(16.6), self.rows(19.2), (0, 2)), "side": (0.75, self.rows(7), self.rows(27), (2, 1))}[name]
            u = np.linspace(0 if name != "side" else 0.25, u1, 220)
            v = np.linspace(v0, v1, 260)
            V, U = np.meshgrid(v, u, indexing="ij")
            self._windows[name] = (np.stack([U.ravel(), V.ravel()], axis=1), h.at(U, V)[:, axes], axes)
        return self._windows[name]

    def locate(self, points, window):
        """(u, v) of the places on the left half whose coordinates in the window's plane are `points`."""
        uv, flat, axes = self._window(window)
        out = np.empty((len(points), 2))
        for i, p in enumerate(points):
            out[i] = uv[((flat - p) ** 2).sum(1).argmin()]
        for _ in range(4):
            e = 1e-4
            here = self.head.at(out[:, 0], out[:, 1])[:, axes]
            du = (self.head.at(out[:, 0] + e, out[:, 1])[:, axes] - here) / e
            dv = (self.head.at(out[:, 0], out[:, 1] + e)[:, axes] - here) / e
            det = du[:, 0] * dv[:, 1] - du[:, 1] * dv[:, 0]
            r = points - here
            good = np.abs(det) > 1e-3
            step = np.zeros_like(out)
            step[good, 0] = (r[good, 0] * dv[good, 1] - r[good, 1] * dv[good, 0]) / det[good]
            step[good, 1] = (du[good, 0] * r[good, 1] - du[good, 1] * r[good, 0]) / det[good]
            out += np.clip(step, -0.01, 0.01)
        return out

    # --- strokes -------------------------------------------------------------------------------------------------------

    def line(self, points):
        return curve(settle(points, self.f), 60)

    def surface(self, uv):
        """The finished skin at (u, v): the measured surface with every stroke laid on it."""
        side = np.where(uv[:, 0] < 0, -1.0, 1.0)
        u = np.abs(uv[:, 0])
        p, n = self.head.at(u, uv[:, 1]), self.head.normal(u, uv[:, 1])
        p = p + n * self.strokes(p, n)[:, None]
        p = self.over_eye(p)
        p[:, 0] *= side
        return p

    def over_eye(self, p):
        """The lids lie over the eyeball: nothing may be nearer to its centre than their thickness."""
        d = p - self.eye
        r = np.linalg.norm(d, axis=1)
        reach = 12.35 + LID + 0.35 * bell(np.hypot(d[:, 0], d[:, 1]), 7)
        k = 2.2
        h = np.maximum(k - np.abs(r - reach), 0) / k
        up = np.maximum(r, reach) + h * h * k * 0.25
        near = smoothstep(-1, 3, d[:, 2])
        return self.eye + d * (1 + (up / np.maximum(r, 1e-6) - 1) * near)[:, None]

    def strokes(self, p, n):
        f = self.f
        folds = f["folds"]
        x, y, z = p[:, 0], p[:, 1], p[:, 2]
        out = np.zeros(len(p))

        def groove(points, depth, width, ends=0.18, bias=0.0):
            """A crease; with `bias` the skin on one side (above, or outside) rolls over it."""
            d, at = to_polyline(p, self.line(points))
            fade = smoothstep(0, ends, at) * smoothstep(1, 1 - ends, at)
            return -depth * bell(d, width) * fade

        def pad(centre, size, height):
            c = settle(np.array(centre, float), f)
            return height * np.exp(-(((p - c) / size) ** 2).sum(1))

        e = self.eye
        # the wing of the nose stands out from the cheek and the tip behind a curved groove
        out += groove([(9.8, -33.4, 33.4), (13.6, -32.6, 27), (17, -34.4, 21.6), (19.3, -38.6, 19.2), (19.6, -43, 19.2), (18.2, -47, 20.6)], 2.3, 1.9, 0.36)
        # the side of the nose meets the cheek in a shallow valley, from the inner corner of the eye down to the wing
        out += groove([(16.5, -6, 10.6), (21, -14, 13), (24, -23, 14.4), (25.4, -32, 15.2), (26, -40, 16)], 2.2, 6.5, 0.35)
        out += pad((15.2, -40.4, 27), (4.4, 4.8, 5.6), 2.3)
        out += pad((9.6, -39.6, 35.6), (2.6, 4.4, 4), -0.5)  # the soft triangle between the tip and the wing
        out += pad((4, -37.4, 42.6), (4.2, 4.6, 5), 0.7)  # the two halves of the tip
        # the groove under the nose, between two soft ridges
        out += groove([(0, -49, 28.6), (0, -56, 28), (0, -62.5, 29.4)], 0.85, 2.7, 0.2)
        out += groove([(5.3, -50, 28), (5.5, -56, 27.8), (5.9, -62, 29)], -0.55, 1.9, 0.2)
        # from the wing of the nose to beside the mouth, and below its corner
        out += groove([(19.6, -44, 19.5), (23.5, -51, 18.2), (28.4, -59.5, 14.8), (32, -68, 10.4), (33.6, -75, 6.6)], 0.95 * folds, 2.9, 0.3)
        out += pad((30.5, -52, 13.6), (8.5, 9.5, 9), 1.1 * folds)
        out += groove([(28.2, -72.5, 13.2), (29.6, -78, 10.8), (30, -84, 8)], 0.7 * folds, 2.4, 0.3)
        # corners of the mouth sit in a small dent
        out += pad((27.6, -71.6, 14.4), (3.4, 3.4, 5), -0.9)
        # under the eye: the tear trough and the edge of the socket
        out += groove([(17.4, -6.5, 9.4), (22, -12.6, 11.4), (29, -16.6, 13), (37, -17, 12.4)], 0.75 * folds, 2.6, 0.3)
        out += pad((31, -11.4, 13), (10, 3.6, 8), 0.45 * folds)
        # brows: muscle pads that give the ridge its shape, and the hollow between them
        out += pad((17, 21, 20), (9.5, 5.2, 9), 0.5 * f["browRidge"])
        out += pad((40, 18.5, 11), (10, 5, 10), 0.9 * f["browRidge"])
        # chin: two soft points and the dent above them
        out += pad((8.6, -104.5, 22.5), (7.5, 7, 8), 0.7)
        out += groove([(0, -87.6, 21.8), (9, -87.4, 21), (17, -85.6, 17.4)], 0.6, 4.0, 0.4)
        out += pad((37, -24, 13), (9, 8, 10), 0.9 * f["cheekbones"])  # the front of the cheek
        # cheekbone and the hollow below it
        out += pad((50, -21, 4), (13, 8.5, 14), 1.6 * f["cheekbones"])
        out += pad((55, -50, -14), (9, 13, 16), -1.0 * (2 - f["cheekFullness"]))
        # jaw muscle and the corner of the jaw
        out += pad((57, -66, -52), (12, 16, 15), 0.6)
        out += pad((54, -84, -60), (12, 9, 13), 0.8 * f["jawWidth"])
        # neck: larynx, and the cords from behind the ears to the breastbone
        out += pad((0, -150, -28), (7.5, 9.5, 12), 3.0 * f["neck"] ** 2)
        out += groove([(57, -100, -92), (49, -130, -70), (34, -164, -50), (17, -198, -44)], -3.2, 8.5, 0.12)
        out += groove([(40, -118, -56), (32, -145, -46), (22, -172, -42)], 1.2, 7, 0.3)
        # the fold of the upper lid: skin from below the brow hangs over the lid along this line
        k = f["lidFold"]
        if k > 0:
            fold = np.array([(-14.5, 1.4), (-11, 5.4), (-5.5, 8.6), (1, 9.8), (7.5, 9.0), (13, 6.2), (17.5, 2.4)]) * f["eyeSize"]
            c = curve(np.column_stack([fold, np.zeros(len(fold))]), 60)
            q = np.column_stack([x - e[0], y - e[1], np.zeros(len(p))])
            d, at = to_polyline(q, c)
            above = q[:, 1] - np.interp(q[:, 0], c[:, 0], c[:, 1])
            front = smoothstep(-8, 2, z)
            fade = smoothstep(0, 0.16, at) * smoothstep(1, 0.8, at) * front * k
            out += -1.5 * bell(d, 1.35) * fade
            out += 1.1 * np.exp(-np.maximum(above, 0) / 4.6) * smoothstep(-0.6, 2.2, above) * bell(np.minimum(d, 9), 7) * fade
        return out

    def finish(self, pos, region, tags, uv):
        """A face is never exactly even: slow drifts of a millimetre or so, but not on the lids' edges."""
        amount = self.f["asymmetry"]
        if not amount:
            return pos
        drift = np.stack([fbm(pos / 62.0 + 31.7 * k, 40 + k, 2) for k in range(3)], axis=1)
        eyes = np.minimum(np.linalg.norm(pos - self.eye, axis=1), np.linalg.norm(pos - self.eye * (-1, 1, 1), axis=1))
        self.drift = lambda q: np.stack([fbm(q / 62.0 + 31.7 * k, 40 + k, 2) for k in range(3)], axis=1) * 1.5 * amount
        keep = smoothstep(16, 32, eyes)
        return pos + drift * (1.5 * amount * keep)[:, None]

    # --- nostrils ------------------------------------------------------------------------------------------------------

    def nostril_rows(self, us, vs, zero):
        a, b = self.rows(17.05), self.rows(18.75)
        top = int(np.argmin(np.abs(vs - a)))
        low = int(np.argmin(np.abs(vs - b)))
        return top, max(low, top + 2)

    def nostril(self, start):
        """The opening's edge on the underside of the nose and the way up into it."""
        f = self.f
        count = len(start)
        front, back = np.array([4.6, 36.9]), np.array([12.2, 27.9])
        middle, axis = (front + back) / 2, (back - front) / 2
        across = np.array([-axis[1], axis[0]]) / np.linalg.norm(axis)
        here = self.head.at(start[:, 0], start[:, 1])[:, [0, 2]]
        d = here - here.mean(0)
        turn = np.unwrap(np.arctan2(d @ across, d @ axis / np.linalg.norm(axis)))
        way = np.sign(turn[-1] - turn[0])
        even = turn[0] + way * 2 * math.pi * np.arange(count) / count
        even += np.mean(turn - even)
        c, s = np.cos(even), np.sin(even)
        wide = 2.5 * (1 + 0.22 * c)
        edge = middle + np.outer(c, axis) + np.outer(s * wide, across)
        edge = np.column_stack([edge[:, 0], np.full(count, -44.0), edge[:, 1]])
        edge = settle(edge, f)
        uv = self.locate(edge[:, [0, 2]], "under")
        p = self.surface(uv)
        centre = p.mean(0)
        rings = []
        for size, up, back_ in ((0.93, 0.5, 0.0), (0.82, 1.4, 0.3), (0.68, 2.6, 1.2), (0.52, 3.7, 3.4), (0.34, 4.6, 6.4)):
            q = centre + (p - centre) * (size, 1.0 if up < 2 else 0.5, size)
            q[:, 0] -= 0.16 * up  # towards the wall between the two, so the wing keeps its thickness
            q[:, 1] += up
            q[:, 2] -= back_
            rings.append(q)
        return {"uv": uv, "rings": rings}

    # --- ears ----------------------------------------------------------------------------------------------------------

    # seen from the side: `a` runs back, `b` up, from the bottom of the bowl
    OUTLINE = [(-12, 13), (-10.6, 21), (-5, 28), (3, 31), (11.5, 29.6), (18, 24), (21, 15), (20.6, 5), (17.8, -5), (13.6, -14), (9.4, -22), (4.4, -28.6), (-2.6, -31.4), (-8.4, -29), (-11.4, -22.6), (-12.6, -14), (-13.2, -5), (-13, 4)]
    ROOT = [(-13.4, 13), (-11.6, 18.6), (-5.6, 21.6), (1, 20.6), (5.6, 15), (7.4, 7), (7.4, -2), (6, -11), (2, -19.4), (-3.4, -25), (-8.8, -26), (-12.4, -21.4), (-13.8, -14), (-14.4, -5), (-14.4, 4)]
    HELIX = [(-3.5, -1.5), (-7.6, 3), (-10, 9.5), (-9.6, 17.4), (-5.6, 24.4), (1.6, 28.2), (9.6, 27.4), (15.8, 22.4), (18.8, 14), (18.6, 5), (16, -4), (12.4, -12), (9.4, -17.6)]
    ANTIHELIX = [(3.8, -13.6), (8.8, -9.4), (11.8, -2.4), (12, 5), (9.4, 11.6), (5.6, 17), (3.4, 22.4)]
    CRUS = [(9.4, 10.6), (3.6, 11.6), (-2.4, 12.4), (-7, 13)]

    CENTRE = np.array([-1.5, -2.0])
    PLACE = (-13.0, -86.5, math.radians(13))  # y, z and backward lean

    def _ear_place(self, ab):
        y0, z0, lean = self.PLACE
        k = self.f["earSize"]
        a, b = ab[:, 0] * k, ab[:, 1] * k
        return y0 + b * math.cos(lean) - a * math.sin(lean) * 0.6, z0 - (a * math.cos(lean) + b * math.sin(lean))

    def ear_block(self, us, vs, base, zero):
        y0, z0, _ = self.PLACE
        k = self.f["earSize"]
        mid = int(np.argmin(np.abs(base[:, zero + 10, 1] - y0)))
        side = base[mid, zero:, 2]
        c0, c1 = zero + int(np.argmin(np.abs(side - (z0 + 17 * k)))), zero + int(np.argmin(np.abs(side - (z0 - 9 * k))))
        c1 = max(c1, c0 + 5)
        ys = base[:, (c0 + c1) // 2, 1]
        return c0, c1, int(np.argmin(np.abs(ys - (y0 + 23 * k)))), int(np.argmin(np.abs(ys - (y0 - 29 * k))))

    def _relief(self, ab):
        """How far each point of the ear's front stands above the plain leaning shell."""
        def ridge(points, height, width, ends=0.12):
            d, at = to_polyline(ab, curve(points, 80))
            return height * bell(d, width) * smoothstep(-0.02, ends, at) * smoothstep(1.02, 1 - ends, at)

        def blob(centre, size, height, turn=0.0):
            d = ab - centre
            c, s = math.cos(turn), math.sin(turn)
            return height * np.exp(-((((d @ (c, s)) / size[0]) ** 2) + ((d @ (-s, c)) / size[1]) ** 2))

        a, b = ab[:, 0], ab[:, 1]
        h = np.zeros(len(ab))
        bowl = np.hypot((a + 0.5 - 0.12 * b) / 10.6, (b + 2.2) / 12.4)
        h -= 9.5 * smoothstep(1.12, 0.45, bowl)
        h += ridge(self.HELIX, 3.6, 2.3, 0.14)
        inner = [(x * 0.80 + 0.2, y * 0.82 + 0.8) for x, y in self.HELIX[3:]]
        h += ridge(inner, -2.0, 1.9, 0.16)
        h += ridge(self.ANTIHELIX, 3.6, 2.8, 0.1)
        h += ridge(self.CRUS, 2.4, 2.5, 0.2)
        h += blob((-3.4, 17.6), (4.4, 3.4), -1.8, -0.5)  # the hollow between the two legs of the inner ridge
        h += blob((-9.4, -6.4), (3.3, 4.8), 5.6, 0.1)  # the flap in front of the canal
        h += blob((3.4, -14.2), (3.8, 2.8), 2.6, 0.5)
        h += blob((-3.6, -13.4), (2.4, 2.8), -2.2)
        h += blob((-6, -4.5), (2.8, 3.4), -4.5)  # the canal
        h += blob((-1.5, -24), (7, 5.5), 0.8)
        return h

    def ear(self, start, side):
        k = self.f["earSize"]
        p = self.surface(start)
        y0, z0, lean = self.PLACE
        dy, dz = p[:, 1] - y0, z0 - p[:, 2]
        rough = np.stack([dz * math.cos(lean) - dy * math.sin(lean), dy * math.cos(lean) + dz * math.sin(lean)], axis=1) / k - self.CENTRE
        turn = np.unwrap(np.arctan2(rough[:, 1], rough[:, 0]))
        count = len(start)
        way = np.sign(turn[-1] - turn[0])
        even = turn[0] + way * 2 * math.pi * np.arange(count) / count
        turn = 0.35 * turn + 0.65 * (even + np.mean(turn - even))

        def reach(points):
            c = curve(points, 720, loop=True) - self.CENTRE
            t = np.arctan2(c[:, 1], c[:, 0])
            order = np.argsort(t)
            t, r = t[order], np.linalg.norm(c, axis=1)[order]
            t = np.concatenate([t - 2 * math.pi, t, t + 2 * math.pi])
            return np.interp((turn + math.pi) % (2 * math.pi) - math.pi, t, np.tile(r, 3))

        ray = np.stack([np.cos(turn), np.sin(turn)], axis=1)
        root = self.CENTRE + ray * reach(self.ROOT)[:, None]
        rim = self.CENTRE + ray * reach(self.OUTLINE)[:, None]
        y, z = self._ear_place(root)
        uv = self.locate(np.stack([z, y], axis=1), "side")
        skin = self.surface(uv)
        # the shell leans out from the line where its front edge meets the head
        flare = math.radians(25) * self.f["earFlare"]

        front_y = np.linspace(-14, 14, 8)
        fy, fz = self._ear_place(np.stack([np.full(8, -13.0), front_y], axis=1))
        front_x = self.surface(self.locate(np.stack([fz, fy], axis=1), "side"))[:, 0]
        line = np.polyfit(fy, front_x, 1)

        def shell(ab):
            y, z = self._ear_place(ab)
            a = ab[:, 0] + 13
            curl = 0.3 * np.maximum(a - 20, 0) ** 1.3 * 0.25
            free = np.polyval(line * (0.55, 1), y) + (line[0] * 0.45 * y0) + (math.tan(flare) * a - curl) * k + 0.4
            # its front edge, and the front of the lobe, are the skin of the cheek itself
            cheek = self.surface(self.locate(np.stack([z, y], axis=1), "side"))[:, 0]
            loose = np.maximum(smoothstep(-13.5, -5.5, ab[:, 0]), smoothstep(12, 21, ab[:, 1]))
            return cheek * (1 - loose) + np.maximum(free, cheek + 0.5) * loose

        rings, flats, pits = [], [], []

        def ring(ab, x, flat, pit=0.0):
            y, z = self._ear_place(ab)
            rings.append(np.stack([x, y, z], axis=1))
            flats.append(flat)
            pits.append(np.broadcast_to(pit, (count,)))

        gap = np.linalg.norm(rim - root, axis=1)
        far = smoothstep(1.5, 9, gap)  # 0 where the ear's edge is on the head itself
        edge = shell(rim) + self._relief(rim) * 0.35 * (0.2 + 0.8 * far)
        ab = root * 0.72 + rim * 0.28
        ring(ab, skin[:, 0] * 0.62 + (shell(ab) - 2.2 * far) * 0.38, ray * 0.985)
        ab = root * 0.3 + rim * 0.7
        ring(ab, (skin[:, 0] * 0.3 + (shell(ab) - 2.4) * 0.7) * far + shell(ab) * (1 - far), ray * 0.965)
        ring(self.CENTRE + (rim - self.CENTRE) * 0.985, edge - 1.5 * far, ray * 0.945)
        ring(self.CENTRE + (rim - self.CENTRE) * 1.0, edge, ray * 0.925)
        for size in (0.975, 0.935, 0.89, 0.84, 0.785, 0.725, 0.66, 0.59, 0.515, 0.435, 0.35, 0.26, 0.165, 0.08):
            ab = self.CENTRE + (rim - self.CENTRE) * size
            h = self._relief(ab)
            ring(ab, shell(ab) + h * k * np.maximum(smoothstep(1.02, 0.93, size), 0.35 * far + 0.07), ray * size * 0.92, np.clip(-h / 9, 0, 1))
        end = self.CENTRE[None]
        y, z = self._ear_place(end)
        x = shell(end) + self._relief(end) * k
        return {"uv": uv, "rings": rings, "flat": flats, "pit": pits, "end": np.array([x[0], y[0], z[0]])}
