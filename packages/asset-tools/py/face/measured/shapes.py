# SPDX-License-Identifier: GPL-3.0-or-later
"""The 52 ARKit face shapes. Lips and lids are moved exactly, as functions of where along their edge a vertex is, so lips stay sealed and
lids stay on the eye; that movement then spreads through the surrounding skin, which is how a real face carries it."""

import math

import numpy as np

from . import parts as made
from ..contract import ARKIT
from .lips import EYE_RADIUS, LID, MOUTH, globe
from ..maths import bell, edges, relax, smoothstep, to_polyline, triangles, vertex_normals
from .sections import settle

JAW_PIVOT = np.array([0.0, -17.0, -68.0])  # the jaw joints, just in front of the ears
JAW_ANGLE = math.radians(19)
JAW_SLIDE = np.array([0.0, -1.0, 5.0])  # an opening jaw also slides forward


def jaw_turn(p, amount=1.0, w=1.0):
    """The movement of points `p` that follow the opening jaw by `w`."""
    a = JAW_ANGLE * amount * np.asarray(w, float) * np.ones(len(p))
    d = p - JAW_PIVOT
    y = d[:, 1] * np.cos(a) - d[:, 2] * np.sin(a)
    z = d[:, 1] * np.sin(a) + d[:, 2] * np.cos(a)
    return np.stack([np.zeros(len(p)), y - d[:, 1], z - d[:, 2]], axis=1) + JAW_SLIDE * (np.asarray(w, float) * np.ones(len(p)))[:, None] * amount


def gaze(p, eye, up=0.0, out=0.0):
    """How points of an eyeball move when it turns `up` and towards +X by `out` radians."""
    d = p - eye
    y = d[:, 1] * math.cos(up) + d[:, 2] * math.sin(up)
    z = -d[:, 1] * math.sin(up) + d[:, 2] * math.cos(up)
    x = d[:, 0] * math.cos(out) + z * math.sin(out)
    z = -d[:, 0] * math.sin(out) + z * math.cos(out)
    return np.stack([x, y, z], axis=1) - d


class Skin:
    def __init__(self, pos, faces, tags, info):
        self.p, self.tags, self.info = pos, tags, info
        self.f = info["clay"].f
        self.pairs = edges(faces)
        self.count = np.bincount(self.pairs[:, 0], minlength=len(pos)).astype(float)
        self.tris = triangles(faces)
        self.normals = vertex_normals(pos, self.tris)
        self.region = info["region"]
        get = lambda k, d=0.0: np.array([float(t.get(k, d)) for t in tags])  # noqa: E731
        self.s, self.t, self.ring, self.deep, self.side = get("s"), get("t"), get("ring"), get("deep"), get("side")
        self.top = np.array([bool(t.get("top", False)) for t in tags])
        r = self.region
        self.red = (r == "lip") | ((r == "muzzle") & (self.t > 0.999))  # from the border of the lips inwards
        self.mouth = r == "mouth"
        self.lips = self.red | self.mouth
        self.lid = r == "lid"
        self.half = info["lips"].half
        self.line = info["lips"].line(np.clip(np.where(self.lips, self.s, pos[:, 0] / self.half), -1, 1))
        x, y, z = pos.T
        self.front = smoothstep(-45, -5, z)
        self.under_mouth = smoothstep(6, -6, y - MOUTH)

    def zero(self):
        return np.zeros_like(self.p)

    def spread(self, value, held, leak, rounds=260):
        """Let what `held` vertices do seep through the free skin; `leak` (0..1 per vertex or one number) stops it going far."""
        out = np.where(held.reshape((-1,) + (1,) * (value.ndim - 1)), value, 0.0).reshape(len(value), -1)
        fixed = out.copy()
        keep = (1 - np.asarray(leak, float)) * np.ones(len(value))
        a, b = self.pairs.T
        free = ~held
        for _ in range(rounds):
            for k in range(out.shape[1]):
                out[:, k] = np.bincount(a, weights=out[b, k], minlength=len(out)) / np.maximum(self.count, 1) * keep
            out[held] = fixed[held]
        out[free & (self.count == 0)] = 0
        return out.reshape(value.shape)

    def unfold(self, moved, least=0.25, rounds=60):
        """The same movement, but where it would turn skin over on itself it is evened out with what is round it until the skin lies flat.
        The lips stay as they were, so that they still close."""
        t, p = self.tris, self.p
        visible = ~np.isin(self.region, ("mouth", "nostril", "ear"))[t].any(1)

        def flat(q):
            n = np.cross(q[t[:, 1]] - q[t[:, 0]], q[t[:, 2]] - q[t[:, 0]])
            n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
            total = np.zeros_like(q)
            for k in range(3):
                np.add.at(total, t[:, k], n)
            total /= np.linalg.norm(total, axis=1, keepdims=True) + 1e-12
            return (n * total[t].sum(1)).sum(1) / 3

        good, moved = np.minimum(flat(p), least + 0.05), moved.copy()
        soft = np.zeros(len(p))
        for _ in range(rounds):
            bad = visible & (flat(p + moved) < good - 0.05)
            if not bad.any():
                break
            soft[t[bad]] = 1
            wide = np.maximum(soft, 0.7 * (np.bincount(self.pairs[:, 0], weights=soft[self.pairs[:, 1]], minlength=len(p)) > 0))
            wide[self.lips] = 0
            moved = relax(moved, self.pairs, 3, 0.6, wide)
        return moved

    def near(self, centre, size):
        c = settle(np.array(centre, float) * (np.sign(centre[0]) or 1, 1, 1), self.f) * (np.sign(centre[0]) or 1, 1, 1)
        return np.exp(-(((self.p - c) / size) ** 2).sum(1))

    def along(self, points, side, width):
        line = self.info["clay"].line(points) * (side, 1, 1)
        d, at = to_polyline(self.p, line)
        return bell(d, width) * smoothstep(0, 0.2, at) * smoothstep(1, 0.8, at)


