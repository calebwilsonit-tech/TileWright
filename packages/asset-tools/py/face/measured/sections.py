# SPDX-License-Identifier: GPL-3.0-or-later
"""The head's anatomy as measured sections, and the smooth surface through them.

Millimetres, origin midway between the centres of the eyeballs, +Y up, +Z forward, the character's left at +X.
Each row below is one curve round the left half of the head, from the middle of the face to the middle of the back. The
numbers were worked out by hand from published adult measurements (Farkas' facial anthropometry, the ANSUR head
survey, and standard cephalometric norms): see REFERENCE for the ones the finished head is checked against."""

import numpy as np

from ..maths import Cubic, chord, smoothstep

# adult men, mean and standard deviation in mm: what the finished neutral head is measured by (see measure.py)
REFERENCE = {
    "head breadth": (152, 6), "head length": (197, 7), "head height (vertex to chin)": (232, 9), "face breadth (bizygomatic)": (140, 6),
    "jaw breadth (bigonial)": (110, 7), "face height (nasion to chin)": (122, 7), "nose height": (54, 4), "nose breadth": (36, 3),
    "nose projection": (19.5, 2.2), "lower face (subnasale to chin)": (71, 6), "upper lip (subnasale to lip line)": (22, 2.5),
    "mouth breadth": (53, 4), "eye fissure length": (31, 1.5), "eye fissure height": (10.5, 1.2), "inner eye distance": (33, 2.7),
    "outer eye distance": (93, 4), "ear height": (63, 4), "ear breadth": (36, 3),
}


def flat(y, *points):
    return [(x, y, z) for x, z in points]


# from the crown down to the hairline and the brow
CRANIUM = [
    flat(112, (0, -47), (10, -49.5), (19, -57), (24.5, -73), (21, -90), (10, -100), (0, -103)),
    flat(104.5, (0, -21), (13, -23), (27.5, -31), (39.6, -46), (46, -68), (45, -88), (31, -110), (16, -122.5), (0, -126.5)),
    flat(92, (0, 0), (14, -1.8), (28, -10), (41, -24), (51, -42), (58, -62), (60.2, -81), (56.4, -104), (39, -127), (20, -139), (0, -143)),
    flat(78, (0, 11.5), (12, 10.4), (25, 4.6), (37, -5.6), (47, -19), (56.6, -38), (63.5, -60), (66.4, -82), (62.5, -110), (46, -138), (24, -153), (0, -157)),
    flat(62, (0, 18.6), (12, 17.5), (24, 12.8), (35, 4.6), (45, -6), (53.6, -21), (62.4, -42), (69.4, -66), (72.4, -88), (68.4, -117), (52, -146), (27.5, -162.5), (0, -167.5)),
    flat(47, (0, 22), (12, 21.1), (24, 16.9), (35, 9.4), (45, -1.4), (53, -15), (60.4, -32), (68.4, -54), (73.6, -75), (75.4, -92), (71.4, -121), (54.6, -150), (29, -168), (0, -173)),
    flat(35, (0, 23.2), (10, 22.7), (20, 20.3), (30, 15.6), (40, 8), (48, -1.6), (54, -12), (60, -26.5), (67, -48.5), (74, -74), (76.3, -93), (72.2, -122), (56, -151), (30, -169.5), (0, -174.5)),
]

