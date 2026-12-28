# SPDX-License-Identifier: GPL-3.0-or-later
"""The shape of the head, drawn as horizontal cross-sections and lofted into one smooth surface.

Each section is the outline of the left half of the head at one height, listed from the middle of the face round to
the middle of the back, in millimetres: (x = out to the side, z = forward). The numbers are standard adult male
measurements (facial breadths and depths, profile landmarks). A spline runs through each outline and then up through
the outlines, so the surface has no seams or lumps. The nose, lips, lids and ears are added on top of this."""

import math

import numpy as np

from . import sdf

AXIS_Z = -75.0

# height: outline points (x, z) front to back
SECTIONS = {
    88: ((0, -5), (21, -8), (38, -16), (51, -30), (62, -54), (66.5, -84), (64, -117), (51, -144), (29, -161), (0, -167)),
    72: ((0, 7), (23, 5), (41, -3), (55, -17), (68, -47), (74.5, -84), (72, -120), (58, -152), (34, -170), (0, -176)),
    55: ((0, 15), (23, 13.5), (41, 7), (54, -5), (68, -38), (75.5, -82), (74.5, -121), (60, -154), (35, -174), (0, -180)),
    38: ((0, 19.5), (22, 18), (40, 12), (53, 2), (64, -22), (73, -60), (76.5, -96), (70, -138), (44, -170), (0, -181)),
    26: ((0, 21), (18, 21), (35, 17.5), (50, 7), (60.5, -14), (70, -55), (76, -96), (70, -136), (43, -167), (0, -178)),
    17: ((0, 19), (14, 20), (30, 19), (46, 10), (58, -10), (68.5, -50), (75, -95), (69, -134), (42, -164), (0, -175)),
    8: ((0, 16), (11, 11.5), (30, 8.5), (45, 6), (58, -10), (68, -50), (74.5, -94), (68, -132), (41, -160), (0, -171)),
    0: ((0, 15), (12, 7), (31, 3), (45, 3), (58, -12), (68, -50), (73, -92), (66, -130), (39, -156), (0, -167)),
    -10: ((0, 16), (13, 11), (30, 11.5), (46, 8.5), (60, -9), (69, -46), (71, -88), (62, -124), (36, -149), (0, -160)),
    -22: ((0, 18), (14, 16), (30, 15), (47, 9.5), (61, -9), (69, -44), (69, -82), (58, -117), (33, -141), (0, -151)),
    -34: ((0, 20), (15, 18.5), (29, 16), (45, 8), (58.5, -11), (66.5, -44), (66, -78), (54, -110), (30, -131), (0, -140)),
    -45: ((0, 22), (14, 21), (28, 16), (43, 7), (55, -11), (63, -42), (63, -74), (50, -103), (27, -122), (0, -130)),
    -57: ((0, 23), (14, 22), (27, 16.5), (40, 7), (52, -12), (60.5, -42), (60, -72), (47, -98), (25, -115), (0, -122)),
    -68: ((0, 22), (13, 21), (26, 14.5), (39, 4.5), (50, -13), (58.5, -42), (57.5, -68), (45, -94), (24, -109), (0, -115)),
    -80: ((0, 18), (13, 17), (25, 12), (38, 2), (48, -14), (56, -40), (55, -64), (43, -88), (23, -101), (0, -106)),
    -91: ((0, 20.5), (13, 19), (25, 13), (36, 2), (45, -14), (51, -38), (50, -62), (39, -84), (21, -95), (0, -99)),
    -101: ((0, 23.5), (13, 21.5), (24, 15), (33, 3), (40, -14), (44, -36), (43, -58), (34, -78), (19, -88), (0, -92)),
    -111: ((0, 20), (11, 18), (20, 11.5), (27, 1), (32, -14), (35, -34), (34, -55), (27, -72), (15, -82), (0, -86)),
    -119: ((0, 8), (8, 6.5), (14, 2), (19, -7), (23, -20), (25, -36), (25, -52), (20, -66), (11, -75), (0, -79)),
}

THETA = np.linspace(0, math.pi, 181)


def natural_spline(x, y, at):
    """A natural cubic spline through (x, y), sampled at `at`; y may have columns."""
    n = len(x)
    h = np.diff(x)
    y = np.asarray(y, float).reshape(n, -1)
    a = np.zeros((n, n))
    b = np.zeros((n, y.shape[1]))
    a[0, 0] = a[-1, -1] = 1
    for i in range(1, n - 1):
        a[i, i - 1], a[i, i], a[i, i + 1] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]
        b[i] = 6 * ((y[i + 1] - y[i]) / h[i] - (y[i] - y[i - 1]) / h[i - 1])
    m = np.linalg.solve(a, b)
    i = np.clip(np.searchsorted(x, at) - 1, 0, n - 2)
    lo, hi = (at - x[i])[:, None], (x[i + 1] - at)[:, None]
    hh = h[i][:, None]
    out = (m[i] * hi**3 + m[i + 1] * lo**3) / (6 * hh) + (y[i] / hh - m[i] * hh / 6) * hi + (y[i + 1] / hh - m[i + 1] * hh / 6) * lo
    return out


def radius_table(adjust):
    """R(height, angle) on a fine grid. `adjust(y, points)` moves a section's points before the splines run."""
    heights = sorted(SECTIONS)
    rows = []
    for y in heights:
        pts = adjust(y, np.array(SECTIONS[y], float))
        angle = np.arctan2(pts[:, 0], pts[:, 1] - AXIS_Z)
        radius = np.hypot(pts[:, 0], pts[:, 1] - AXIS_Z)
        order = np.argsort(angle)
        angle, radius = angle[order], radius[order]
        # mirrored at both ends, so the outline is smooth through the midline
        angle = np.concatenate([-angle[3:0:-1], angle, 2 * math.pi - angle[-2:-5:-1]])
        radius = np.concatenate([radius[3:0:-1], radius, radius[-2:-5:-1]])
        rows.append(natural_spline(angle, radius, THETA)[:, 0])
    ys = np.arange(heights[0], heights[-1] + 0.01, 1.0)
    return ys, natural_spline(np.array(heights, float), np.array(rows), ys)


def loft(adjust):
    """A signed field: negative inside the lofted head. The crown, where sections cannot close, is a rounded dome."""
    ys, table = radius_table(adjust)
    y0, step = ys[0], THETA[1]
    crown = sdf.ellipsoid((0, 40, -82), (76.5, 77, 93))

    def field(p):
        x, y, z = p[:, 0], p[:, 1], p[:, 2] - AXIS_Z
        radial = np.hypot(x, z)
        theta = np.arctan2(np.abs(x), z)
        v = np.clip(y - y0, 0, len(ys) - 1.001)
        u = np.clip(theta / step, 0, len(THETA) - 1.001)
        j, i = v.astype(int), u.astype(int)
        fv, fu = v - j, u - i
        r = (table[j, i] * (1 - fu) + table[j, i + 1] * fu) * (1 - fv) + (table[j + 1, i] * (1 - fu) + table[j + 1, i + 1] * fu) * fv
        value = radial - r
        dome = crown(p)
        top = _smooth(48, 82, y)
        value = value * (1 - top) + dome * top
        # the underside of the chin and jaw, rounded over: low at the front, higher towards the ears
        floor = -119.5 + 30 * _smooth(0.6, 1.75, theta)
        return sdf.smax(value, floor - y, 9.0)

    return field


def _smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)
