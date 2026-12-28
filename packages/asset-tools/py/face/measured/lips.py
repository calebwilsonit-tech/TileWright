# SPDX-License-Identifier: GPL-3.0-or-later
"""The eyelids' and the lips' own curves: the few lines a face is recognised by, each drawn through measured points."""

import numpy as np

from ..maths import Cubic, bell, chord, smoothstep

EYE = np.array([31.6, 0.0, 0.0])  # the left eyeball's centre
EYE_RADIUS = 12.0
CORNEA_RADIUS, CORNEA_CENTRE = 7.9, 5.3  # the clear front of the eye is a smaller ball set forward: its apex is at 13.2
IRIS = 5.95
LID = 1.9  # how thick the edge of a lid is
MOUTH = -71.0

UPPER_LID = [(-14.6, -1.8), (-13.0, -0.6), (-10.5, 1.15), (-6.5, 2.75), (-1.2, 3.6), (4.4, 3.4), (9.2, 2.35), (12.2, 1.0), (13.9, -0.1)]
LOWER_LID = [(-14.6, -1.8), (-13.0, -2.6), (-10.5, -3.2), (-6, -4.4), (0, -5.4), (5, -5.4), (9.2, -4.0), (12.2, -1.7), (13.9, -0.1)]


def globe(direction):
    """How far the eyeball's surface is from its centre in each direction (unit vectors, +Z the way it looks)."""
    c = np.clip(direction[..., 2], -1, 1)
    s2 = 1 - c**2
    inside = CORNEA_RADIUS**2 - CORNEA_CENTRE**2 * s2
    cornea = np.where((inside > 0) & (c > 0), CORNEA_CENTRE * c + np.sqrt(np.maximum(inside, 0)), 0)
    k = 0.25
    h = np.maximum(k - np.abs(cornea - EYE_RADIUS), 0) / k
    return np.maximum(cornea, EYE_RADIUS) + h * h * k * 0.25


class Lids:
    """The edges of the left eye's lids. `s` runs from the inner corner (0) to the outer one (1)."""

    def __init__(self, f):
        self.size = f["eyeSize"]
        tilt = f["eyeTilt"] - 1.6
        def line(points):
            p = np.array(points, float) * self.size
            p[:, 1] += tilt * (p[:, 0] / 28.5 + 0.5)
            return p
        up, low = line(UPPER_LID), line(LOWER_LID)
        mid = (up + low) / 2
        up[:, 1] = mid[:, 1] + (up[:, 1] - mid[:, 1]) * f["eyeOpen"]
        low[:, 1] = mid[:, 1] + (low[:, 1] - mid[:, 1]) * (0.4 + 0.6 * f["eyeOpen"])
        t = np.linspace(0, 1, 400)
        self.x, self.up, self.low = [], None, None
        table = []
        for p in (up, low):
            c = Cubic(chord(p), p)
            table.append(c(t * c.t[-1]))
        self.xs = np.linspace(up[0, 0], up[-1, 0], 400)
        self.up = np.interp(self.xs, table[0][:, 0], table[0][:, 1])
        self.low = np.interp(self.xs, table[1][:, 0], table[1][:, 1])

    def x_of(self, s):
        return self.xs[0] + (self.xs[-1] - self.xs[0]) * np.asarray(s, float)

    def y_of(self, s, top):
        x = self.x_of(s)
        return np.where(top, np.interp(x, self.xs, self.up), np.interp(x, self.xs, self.low))

    def closed(self, s):
        """Where the lids meet: low, because the upper one does nearly all the moving."""
        s = np.asarray(s, float)
        x = self.x_of(s)
        ends = self.up[0] + (self.up[-1] - self.up[0]) * s
        dip = np.interp(x, self.xs, self.low)
        return dip * 0.82 + ends * 0.18

    def edge(self, x, y, out=0.0):
        """The point of the lid edge at (x, y), `out` further from the eye than its wet side. Relative to the eye's centre."""
        x, y = np.asarray(x, float), np.asarray(y, float)
        d = np.stack([x, y, np.sqrt(np.maximum(150.0 - x**2 - y**2, 1.0))], axis=-1)
        r = globe(d / np.linalg.norm(d, axis=-1, keepdims=True)) + 0.12 + out
        ball = np.sqrt(np.maximum(r**2 - x**2 - y**2, 0.0))
        # at its corners the opening is wider than the ball: there the lids hold on to the sides of the socket
        hold = np.interp(x, [self.xs[0], self.xs[0] + 4, 0, self.xs[-1] - 3, self.xs[-1]], [5.2 + out * 0.9, 5.4 + out * 0.9, -20, 3.4 + out * 0.8, 3.0 + out * 0.8])
        k = 1.2
        h = np.maximum(k - np.abs(ball - hold), 0) / k
        return np.stack([x, y, np.maximum(ball, hold) + h * h * k * 0.25], axis=-1)


class Lips:
    """The closed mouth. `s` runs from the right corner (-1) to the left one (1)."""

    def __init__(self, f):
        self.half = 25.2 * f["mouthWidth"]
        self.fu, self.fl = f["upperLip"], f["lowerLip"]
        self.push = (f["muzzle"] - 1) * 6

    def line(self, s):
        """Where the lips meet."""
        a = np.abs(np.asarray(s, float))
        y = MOUTH - 0.7 * bell(a, 0.17) + 0.55 * bell(a - 0.36, 0.2) + 0.25 * a**5
        z = 25.6 - 2.2 * a**2 - 9.6 * a**3.2
        return np.stack([np.asarray(s, float) * self.half, y, z + self.push * (1 - a**2)], axis=-1)

    def border(self, s, top):
        """The edge of the red of the lips."""
        s = np.asarray(s, float)
        a = np.abs(s)
        p = self.line(s)
        close = 1 - smoothstep(0.55, 1.0, a) * 0.0
        rise = np.interp(a, np.linspace(0, 1, 11), [6.9, 7.5, 7.9, 7.5, 6.8, 5.9, 4.85, 3.7, 2.5, 1.3, 0.35])
        fall = np.interp(a, np.linspace(0, 1, 11), [8.7, 8.75, 8.7, 8.35, 7.7, 6.8, 5.6, 4.2, 2.75, 1.35, 0.35])
        p[..., 1] += np.where(top, rise * self.fu, -fall * self.fl) * close
        p[..., 2] += np.where(top, 3.3 * (1 - a**1.7), 0.5 * (1 - a**2))
        return p

    def roll(self, s, top, t):
        """A point of the red: t = 0 on its border, 1 on the line where the lips meet. Full in the middle, turned in at the line."""
        s = np.asarray(s, float)
        a = np.abs(s)
        p, q = self.border(s, top), self.line(s)
        out = p * (1 - t) + q * t
        round_ = np.clip(1 - a**2.6, 0, 1)
        # the upper lip has a middle bead and two flanks; the lower one two soft pads either side of the middle
        plump = np.where(top, 1.75 * self.fu * (1 + 0.24 * bell(a, 0.13)), 3.5 * self.fl * (1 + 0.1 * bell(a - 0.27, 0.17) - 0.05 * bell(a, 0.1)))
        swell = np.sin(np.pi * np.clip(t, 0, 1) ** np.where(top, 0.95, 1.05)) ** 0.8
        out[..., 2] += plump * swell * round_
        # near the line the red turns under, so its slope runs back into the mouth
        turn = smoothstep(0.62, 1.0, t)
        out[..., 1] += np.where(top, -1, 1) * 0.9 * turn * (1 - turn) * 2 * round_
        return out