# front of each row from the brow to the throat; the back halves are in BACK
FACE = [
    flat(26, (0, 23.6), (8, 23.4), (16, 22.4), (24, 20.8), (32, 17.4), (40, 10.8), (47, 2.5), (52, -6), (57, -18), (63, -36), (70, -58), (75, -78)),
    flat(19, (0, 22.6), (6, 21.8), (12, 20.8), (18, 20.4), (26, 19.8), (34, 17.2), (41, 12.4), (47, 4.5), (52, -4), (57, -16), (63, -34), (70, -57), (75, -78)),
    flat(12, (0, 19.2), (5, 17.8), (10, 16.8), (16, 16.4), (24, 16.2), (32, 15.2), (40, 11.4), (46, 5.4), (51, -2), (56, -12), (62, -29), (69, -54), (74.5, -77)),
    flat(4.5, (0, 18), (4.5, 16.6), (9, 13.2), (14, 10.6), (20, 11), (28, 13.6), (34, 13.6), (41, 9.6), (47, 4), (51, -1), (56, -9.5), (62, -25), (68, -48), (73.5, -74)),
    flat(-4, (0, 21), (4.5, 19), (9, 14.6), (14, 11), (20, 10.8), (28, 13.4), (34, 13.2), (41, 9.6), (48, 3.5), (54, -4.5), (60, -16), (66, -35), (71, -58), (73.5, -78)),
    flat(-13, (0, 26.6), (4.5, 24.2), (9, 19), (14, 14.6), (20, 12.5), (28, 13), (35, 12.4), (42, 9), (49, 3), (55, -5), (61, -16.5), (67, -35), (71, -57), (73, -78)),
    flat(-22, (0, 33), (4.5, 30.4), (9, 24.2), (14, 18.4), (20, 14.8), (28, 14.4), (35, 13.6), (42, 10.4), (49, 4.4), (56, -5), (62, -16.5), (67.5, -33), (71, -54), (72.5, -76)),
    flat(-30, (0, 39), (4.5, 36.6), (8.5, 30.6), (13, 23.4), (19, 17.2), (28, 14.8), (35, 13), (42, 9.2), (49, 2.8), (56, -7), (62, -19), (67, -35), (70, -55), (71.5, -76)),
    [(0, -37, 43.6), (4.5, -37, 42), (8, -37, 37), (11.5, -37, 31), (15.5, -37, 25.6), (18.4, -37, 20.4), (22, -37, 17.4), (28, -37, 15), (35, -37, 12), (42, -37, 7.5), (49, -37, 0), (56, -37, -11), (61.5, -37, -23), (66, -37, -39), (69, -37, -57), (70.5, -37, -76)],
    [(0, -43, 41), (4.5, -43.2, 39.6), (8, -42.8, 37), (12, -42, 33.2), (16, -41.4, 28.4), (18.4, -41.6, 22.8), (20.8, -42.6, 18.6), (27, -43, 15.4), (35, -43, 11.2), (42, -43, 6), (49, -43, -2), (55.5, -43, -13), (61, -43, -25.5), (65.3, -43, -41), (68.3, -43, -58.5), (69.8, -43, -76)],
    [(0, -47, 33.6), (4, -47, 31.8), (8, -46.4, 28.8), (12, -45.9, 26), (15.6, -45.5, 23.8), (17.7, -45.7, 21), (21, -47, 18.8), (27, -47.5, 15.6), (35, -47.5, 10.4), (42, -47.5, 4.6), (49, -47.5, -4), (55, -47.5, -15), (60, -47.5, -27), (64.5, -47.5, -43), (67.5, -47.5, -60), (69, -47.5, -77)],
    flat(-49.6, (0, 28.6), (4, 28.2), (8, 26.9), (12, 25), (16, 22.7), (21, 19.4), (27, 15.8), (35, 9.8), (42, 3.6), (49, -5.4), (54.6, -16), (59.2, -29), (63, -45), (65.8, -62), (67.4, -78)),
    flat(-56, (0, 27.8), (4, 27.9), (8, 27.2), (12, 25.7), (16, 23.6), (21, 20.2), (27, 15.8), (35, 9.1), (42, 2.4), (48.6, -7), (53.6, -18), (58, -32), (61.4, -48), (64, -64), (66, -79)),
    flat(-63, (0, 29.2), (5, 29), (10, 27.7), (15, 25.4), (20, 22.2), (24, 19), (28, 15.6), (35, 8.8), (42, 0.8), (47.6, -8.4), (52.8, -21), (56.8, -35), (59.8, -50), (62.4, -66), (64.8, -80)),
    flat(-71, (0, 28), (5, 27.7), (10, 26.2), (15, 23.8), (20, 20.4), (24, 17.2), (28, 14), (35, 7.6), (42, -0.7), (48, -10.4), (53, -22), (57, -36), (60, -51), (62.4, -67), (64.6, -81)),
    flat(-80, (0, 25.6), (5, 25.3), (10, 24), (15, 21.6), (20, 18.3), (26, 13.6), (34, 6.2), (41, -2.8), (47, -14), (51.5, -26), (55, -40), (57.6, -55), (60, -69), (62.8, -82)),
    [(0, -88, 21.8), (5, -88, 21.7), (10, -88, 20.8), (15, -88, 18.6), (20, -88, 15.3), (26, -88, 10.4), (34, -88, 2.4), (40, -88, -6), (45.5, -87.8, -17), (50, -87, -30), (53.2, -86, -44), (55.6, -83.5, -57.5), (57, -79, -70), (59.4, -74, -83)],
    [(0, -97, 23.6), (5, -97, 23.2), (10, -97, 21.4), (15, -97, 17.9), (20, -97, 13.2), (26, -96.8, 6.2), (32, -96.6, -2), (38, -96, -12.5), (43.5, -94.5, -25), (48, -92, -39), (51.6, -88.5, -53), (54, -84, -65), (56, -80, -75), (58, -78, -85)],
    [(0, -106, 24), (5, -106, 23.2), (10, -106, 20.4), (15, -106, 15.6), (20, -106, 9.2), (26, -105.5, 0.4), (32, -104, -10), (38, -101.6, -21), (43.5, -98.4, -33), (48, -94.6, -45), (51, -91, -56.5), (53, -87, -67), (55, -84, -77), (57, -83, -87)],
    [(0, -114, 20), (5, -114, 19), (10, -113.8, 15.4), (15, -113, 9.4), (20, -111.8, 1.6), (26, -109.6, -8), (32, -106.8, -18), (37.6, -103.6, -28.5), (42.6, -100, -39), (46.6, -96, -49.5), (49.8, -92.5, -60), (52.4, -89.5, -70), (55, -87.5, -80), (57.6, -88, -89)],
    [(0, -119, 10.5), (5, -119, 9.2), (10, -118.4, 5.4), (15, -117.2, -1), (20, -115.6, -9), (26, -112.8, -18.5), (31.5, -110, -28), (36.5, -106.8, -37), (41, -103.4, -46), (45, -99.8, -55), (48.4, -96.6, -64), (51.2, -94.2, -73), (54, -93, -82), (57, -93, -91)],
    [(0, -122, -6), (7, -121.8, -7.6), (14, -120.8, -13), (21, -118.8, -21), (28, -116, -30.5), (34, -112.8, -40), (39, -109.4, -49.5), (43.6, -106, -59), (47.8, -103, -68.5), (51.6, -100.4, -78), (54.6, -99, -86), (57, -98.6, -93)],
    [(0, -126, -20.5), (8, -126, -22), (16, -125, -27), (24, -123, -35), (32, -120.4, -45), (39, -117, -55.5), (45, -113, -66), (50, -109.4, -76.5), (54, -106.4, -87), (56.6, -105, -95)],
    [(0, -136, -29), (10, -136, -30.6), (20, -135, -35.6), (30, -132.6, -43.6), (40, -129, -54.5), (48, -125, -67), (54, -120.4, -82), (57, -117, -96)],
    [(0, -149, -28), (6, -149, -29.6), (12, -149, -33), (22, -148, -38), (32, -146, -46), (42, -143, -57.5), (50, -139, -71), (55.4, -135, -85), (57.6, -132, -98)],
    [(0, -164, -31.5), (8, -164, -33), (16, -164, -36.4), (26, -163, -43), (36, -161.5, -52.5), (46, -159, -65), (53.6, -156, -79.5), (58, -153, -94), (59.4, -152, -102)],
    [(0, -183, -36), (9, -183, -37), (18, -183, -40.5), (28, -182, -47), (38, -181, -56), (48, -180, -68), (57, -178, -83), (63.6, -176, -98), (65.6, -175, -107)],
    [(0, -205, -41), (9, -205, -41.6), (18, -205, -45), (28, -205, -51), (39, -205, -60), (51, -205, -73), (64, -204, -89), (76, -203, -105), (79, -203, -113)],
]