def jaw_weights(k):
    """How much each vertex follows the jaw: all of the chin and lower lip, half of the mouth's corners, none of the face above."""
    x, y, z = k.p.T
    a = np.clip(np.abs(k.s), 0, 1)
    arch = np.sqrt(np.clip(1 - a**2.6, 0, 1))
    w = np.zeros(len(k.p))
    lip = np.where(k.top, 0.40 * (1 - arch), 0.40 + 0.60 * arch)
    w[k.lips] = lip[k.lips]
    deep = k.mouth & (k.deep > 0.5)
    ease = smoothstep(0.5, 1.0, k.deep)
    w[deep] = (lip * (1 - ease) + 0.45 * ease)[deep]
    # the bone itself: the chin, and the lower edge back to the corner of the jaw
    rise = smoothstep(5, -62, z)  # the edge climbs towards the ear
    lower = -88 + 30 * rise
    bone = (y < lower) & (y > -121 + 28 * rise) & (z > -62) & ~k.lips
    still = ((y > MOUTH + 16 + 34 * rise) | (z < -84) | (y < -138 + 26 * rise)) & ~k.lips
    held = k.lips | bone | still
    w[bone] = 1
    w = k.spread(w, held, 0.0, 420)
    # soften where the held parts begin
    return np.clip(relax(w, k.pairs, 10, 0.5, (~k.lips).astype(float)), 0, 1)


