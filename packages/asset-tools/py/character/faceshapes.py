# SPDX-License-Identifier: GPL-3.0-or-later
"""The 52 ARKit face shapes, each written as a movement of the face's own regions.

Offsets are in the head's millimetres. "Left" is the character's left, +X. The lids swing round the eyeball they rest
on, so closing them can never push them through it."""

import math

import numpy as np

from . import geometry as g
from . import head

SIDED = (
    "browDown", "browOuterUp", "cheekSquint", "eyeBlink", "eyeLookDown", "eyeLookIn", "eyeLookOut", "eyeLookUp", "eyeSquint", "eyeWide",
    "mouthDimple", "mouthFrown", "mouthLowerDown", "mouthPress", "mouthSmile", "mouthStretch", "mouthUpperUp", "noseSneer",
)
SINGLE = (
    "browInnerUp", "cheekPuff", "jawForward", "jawLeft", "jawOpen", "jawRight", "mouthClose", "mouthFunnel", "mouthLeft", "mouthPucker",
    "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "tongueOut",
)
ARKIT = tuple(sorted([f"{n}{s}" for n in SIDED for s in ("Left", "Right")] + list(SINGLE)))

JAW_PIVOT = np.array([0.0, -14.0, -84.0])
JAW_ANGLE = math.radians(14.0)


def jaw_open(points, weight, amount=1.0):
    """How far each point moves when the jaw swings down and a little forward."""
    angle = JAW_ANGLE * amount * weight
    d = points - JAW_PIVOT
    y = d[:, 1] * np.cos(angle) - d[:, 2] * np.sin(angle)
    z = d[:, 1] * np.sin(angle) + d[:, 2] * np.cos(angle)
    out = np.stack([np.zeros(len(points)), y - d[:, 1], z - d[:, 2]], axis=1)
    out[:, 2] += 7.5 * amount * weight
    return out


def gauss(points, centre, radii):
    return np.exp(-np.sum(((points - np.asarray(centre)) / np.asarray(radii)) ** 2, axis=1))


class Tags:
    """What each point of the face is: how much it belongs to the upper lip or lower, the jaw and the lids."""

    def __init__(self, f, points, attr):
        n = len(points)
        seam, _, _ = head.lip_curves(f)
        half = 26.5 * f["mouthWidth"]
        u_near = np.clip(points[:, 0] / half, -1, 1)
        line = seam(u_near)
        region = [a["region"] for a in attr]
        x, y, z = points[:, 0], points[:, 1], points[:, 2]

        # above or below the mouth: a soft split in open skin, exact on the lips
        up = g.smoothstep(-6, 6, y - line[:, 1])
        lips = np.zeros(n)
        for i, a in enumerate(attr):
            r = region[i]
            if r not in ("muzzle", "lip", "mouth"):
                continue
            flag = 1.0 if a.get("upper") else 0.0
            u = abs(a.get("u", 0.0))
            corner = float(g.smoothstep(0.8, 1.0, u))
            exact = flag + (0.5 - flag) * corner
            share = float(g.smoothstep(0.2, 0.9, a.get("t", 1.0))) if r == "muzzle" else 1.0
            up[i] = up[i] * (1 - share) + exact * share
            lips[i] = 1.0 if r == "lip" else (0.6 if r == "mouth" else share * 0.4)
        self.up = up
        self.lips = lips

        # the jaw: everything under a line from the mouth corners to the ears, fading out into the neck
        rise = g.smoothstep(12, -80, z)
        boundary = head.MOUTH_LINE + rise * 34
        skin = g.smoothstep(16, -20, y - boundary)
        jaw = skin.copy()
        near = np.exp(-((x / (half * 1.25)) ** 6) - ((y - head.MOUTH_LINE) / 22) ** 2) * (z > -25)
        jaw = jaw * (1 - near) + (1 - up) * near
        for i, a in enumerate(attr):
            if region[i] in ("lip", "mouth"):
                u = abs(a.get("u", 0.0))
                flag = 0.0 if a.get("upper") else 1.0
                jaw[i] = flag + (0.42 - flag) * float(g.smoothstep(0.7, 1.0, u))
                if a.get("depth", 0) >= 0.95:
                    jaw[i] = 0.42
        under = g.smoothstep(-102, -162, y) + g.smoothstep(-84, -150, y) * g.smoothstep(4, -52, z)
        self.jaw = np.clip(jaw * (1 - np.clip(under, 0, 1)), 0, 1)

        self.lid = np.array([a.get("lid", 0.0) for a in attr])
        self.lid_top = np.array([bool(a.get("top", False)) for a in attr])
        self.lid_side = np.array([a.get("side", 0) if "lid" in a else 0 for a in attr])
        self.lid_u = np.array([a.get("u", 0.0) if "lid" in a else 0.0 for a in attr])