# (row, the middle of the back (y, z), then x and z behind the ear, at the back corner, and beside the middle)
BACK = [
    (0, 26, -175, (76.5, -93), (72, -122), (56, -151), (30, -169.5)),
    (1, 19, -175.5, (76.2, -93), (71.6, -122), (55.6, -151), (30, -170)),
    (2, 12, -175.5, (75.6, -93), (71, -122), (55, -150), (30, -169.5)),
    (3, 4.5, -175, (75, -93), (70, -122), (54, -149.5), (29, -169)),
    (4, -4, -173, (74.2, -94), (69, -122), (53, -148.5), (28, -167)),
    (6, -21, -165, (72, -94), (65, -120), (49, -143.5), (26, -159)),
    (8, -35, -152, (69, -94), (60, -117), (45, -135.5), (24, -147.5)),
    (10, -44, -143.6, (66, -94), (56.4, -114.5), (42, -130), (22, -140)),
    (12, -53, -138, (63.6, -94), (52.6, -112), (39, -126), (20.5, -135)),
    (14, -62, -134, (62, -94), (50, -110.5), (37, -123), (19.4, -131.5)),
    (16, -71, -132, (59.6, -95), (49.4, -110), (36.6, -121.5), (19.2, -129.6)),
    (18, -81, -131.4, (57.6, -96), (49, -110), (36.6, -121.2), (19.2, -129)),
    (20, -91, -131.6, (56.4, -98), (48.8, -110.5), (36.8, -121.5), (19.4, -129.2)),
    (22, -102, -132.2, (56, -100), (49, -111.5), (37.4, -122), (20, -129.8)),
    (23, -112, -133, (56.4, -102), (49.6, -112.5), (38, -123), (20.4, -130.6)),
    (24, -128, -134.6, (57.4, -104), (51, -114), (39.4, -124.6), (21, -132)),
    (25, -148, -137, (60, -107), (54.6, -117), (42, -127.4), (22.4, -134.6)),
    (26, -174, -141.6, (67, -112), (62, -122), (48, -132.4), (25, -139)),
    (27, -203, -147.6, (80.6, -118), (76, -128), (58, -138.5), (30, -145)),
]