def lid_moves(k, side, upper, lower):
    """One eye's lids moved `upper` and `lower` of the way to where they meet when closed (negative: further open)."""
    out = k.zero()
    who = np.nonzero(k.lid & (k.side == side))[0]
    lids = k.info["lids"]
    eye = k.info["eye"] * (side, 1, 1)
    d = (k.p[who] - eye) * (side, 1, 1)
    s, top, t = k.s[who], k.top[who], k.t[who]
    rise = lambda q: np.arctan2(q[..., 1], np.hypot(q[..., 0], q[..., 2]))  # noqa: E731
    r = np.linalg.norm(d, axis=1)
    now = rise(d)
    here = rise(lids.edge(lids.x_of(s), lids.y_of(s, top), LID))
    # the edges themselves go right to the line where they meet, whatever small distance they stand from it at rest
    here = np.where(np.isin(k.ring[who], (9, 10, 11, 12)), now, here)
    shut = rise(lids.edge(lids.x_of(s), lids.closed(s), LID)) + np.where(top, -0.004, 0.004)
    # skin between the crease and the edge unrolls evenly; above the crease it is nearly still
    share = smoothstep(0.24, 0.98, t) ** 0.8 * np.where(k.region[who] == "lid", 1, 0)
    share = np.where(top, smoothstep(0.34, 1.0, t) ** 0.75, smoothstep(0.1, 1.0, t))
    amount = np.where(top, upper, lower) * share
    new = now + (shut - here) * amount
    flat = np.hypot(d[:, 0], d[:, 2])
    way = np.stack([d[:, 0] / flat * np.cos(new), np.sin(new), d[:, 2] / flat * np.cos(new)], axis=1)
    # a closing lid unfolds: it comes to lie on the ball, and never goes into it
    wet = np.array([k.tags[i].get("wet", None) is not None for i in who])
    lie = globe(way) + LID + 0.35 * bell(np.hypot(way[:, 0], way[:, 1]) * 13, 7)
    closing = np.clip(amount, 0, 1) * smoothstep(0.3, 0.65, t) * np.where(top, 1.0, 0.4)
    r2 = np.where(wet | (k.ring[who] == 9), np.maximum(r, globe(way) + 0.1), r * (1 - closing) + np.maximum(lie, np.minimum(r, lie + 1.5)) * closing)
    corner = smoothstep(0.0, 0.12, s) * smoothstep(1.0, 0.9, s)
    r2 = r * (1 - corner) + r2 * corner
    move = way * r2[:, None] - d
    # closing, both edges go to the very same points, so shut they touch, however far they stood apart
    for ring, thick in ((9, LID), (10, LID * 0.93), (11, LID * 0.5), (12, 0.22)):
        e = np.nonzero(k.ring[who] == ring)[0]
        meet = lids.edge(lids.x_of(s[e]), lids.closed(s[e]) + np.where(top[e], 0.03, -0.03), thick) - d[e]
        go = np.clip(amount[e], 0, 1)[:, None]
        move[e] = move[e] * (1 - go) + meet * go * go + move[e] * go * (1 - go)
    out[who] = move * (side, 1, 1)
    return out