def _closed_line(f, u):
    return -1.0 + f["eyeTilt"] * u - 2.1 * np.sin(math.pi * np.clip(u, 0, 1))


def _elevation(p):
    return np.arctan2(p[..., 1], np.hypot(p[..., 0], p[..., 2]))


def lids(f, points, tags, side, upper, lower):
    """Offsets for one eye's lids: `upper` and `lower` are how much of the way to closed each one goes."""
    out = np.zeros_like(points)
    mine = tags.lid_side == side
    if not mine.any():
        return out
    ex = f["eyeSpacing"] / 2
    centre = np.array([side * ex, 0, 0])
    p = points[mine] - centre
    u = tags.lid_u[mine]
    top = tags.lid_top[mine]
    weight = tags.lid[mine]
    _, up_line, low_line = head._eye_outline(f)
    closed = _elevation(head.margin_point(f, u, _closed_line(f, u)))
    edge = _elevation(head.margin_point(f, u, np.where(top, up_line(u), low_line(u))))
    swing = (closed - edge + np.where(top, -0.012, 0.012)) * np.where(top, upper, lower) * weight
    radius = np.linalg.norm(p, axis=1)
    elevation = _elevation(p)
    flat = np.hypot(p[:, 0], p[:, 2])
    heading = p[:, [0, 2]] / np.maximum(flat, 1e-9)[:, None]
    new = elevation + swing
    # the upper lid slides just outside the lower one where they meet
    radius2 = radius + np.where(top, 0.25, 0.0) * np.clip(upper, 0, 1) * weight
    moved = np.stack([heading[:, 0] * np.cos(new) * radius2, np.sin(new) * radius2, heading[:, 1] * np.cos(new) * radius2], axis=1)
    out[mine] = moved - p
    return out


def look(points, centre, up=0.0, out_=0.0):
    """An eyeball (or anything on it) turned `up` and `out_` radians about its centre."""
    p = points - centre
    ca, sa = math.cos(out_), math.sin(out_)
    x, z = p[:, 0] * ca + p[:, 2] * sa, -p[:, 0] * sa + p[:, 2] * ca
    cb, sb = math.cos(up), math.sin(up)
    y, z = p[:, 1] * cb + z * sb, -p[:, 1] * sb + z * cb
    return np.stack([x, y, z], axis=1) - p