STATIONS = np.array([0, 4, 8, 12, 16, 20.5, 25.5, 31, 37, 43, 49, 55.0])
AROUND = 13  # further stations, evenly from there to the back


def _rows(f):
    rows = [np.array(r, float) for r in CRANIUM]
    index = np.array([b[0] for b in BACK], float)
    table = np.array([[b[1], b[2]] + [c for p in b[3:] for c in p] for b in BACK], float)
    for i, front in enumerate(FACE):
        y, z, *corners = (np.interp(i, index, table[:, k]) for k in range(table.shape[1]))
        side = front[-1]
        behind = [(corners[2 * k], side[1] + (y - side[1]) * s, corners[2 * k + 1]) for k, s in enumerate((0.16, 0.45, 0.74, 0.93))]
        rows.append(np.array(front + behind + [(0, y, z)], float))
    return [settle(r, f) for r in rows]


def settle(p, f):
    """The face settings, as movements of the measured points. Works on any points, so eyes, lips and strokes follow too."""
    p = np.array(p, float)
    x, y, z = p[..., 0].copy(), p[..., 1].copy(), p[..., 2].copy()
    front = smoothstep(-95, -30, z)
    low = smoothstep(-52, -92, y) * smoothstep(-150, -118, y)
    mid = np.exp(-(((y + 26) / 20) ** 2))
    side = smoothstep(18, 50, x)
    p[..., 0] = x * (f["width"] + (f["jawWidth"] - 1) * low + (f["cheekbones"] - 1) * 0.4 * mid * side)
    muzzle = np.exp(-(((y + 68) / 20) ** 2)) * front * np.exp(-((x / 30) ** 2))
    p[..., 2] += (f["muzzle"] - 1) * 6 * muzzle
    chin = smoothstep(-82, -104, y) * smoothstep(-136, -116, y) * np.exp(-((x / 26) ** 4)) * smoothstep(-25, 10, z)
    p[..., 0] *= 1 + (f["chinWidth"] - 1) * chin
    p[..., 2] += f["chinForward"] * chin
    p[..., 1] -= f["chinLength"] * smoothstep(-74, -112, y) * smoothstep(-60, 0, z)
    p[..., 2] += (f["cheekFullness"] - 1) * 9 * np.exp(-(((x - 38) / 15) ** 2) - ((y + 52) / 22) ** 2) * front
    # full cheeks also round out sideways, above the jaw
    p[..., 0] += (f["cheekFullness"] - 1) * 11 * smoothstep(22, 52, x) * smoothstep(-22, -52, y) * smoothstep(-112, -72, y) * smoothstep(-95, -45, z)
    p[..., 2] += (f["browRidge"] - 1) * 3.4 * np.exp(-(((x - 15) / 19) ** 2) - ((y - 21) / 7) ** 2) * front
    p[..., 2] += (f["foreheadSlope"]) * smoothstep(20, 90, y) * front
    nose = smoothstep(17.5, 9, x) * smoothstep(9, -2, y) * smoothstep(-52, -44, y) * smoothstep(8, 16, z)
    p[..., 2] += (f["noseProjection"] - 1) * np.maximum(z - 20, 0) * nose
    p[..., 2] += (f["noseBridge"] - 1) * 7 * np.exp(-(((y + 8) / 13) ** 2)) * smoothstep(12, 2, x) * front
    wide = smoothstep(26, 16, x) * smoothstep(4, -30, y) * smoothstep(-56, -48, y) * smoothstep(6, 14, z)
    p[..., 0] *= 1 + (f["noseWidth"] - 1) * wide
    p[..., 1] += (1 - f["noseLength"]) * 14 * np.exp(-(((y + 40) / 13) ** 2)) * smoothstep(24, 12, x) * front
    neck = smoothstep(-112, -140, y)
    axis = -84.0
    p[..., 0] *= 1 + (f["neck"] - 1) * neck
    p[..., 2] = np.where(True, p[..., 2] + (f["neck"] - 1) * neck * (p[..., 2] - axis), 0)
    return p