def skin_shapes(pos, faces, tags, info):
    """{shape: offsets} for the head, and how much each vertex follows the jaw bone."""
    k = Skin(pos, faces, tags, info)
    x, y, z = pos.T
    n = k.normals
    s, a, top = k.s, np.clip(np.abs(k.s), 0, 1), k.top
    line = k.line
    off = pos - line  # from the lip line to the vertex
    seal = np.where(k.mouth, smoothstep(1.0, 0.42, k.deep), 1.0)  # the lining follows less the deeper it is
    round_ = np.clip(1 - a**4, 0, 1)
    way = np.where(top, 1.0, -1.0)
    # skin that the lips cannot pull along: the nose, the eyes, the skull
    stiff = np.clip(0.012 + 0.5 * k.near((0, -34, 34), (15, 15, 22)) + 0.35 * smoothstep(-34, -14, y) + 0.3 * smoothstep(-40, -80, z) + 0.2 * smoothstep(-118, -134, y), 0, 1)
    jaw = jaw_weights(k)
    out = {}

    def vec(w, v):
        return np.asarray(w)[:, None] * np.asarray(v, float)[None, :]

    def lips(move, leak=1.0, carry=0.0):
        """Spread a movement given on the lips through the skin. `carry`: how much the skin right beside the lips goes with them, as the
        muscle under it does; without it a corner that travels far would run over its own skin."""
        out = k.spread(move * seal[:, None], k.lips, np.clip(stiff * leak, 0, 1))
        if carry:
            with_ = (carry * np.where((k.region == "muzzle") & ~k.lips, smoothstep(0.05, 0.75, k.t), 0))[:, None]
            out = out * (1 - with_) + move * with_
            out = np.where(k.lips[:, None], out, relax(out, k.pairs, 12, 0.5, np.where(k.region == "skin", smoothstep(-30, 0, z), np.where(k.region == "muzzle", smoothstep(1.0, 0.4, k.t), 0))))
            # the lining draws in behind a corner that is pulled out, or it would show through it
            inward = np.where(k.mouth, 0.4 + 0.6 * smoothstep(0.0, 0.12, k.deep), np.where(k.region == "lip", 0.4 * smoothstep(0.0, 0.4, k.t), 0)) * smoothstep(0.8, 1.0, a) * np.linalg.norm(out, axis=1)
            out[:, 0] -= 0.45 * inward * np.sign(s)
            out[:, 2] -= 0.35 * inward
        return relax(out, k.pairs, 5, 0.5, ease)

    ease = np.where(k.region == "muzzle", 0.9, np.where(k.region == "lip", 0.8 * smoothstep(0.55, 0.1, k.t), 0.0))
    at_line_only = np.clip(np.abs(off[:, 1]) / 7, 0, 1)  # 0 where the lips touch, so a shape cannot part them

    # --- jaw
    jaw_open = jaw_turn(pos, 1.0, jaw)
    arch = np.sqrt(np.clip(1 - a**2.6, 0, 1))
    narrow = k.zero()
    narrow[:, 0] = -pos[:, 0] * 0.10
    narrow[:, 2] = 1.0 * a**2 * (1 - 0)
    # lips thin a little as they stretch, and the upper one lifts off the teeth
    narrow[:, 1] = np.where(top, 1.2 * arch, 0)
    jaw_open = jaw_open + lips(narrow)
    out["jawOpen"] = jaw_open
    out["jawForward"] = vec(jaw, (0, 0, 7))
    out["jawLeft"], out["jawRight"] = vec(jaw, (8, 0, -0.5)), vec(jaw, (-8, 0, -0.5))
    # laid over an open jaw: both lips travel to one line between them
    middle = jaw_turn(line, 1.0, 0.42)
    middle[:, 0] = 0
    at_line = np.where(top, 0.40 * (1 - arch), 0.40 + 0.60 * arch)
    opened = jaw_turn(line, 1.0, at_line)
    opened[:, 0] = -line[:, 0] * 0.10
    opened[:, 1] += np.where(top, 1.2 * arch, 0)
    opened[:, 2] += 1.0 * a**2
    out["mouthClose"] = lips(middle - opened, 2.2)

    # --- lips, both sides at once
    def scaled(sx, forward, plump, part=(0.0, 0.0), flare=0.0):
        m = k.zero()
        m[:, 0] = pos[:, 0] * (sx - 1)
        m[:, 2] = forward * (0.35 + 0.65 * a**1.5) + forward * 0.45 * (1 - a**2)
        m[:, 1] = off[:, 1] * plump + np.where(top, part[0], -part[1]) * np.sqrt(np.clip(1 - a**2.2, 0, 1)) - (line[:, 1] - MOUTH) * 0.3
        m[:, 2] += flare * np.clip(np.abs(off[:, 1]) / 8, 0, 1) * round_
        return m

    out["mouthPucker"] = lips(scaled(0.60, 6.0, 0.10, flare=-0.6), 1.2) + vec(k.near((33, -62, 8), (13, 15, 16)) + k.near((-33, -62, 8), (13, 15, 16)), (0, 0, 1.0)) * 0
    out["mouthFunnel"] = lips(scaled(0.70, 6.0, -0.06, (4.2, 5.2), 1.6), 1.2)
    for name, d in (("mouthLeft", 1), ("mouthRight", -1)):
        m = k.zero()
        lead = 0.5 + 0.5 * d * s
        m[:, 0] = d * (7.5 - 1.5 * lead)
        m[:, 2] = -2.6 * lead**2 + 0.6 * (1 - lead)
        m[:, 1] = 0.9 * lead
        out[name] = lips(m)
    for name, mine in (("mouthRollUpper", top), ("mouthRollLower", ~top)):
        m = k.zero()
        r = np.clip(np.abs(off[:, 1]) / np.where(top, 7.5, 9.5), 0, 1.1)
        m[:, 1] = (-off[:, 1] * 0.62 - way * 1.4 * (1 - r)) * round_
        m[:, 2] = -(2.2 + 4.2 * (1 - r)) * round_
        m[~mine] = 0
        out[name] = lips(m, 1.6)
    m = k.zero()
    m[:, 1] = 3.2 * (1 - a**2.5)
    m[:, 2] = 1.6 * (1 - a**2)
    lifted = m.copy()
    lifted[~top] *= (1 - 0.35 * at_line_only[~top])[:, None]
    out["mouthShrugUpper"] = lips(lifted)
    m = k.zero()
    m[:, 1] = 3.6 * (1 - a**2.2)
    m[:, 2] = np.where(top, 0.8, 2.6) * (1 - a**2)
    out["mouthShrugLower"] = lips(m) + vec(k.near((0, -102, 24), (15, 11, 20)), (0, 3.4, 0.8)) + n * (k.near((0, -100, 24), (13, 8, 16)) * 0.8)[:, None]

    puff = k.near((33, -58, 9), (15, 18, 22)) + k.near((-33, -58, 9), (15, 18, 22))
    m = k.zero()
    m[:, 2] = 1.8 * (1 - 0.4 * a)
    m[:, 1] = off[:, 1] * -0.08
    out["cheekPuff"] = lips(m) + n * (np.where(k.lips | (k.region == "nostril"), 0, puff) * np.where(k.region == "muzzle", smoothstep(1.0, 0.1, k.t), 1) * 9.5)[:, None]

    fold = [(19, -42, 19.5), (24, -50, 18), (29.4, -59, 14.4), (33.6, -68, 9.6), (36, -76, 5)]
    eye = info["eye"]
    skin_only = np.where(k.lid, smoothstep(0.8, 0.05, k.t), 1.0) * ~k.lips
    # the inner corner ties the lids to the bone
    for side, name in ((1, "Left"), (-1, "Right")):
        mine = np.clip(side * s, 0, 1)
        over = smoothstep(-0.22, 0.22, side * s)  # one half of the mouth, softly
        half = smoothstep(-6, 6, side * x)
        cheek = k.near((side * 37, -33, 10), (15, 14, 24)) * skin_only * k.f["cheekLift"]
        crease = k.along(fold, side, 4.0) * skin_only

        def corner(dx, dy, dz, power=1.5, thin=0.0, climb=None):
            w = mine**power
            m = np.stack([side * dx * w, dy * mine ** (climb or power), dz * w], axis=1)
            m[:, 1] -= off[:, 1] * thin * over
            return m

        smile = corner(8.0, 7.0, -5.4, 1.3, 0.10, 2.3)
        smile[:, 1] += np.where(top, 1.0, 0.5) * over * (1 - mine) * smoothstep(0, 5, np.abs(off[:, 1]))  # the red of the lips draws thin
        smile[:, 2] -= 0.8 * over
        out[f"mouthSmile{name}"] = lips(smile, 0.8, 1.0) + vec(cheek, (side * 1.4, 4.8, 0.6)) + n * (cheek * 4.6 - crease * 2.5)[:, None] + lid_moves(k, side, 0.0, 0.16)
        out[f"mouthFrown{name}"] = lips(corner(1.2, -6.8, -1.8, 2.4), 1.1, 1.0) + n * (-1.0 * k.along([(27, -73, 13), (29.5, -79, 10.6), (30.5, -87, 7)], side, 2.6))[:, None] + vec(k.near((0, -101, 24), (16, 10, 16)) * half, (0, 1.0, 0.4))
        out[f"mouthDimple{name}"] = lips(corner(4.2, 0.6, -4.6, 2.6), 1.0, 1.0) + n * (-1.4 * k.near((side * 31, -70, 11), (5, 6, 9)) * ~k.lips)[:, None]
        out[f"mouthStretch{name}"] = lips(corner(7.4, -3.4, -4.4, 1.4, 0.14), 1.0, 1.0) + vec(k.near((side * 30, -112, -12), (14, 20, 24)), (side * 1.0, -1.6, 0))
        press = k.zero()
        press[:, 1] = -off[:, 1] * 0.36 * over * round_
        press[:, 2] = -1.9 * over * round_
        out[f"mouthPress{name}"] = lips(press + corner(1.4, 0.4, -1.2, 2.0))
        raised = np.where(top, np.exp(-(((side * s - 0.36) / 0.36) ** 2)), 0) * round_
        m = np.stack([side * 0.6 * raised, 6.2 * raised, -0.6 * raised], axis=1)
        out[f"mouthUpperUp{name}"] = lips(m, 0.7, 0.8) + vec(k.near((side * 17, -40, 24), (8, 9, 12)), (side * 0.3, 1.6, 0)) + n * (-0.8 * crease + 0.9 * cheek)[:, None]
        lowered = np.where(top, 0, np.exp(-(((side * s - 0.34) / 0.36) ** 2))) * round_
        out[f"mouthLowerDown{name}"] = lips(np.stack([side * 0.8 * lowered, -6.0 * lowered, -0.4 * lowered], axis=1))

        wing = k.near((side * 15.5, -40, 26), (7.5, 8, 11))
        m = np.stack([0 * s, 2.2 * raised * at_line_only, 0 * s], axis=1)
        out[f"noseSneer{name}"] = vec(wing, (side * 1.0, 4.0, 0.2)) + vec(k.near((side * 10, -14, 20), (8, 12, 12)) * skin_only, (0, 2.2, 0)) + n * (k.near((side * 9, -9, 18), (5, 7, 9)) * 1.1 * skin_only)[:, None] + lips(m, 0.7) + n * (-0.9 * crease)[:, None] + vec(k.near((side * 14, 19, 20), (12, 8, 14)) * skin_only, (0, -1.6, 0))
        squeeze = k.near((side * 38, -21, 10), (17, 9, 22)) * skin_only * k.f["cheekLift"]
        out[f"cheekSquint{name}"] = vec(squeeze, (0, 3.6, 0.4)) + n * (squeeze * 1.6)[:, None] + lid_moves(k, side, 0.0, 0.42)

        # brows: the muscle pulls the skin over the bone, so it slides and bunches but does not leave the skull
        inner, outer = k.near((side * 14, 23, 21), (12, 13, 20)), k.near((side * 43, 21, 8), (15, 13, 22))
        body = k.near((side * 28, 22, 18), (16, 11, 22))
        frown = np.clip(inner * 1.0 + body * 0.55, 0, 1.1) * skin_only
        bunch = k.along([(3.6, 10, 18.6), (5, 18, 22), (5.6, 27, 23.6)], side, 2.3)
        out[f"browDown{name}"] = vec(frown, (-side * 2.6, -5.0, 0.3)) + vec(outer * 0.4 * skin_only, (0, -3.0, 0)) + n * (frown * 1.0 - bunch * 1.5)[:, None] + lid_moves(k, side, 0.14, 0.0)
        lift = np.clip(outer + 0.45 * body, 0, 1.1) * skin_only
        out[f"browOuterUp{name}"] = vec(lift, (side * 0.6, 7.0, -0.6)) + n * (lift * -0.3)[:, None] + lid_moves(k, side, -0.05, 0.0)

        out[f"eyeBlink{name}"] = lid_moves(k, side, 1.0, 1.0) + vec(k.near((side * 32, 16, 16), (17, 7, 14)) * skin_only, (0, -1.0, 0))
        out[f"eyeSquint{name}"] = lid_moves(k, side, 0.24, 0.85) + vec(squeeze * 0.7, (0, 2.0, 0.5)) + vec(body * skin_only, (0, -1.4, 0))
        out[f"eyeWide{name}"] = lid_moves(k, side, -0.30, -0.25) + vec(body * skin_only, (0, 1.6, 0))
        out[f"eyeLookUp{name}"] = lid_moves(k, side, -0.24, 0.45)
        out[f"eyeLookDown{name}"] = lid_moves(k, side, 0.50, -0.7)
        near_lid = k.near((side * eye[0], 0, 13), (13, 8, 9)) * np.where(k.lid & (k.side == side), smoothstep(0.3, 1, k.t), 0) * np.sin(math.pi * np.clip(s, 0, 1)) ** 2
        out[f"eyeLookIn{name}"], out[f"eyeLookOut{name}"] = vec(near_lid, (-side * 0.9, 0, 0)), vec(near_lid, (side * 0.9, 0, 0))

    both = np.clip(k.near((13, 24, 21), (12, 14, 20)) + k.near((-13, 24, 21), (12, 14, 20)), 0, 1.05) * skin_only
    wrinkle = sum(k.along([(-26, h, 19), (-10, h + 1, 22.6), (10, h + 1, 22.6), (26, h, 19)], 1, 1.8) for h in (43, 53, 62))
    out["browInnerUp"] = vec(both, (0, 7.4, -0.3)) - n * (wrinkle * 0.5)[:, None]
    out["tongueOut"] = k.zero()  # face/tongue.py gives it what it needs of the open jaw
    # nothing may push the lining of the mouth forward through the lips, and inside the nose follows its rim
    return {name: k.unfold(out[name]) if name[:5] in ("mouth", "jawOp", "cheek", "noseS") else out[name] for name in ARKIT}, np.clip(jaw, 0, 1)


def inner_shapes(eyes, corners, upper, lower, tongue, info):
    """The same shapes for what is not skin: eyes turn, the lower teeth and the tongue ride on the jaw."""
    reach = {"Up": (math.radians(27), 0), "Down": (-math.radians(32), 0), "In": (0, -math.radians(34)), "Out": (0, math.radians(34))}
    for side, name in ((1, "Left"), (-1, "Right")):
        part = eyes[side]
        for way, (up, out) in reach.items():
            part.shapes[f"eyeLook{way}{name}"] = gaze(part.verts, info["eye"] * (side, 1, 1), up, out * side)
    for part in (lower, tongue):
        one = np.ones(len(part.verts))
        part.shapes["jawOpen"] = jaw_turn(part.verts)
        for name, v in (("jawForward", (0, 0, 7)), ("jawLeft", (8, 0, -0.5)), ("jawRight", (-8, 0, -0.5))):
            part.shapes[name] = one[:, None] * np.array(v, float)