def face_shapes(f, points, attr, normals):
    """{name: (n, 3) offsets} for the head's skin."""
    t = Tags(f, points, attr)
    n = len(points)
    half = 26.5 * f["mouthWidth"]
    ex = f["eyeSpacing"] / 2
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    seam, _, _ = head.lip_curves(f)
    line = seam(np.clip(x / half, -1, 1))
    up, low = t.up, 1 - t.up
    front = g.smoothstep(-45, -15, z)
    skin_only = 1 - np.clip(t.lid * 1.2, 0, 1)
    zero = lambda: np.zeros((n, 3))  # noqa: E731

    def move(weight, vector):
        return weight[:, None] * np.asarray(vector, float)[None, :]

    mouth = np.exp(-((x / (half * 1.35)) ** 4) - ((y - head.MOUTH_LINE) / 19) ** 2) * front
    lip_band = np.exp(-(((y - line[:, 1]) / 9.0) ** 2)) * np.exp(-((x / (half * 1.05)) ** 6)) * front

    out = {}
    out["jawOpen"] = jaw_open(points, t.jaw)
    out["jawForward"] = move(t.jaw, (0, 0, 6.5))
    out["jawLeft"] = move(t.jaw, (6.5, 0, 0))
    out["jawRight"] = move(t.jaw, (-6.5, 0, 0))
    closing = out["jawOpen"]
    # laid over jawOpen this keeps the lips together: whatever the jaw took down with it comes back up
    held = np.exp(-(((y - line[:, 1]) / 17.0) ** 4)) * np.exp(-((x / (half * 1.1)) ** 6)) * front
    out["mouthClose"] = -closing * (held * np.clip(low * 2, 0, 1) * np.clip(t.lips + 0.6 * held, 0, 1))[:, None]

    for side, name in ((1, "Left"), (-1, "Right")):
        corner = gauss(points, (side * half, head.MOUTH_LINE, 12), (15, 13, 22)) * front
        wide = gauss(points, (side * half * 0.9, head.MOUTH_LINE, 12), (21, 19, 26)) * front
        half_side = g.smoothstep(-9, 9, side * x)
        cheek = gauss(points, (side * 34, -38, 4), (19, 17, 30)) * skin_only

        out[f"mouthSmile{name}"] = move(corner, (side * 4.6, 7.2, -5.0)) + move(wide, (side * 1.2, 1.2, -0.8)) + move(cheek, (side * 0.8, 3.4, 1.8))
        out[f"mouthFrown{name}"] = move(corner, (side * 1.6, -9.0, -2.0)) + move(wide, (0, -2.0, 0))
        out[f"mouthDimple{name}"] = move(corner, (side * 3.6, 0.4, -4.5))
        out[f"mouthStretch{name}"] = move(corner, (side * 6.0, -2.6, -3.6)) + move(wide * low, (side * 1.2, -1.6, -0.5))
        press = lip_band * half_side
        out[f"mouthPress{name}"] = move(press * up, (0, -1.1, -1.4)) + move(press * low, (0, 1.6, -1.4)) + move(corner, (side * 1.0, 0, -0.6))
        upper = gauss(points, (side * 11, head.MOUTH_LINE + 9, 26), (13, 13, 22)) * up
        out[f"mouthUpperUp{name}"] = move(upper, (side * 0.4, 5.2, -0.6)) + move(gauss(points, (side * 13, -42, 28), (9, 11, 14)), (0, 1.4, 0))
        lower = gauss(points, (side * 11, head.MOUTH_LINE - 9, 22), (14, 13, 22)) * low
        out[f"mouthLowerDown{name}"] = move(lower, (side * 0.5, -5.4, -0.4))

        out[f"noseSneer{name}"] = (
            move(gauss(points, (side * 12, -31, 30), (9, 12, 16)), (side * 0.8, 3.8, 0.4))
            + move(gauss(points, (side * 8, -14, 22), (8, 11, 14)) * skin_only, (0, 1.8, 0.6))
            + move(gauss(points, (side * 11, -56, 27), (10, 9, 16)) * up, (0, 1.9, 0))
        )
        out[f"cheekSquint{name}"] = move(gauss(points, (side * 36, -26, 6), (19, 13, 26)), (side * 0.3, 3.8, 1.4)) + lids(f, points, t, side, 0.0, 0.3)

        # brows: a band above the eye, which leaves the lids where they are
        def brow(cx, rx):
            return gauss(points, (side * cx, 20, 14), (rx, 12, 26)) * skin_only

        out[f"browDown{name}"] = move(brow(ex - 4, 19), (-side * 1.6, -4.8, 0.6)) + lids(f, points, t, side, 0.12, 0.0)
        out[f"browOuterUp{name}"] = move(brow(ex + 13, 14), (0, 6.0, -0.4))

        # both edges travel to a line in the lower third of the eye, so the upper lid does nearly all the work
        out[f"eyeBlink{name}"] = lids(f, points, t, side, 1.0, 1.0) + move(brow(ex, 20), (0, -0.7, 0))
        out[f"eyeSquint{name}"] = lids(f, points, t, side, 0.2, 0.55) + move(gauss(points, (side * 34, -22, 8), (18, 10, 22)) * skin_only, (0, 1.4, 0.5))
        out[f"eyeWide{name}"] = lids(f, points, t, side, -0.34, -0.1)
        out[f"eyeLookUp{name}"] = lids(f, points, t, side, -0.26, 0.2)
        out[f"eyeLookDown{name}"] = lids(f, points, t, side, 0.42, -0.2)
        near = gauss(points, (side * ex, 0, 14), (15, 9, 14)) * np.clip(t.lid * 1.4, 0, 1)
        out[f"eyeLookIn{name}"] = move(near, (-side * 0.9, 0, 0.0))
        out[f"eyeLookOut{name}"] = move(near, (side * 0.9, 0, 0.0))

    inner = gauss(points, (9, 20, 16), (13, 12, 26)) + gauss(points, (-9, 20, 16), (13, 12, 26))
    out["browInnerUp"] = move(np.clip(inner, 0, 1) * skin_only, (0, 6.2, 0))

    puff = (gauss(points, (33, -55, 4), (17, 17, 34)) + gauss(points, (-33, -55, 4), (17, 17, 34))) * (1 - t.lips)
    out["cheekPuff"] = normals * (puff * 10.0)[:, None] + move(lip_band, (0, 0, 2.0))

    out["mouthLeft"] = move(mouth, (7.5, 0.4, -1.0))
    out["mouthRight"] = move(mouth, (-7.5, 0.4, -1.0))
    pucker = zero()
    pucker[:, 0] = -x * 0.38 * mouth
    pucker[:, 1] = (y - line[:, 1]) * 0.22 * lip_band
    pucker[:, 2] = mouth * 4.0 + lip_band * 4.5 * np.clip(np.abs(x) / half, 0, 1)
    out["mouthPucker"] = pucker
    funnel = zero()
    funnel[:, 0] = -x * 0.24 * mouth
    funnel[:, 1] = (up * 3.2 - low * 4.0) * lip_band * np.clip(1 - (x / half) ** 2, 0, 1)
    funnel[:, 2] = mouth * 4.0 + lip_band * 3.0
    out["mouthFunnel"] = funnel

    for name, mask, sign in (("mouthRollUpper", up, -1.0), ("mouthRollLower", low, 1.0)):
        roll = zero()
        w = t.lips * mask * np.clip(1 - (np.abs(x) / half) ** 4, 0, 1)
        dy = y - line[:, 1]
        roll[:, 1] = -dy * 0.38 * w + sign * 0.6 * w
        roll[:, 2] = -np.clip(z - line[:, 2] + 2.0, 0, 9) * 0.55 * w
        out[name] = roll

    out["mouthShrugUpper"] = move(np.clip(mouth * 1.2, 0, 1) * up, (0, 2.8, 1.6))
    chin = gauss(points, (0, -92, 18), (24, 20, 30))
    out["mouthShrugLower"] = move(np.maximum(mouth * low, chin), (0, 3.6, 1.2))
    # the lips part and the jaw drops a little to let the tongue by
    out["tongueOut"] = jaw_open(points, t.jaw, 0.3) + move(mouth * up, (0, 1.6, 0.4))
    return out, t


def tongue_shapes(points):
    """The tongue follows the jaw and can come out past the lips."""
    along = g.smoothstep(-30, 10, points[:, 2])
    out = np.zeros_like(points)
    out[:, 2] = along * 36.0
    reach = points[:, 2] + out[:, 2]
    # up over the bottom teeth and lip, then the tip droops
    out[:, 1] = along * (10.5 * g.smoothstep(-8, 14, reach) - 9.0 * g.smoothstep(27, 46, reach))
    return out