def fair(knots, values, strength):
    """Take the wobble out of measured columns: the smoothest curve that stays near them. `strength` may vary per knot."""
    n = len(knots)
    h = np.diff(knots)
    bend = np.zeros((n, n))
    for i in range(1, n - 1):
        a, b = h[i - 1], h[i]
        row = np.zeros(n)
        row[i - 1], row[i], row[i + 1] = 2 / (a * (a + b)), -2 / (a * b), 2 / (b * (a + b))
        bend += np.outer(row, row) * strength[i] * (a + b) / 2
    flat = values.reshape(n, -1)
    return np.linalg.solve(np.eye(n) + bend, flat).reshape(values.shape)


class Head:
    """The surface: `at(u, v)` gives points for u in -1..1 round the head (0 the middle of the face, +-1 the back) and v by row."""

    def __init__(self, f):
        self.f = f
        rows = _rows(f)
        table = []
        for r in rows:
            line = Cubic(chord(r), r)
            t = np.linspace(0, line.t[-1], 1200)
            fine = line(t)
            widest = fine[:, 0].argmax()
            size = min(1.0, fine[widest, 0] / 70.0)
            grow = np.maximum.accumulate(fine[: widest + 1, 0])
            front = np.interp(STATIONS * size, grow, t[: widest + 1])
            length = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(fine, axis=0), axis=1))])
            start = np.interp(front[-1], t, length)
            rest = np.interp(np.linspace(start, length[-1], AROUND + 1)[1:], length, t)
            table.append(line(np.concatenate([front, rest])))
        half = np.array(table)  # rows, stations, 3
        half[:, 0, 0] = half[:, -1, 0] = 0
        crown = np.array([0, 115.5, -73.0])
        first = half[0]
        # the crown is one point; a ring close round it keeps the surface round there
        ring = crown + (first - crown) * 0.42
        ring[:, 1] = 115.0
        half = np.concatenate([ring[None], half])
        self.rows = len(half)
        half = self._fair(half)
        mirror = half[:, 1:-1][:, ::-1] * np.array([-1, 1, 1])
        full = np.concatenate([half[:, -1:], mirror, half], axis=1)
        self.stations = half.shape[1]
        # knots: average spacing over all rows, so the surface has no kinks across them
        s = np.arange(self.stations, dtype=float)
        gap = np.linalg.norm(np.diff(half[6:26], axis=1), axis=2).mean(0) ** 0.75
        s = np.concatenate([[0], np.cumsum(gap)])
        self.u = s / s[-1]
        self.uk = np.concatenate([-self.u[::-1], self.u[1:]])
        gap = np.linalg.norm(np.diff(half[:, :14], axis=0), axis=2).mean(1) ** 0.75
        v = np.concatenate([[0], np.cumsum(gap)])
        self.vk = v / v[-1]
        self.table = full
        self.along = Cubic(self.vk, full)  # (v) -> every station
        self.crown = crown

    def _fair(self, half):
        rows, stations = half.shape[:2]
        v = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(half[:, 8:20], axis=0), axis=2).mean(1))])
        for _ in range(2):
            for s in range(stations):
                # the middle of the face keeps its measured forms; the sides and the skull are smooth
                loose = 4 + 160 * smoothstep(6, 15, s)
                mid = half[:, s, 1]
                inside = smoothstep(44, 28, mid) * smoothstep(-150, -124, mid)
                strength = loose * inside + 700 * (1 - inside)
                half[:, s] = fair(v, half[:, s], strength)
            for r in range(rows):
                full = np.concatenate([half[r, :0:-1] * (-1, 1, 1), half[r]])
                gap = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(full, axis=0), axis=1))])
                full = fair(gap, full, np.full(len(full), 2.0 if 8 < r < 32 else 30.0))
                half[r, 1:-1] = full[stations : 2 * stations - 2]
        return half

    def at(self, u, v):
        """Points for paired u and v."""
        u, v = np.asarray(u, float).ravel(), np.asarray(v, float).ravel()
        u = (u + 1) % 2 - 1
        # one spline per distinct v would be slow; the tensor product is linear, so do rows first with weights
        out = np.empty((len(u), 3))
        basis = self._basis
        for k in range(0, len(u), 8192):
            wu, wv = basis(self.uk, u[k : k + 8192], True), basis(self.vk, v[k : k + 8192], False)
            out[k : k + 8192] = np.einsum("nj,jid,ni->nd", wv, self.table, wu, optimize=True)
        return out

    _cache = {}

    def _basis(self, knots, x, loop):
        """Weights of every knot at x: the interpolating spline is linear in its values."""
        key = (len(knots), loop, float(knots[1]))
        spline = Head._cache.get(key)
        if spline is None:
            unit = np.eye(len(knots))
            if loop:
                unit[-1] = unit[0] = 0
                unit[0, 0] = unit[-1, 0] = 1
                unit[-1, -1] = 0
            spline = Head._cache[key] = Cubic(knots, unit, loop)
        return spline(x)

    def normal(self, u, v, step=1.5e-3):
        u, v = np.asarray(u, float).ravel(), np.asarray(v, float).ravel()
        du = self.at(u + step, v) - self.at(u - step, v)
        dv = self.at(u, np.minimum(v + step, 1)) - self.at(u, np.maximum(v - step, 0))
        n = np.cross(dv, du)
        return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
