"""The hands of a generated person. A generated body has half a fist in one lump, so its own hands are cut off at the wrist and new ones are
built: sculpted in code with separate fingers, sized by the face, painted from pictures of that very sculpture, held by the engine's finger bones.

    python hands.py bodyfolder show  headfolder              the sculpture in its first colours, and what the painter is to draw over it
    python hands.py bodyfolder paint headfolder back=…  …    its colours, from those pictures

(body.py "place" cuts and sculpts, tw_person.py "thin" reduces and unfolds, body.py "join" puts them on.) One left hand is made; the right one is
its mirror image. In its own frame, millimetres: x from the wrist to the fingers, y towards the thumb, z out of the palm."""

import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

import gl
import paint as pt
from character import sdf

LONG = 190.0  # wrist to the tip of the middle finger
# knuckle, the three bones' lengths, spread, radius
FINGERS = {
    "Index": ((90.0, 24.5, -1.0), (43.0, 26.0, 22.0), 0.105, 9.6),
    "Middle": ((93.0, 3.5, -2.5), (46.0, 30.0, 23.0), 0.012, 9.9),
    "Ring": ((88.0, -16.5, -1.5), (42.0, 28.0, 23.0), -0.085, 9.3),
    "Little": ((79.0, -34.0, 1.0), (33.0, 21.0, 20.0), -0.20, 8.2),
}
THUMB = ((20.0, 23.0, 9.0), (46.0, 33.0, 27.0), ((0.74, 0.62, 0.24), (0.86, 0.47, 0.20), (0.93, 0.34, 0.12)), 11.6)
JOINTS = ("Proximal", "Intermediate", "Distal")
THUMBS = ("Metacarpal", "Proximal", "Distal")
PAD = np.array([0.0, -0.67, 0.74])  # where the ball of the thumb faces: its nail looks away from the palm and forwards
CURL = (0.10, 0.20, 0.27)  # how far each bone of a resting finger leans into the palm
# girth of the fingers, breadth of the palm, length, how bony and lined, nails
STYLES = {
    "man": (1.0, 1.0, 1.0, 1.0, 1.0), "woman": (0.87, 0.89, 0.97, 0.45, 1.1), "person": (0.94, 0.95, 0.98, 0.7, 1.0),
    "elf": (0.86, 0.90, 1.04, 0.5, 1.1), "orc": (1.24, 1.14, 0.98, 1.3, 1.15), "goblin": (0.92, 0.94, 1.10, 1.3, 1.2), "alien": (0.84, 0.88, 1.12, 0.3, 0.0),
}
VIEWS = {"palm": (0, "the palm side"), "back": (180, "the back of the hand"), "thumb": (270, "the thumb side"), "little": (90, "the little finger's side"),
         "back-thumb": (222, "the back of the hand and the thumb, from an angle"), "back-little": (138, "the back of the hand from the little finger's side, from an angle")}
LEAD = {"thumb": 0.5, "little": 0.5, "back-thumb": 0.4, "back-little": 0.4}  # two pictures never agree on every wrinkle: the straight ones have the say
enc, lin, S = pt.enc, pt.lin, pt.smooth
unit = lambda v: np.asarray(v, float) / max(np.linalg.norm(v), 1e-9)  # noqa: E731


def style_of(subject):
    """What the person's words mean for the hands. A drawn or toy-like figure gets fuller, plainer ones."""
    kind = subject["kind"] if subject["kind"] in STYLES else subject["noun"] if subject["noun"] in STYLES else "person"
    girth, broad, long, bony, nail = STYLES[kind]
    if subject["drawn"]:
        girth, broad, long, bony = girth * 1.14, broad * 1.02, long * 0.95, bony * 0.3
    gloved = any(w in (subject["text"] + " " + subject["worn"]).lower() for w in ("glove", "gauntlet", "mitten"))
    if gloved:
        girth, broad, bony, nail = girth * 1.12, broad * 1.05, bony * 0.3, 0.0
    return {"kind": kind, "drawn": subject["drawn"], "gloved": gloved, "girth": girth, "broad": broad, "long": long, "bony": bony, "nail": nail}


# --- the sculpture ----------------------------------------------------------------------------------------------------

def chains(st):
    """{finger: (its four joints, its radius)}"""
    out, wide = {}, np.array([1, st["broad"], 1])
    for name, (knuckle, lengths, spread, r) in FINGERS.items():
        p, way = [np.array(knuckle) * wide], unit((1, spread, 0))
        for long, lean in zip(lengths, CURL):
            p.append(p[-1] + unit(way + (0, 0, lean)) * long * (1 + (st["long"] - 1) * 1.6))
        out[name] = (np.array(p), r * st["girth"])
    base, lengths, ways, r = THUMB
    p = [np.array(base) * wide]
    for long, way in zip(lengths, ways):
        p.append(p[-1] + unit(way) * long * st["long"])
    out["Thumb"] = (np.array(p), r * st["girth"])
    return out


def sculpt(st):
    c, b, bony = chains(st), st["broad"], st["bony"]
    s = sdf.Sculpt()
    flat = ((0, 0, 1), 0.70)
    s.add(sdf.chain([(-110, 0, 0), (-60, 0, 0), (-14, 0, 0), (16, -1, 1)], np.array([33, 30, 28.5, 31]) * b, squash=flat), 0.01)
    s.add(sdf.ellipsoid((12, 0, 1.5), (34, 32 * b, 17.5)), 14)
    for name in FINGERS:  # the palm is what lies between the wrist and the knuckles
        p, r = c[name]
        k = p[0]
        s.add(sdf.chain([(8, k[1] * 0.45, 0), (k[0] * 0.55, k[1] * 0.80, -1.5), k + (0, 0, 1.0)], [13 * b, 12.5 * b, r * 1.14]), 9)
    s.add(sdf.ellipsoid((50, -4 * b, 2), (44, 37 * b, 13)), 11)
    s.add(sdf.ellipsoid((40, -26 * b, 8), (33, 12 * b, 11)), 10)
    s.add(sdf.ellipsoid((83, -3 * b, 7), (11, 33 * b, 8)), 9)
    t, r = c["Thumb"]
    way = unit(t[1] - t[0])
    across = unit(np.cross(way, (0, 0, 1)))
    s.add(sdf.ellipsoid((t[0] * 0.42 + t[1] * 0.58) + (0, -3, 0.5), (35, 15.5 * b, 14), np.stack([way, across, np.cross(way, across)], 1)), 12)
    s.cut(sdf.ellipsoid((55, -5 * b, 25), (27, 13 * b, 10.5)), 12)  # the hollow of the hand
    for a, d in zip(list(FINGERS), list(FINGERS)[1:]):  # webs
        (p, r1), (q, r2) = c[a], c[d]
        at = (p[0] * 0.58 + p[1] * 0.42) / 2 + (q[0] * 0.58 + q[1] * 0.42) / 2
        s.add(sdf.ellipsoid(at - (7, 0, -2.0), (15, 7, (r1 + r2) * 0.36)), 5)
    s.add(sdf.chain([t[0] * 0.3 + t[1] * 0.7 + (0, -2, 0), (70, 25 * b, 2)], [7.5, 7]), 14)
    if bony > 0.2:  # tendons and knuckles on the back
        for name in FINGERS:
            p, r = c[name]
            s.add(sdf.chain([(18, p[0][1] * 0.3, -10.5), (p[0][0] * 0.62, p[0][1] * 0.72, -13.0), p[0] + (-5, 0, -r * 0.93)], np.array([1.5, 2.1, 2.6]) * (0.6 + 0.4 * bony)), 7)
            s.add(sdf.ellipsoid(p[0] + (1, 0, -r * 0.42), (9.5, r * 0.86, r * 0.80)), 5)
        s.add(sdf.ellipsoid((-17, -18.5 * b, -9.5), (12, 8.5, 8)), 12)  # the ulna's head

    def digit(name):
        p, r = c[name]
        d = sdf.Sculpt()
        thumb = name == "Thumb"
        wide = np.array([1.35, 1.02, 0.98, 0.78] if thumb else [1.08, 0.99, 0.89, 0.72]) * r
        tip = p[3] - unit(p[3] - p[2]) * wide[3]
        d.add(sdf.chain([p[0], p[1], p[2], tip], wide), 0.01)
        palm = np.array([0, 0, 1.0]) if not thumb else PAD
        for i in range(3):
            a, e = p[i], p[i + 1] if i < 2 else tip
            w = unit(e - a)
            up = unit(palm - w * (palm @ w))
            m = a * (0.46 if i < 2 else 0.35) + e * (0.54 if i < 2 else 0.65)
            q = (wide[i] + wide[i + 1]) / 2
            turn = np.stack([w, np.cross(up, w), up], 1)
            if not (thumb and i == 0):
                d.add(sdf.ellipsoid(m + up * q * (0.24 if i < 2 else 0.20), (np.linalg.norm(e - a) * 0.50, q * 0.95, q * 0.90), turn), 5)  # the pads
            if i:
                d.add(sdf.ellipsoid(a - up * wide[i] * 0.10, (wide[i] * 1.25, wide[i] * (0.99 + 0.025 * bony), wide[i] * (0.93 + 0.04 * bony)), turn), 5)  # the joint itself
        return d

    digits = [digit(n) for n in c]

    def field(p):
        # fingers grow together with the palm, never with each other
        fingers = np.min([d(p) for d in digits[:4]], 0)
        return sdf.smin(sdf.smin(s(p), fingers, 6.5), digits[4](p), 9)

    return field


def build(st, voxel=1.0):
    v, q = sdf.surface_nets(sculpt(st), np.array([-96, -62 * max(st["broad"], 1), -34.0]), np.array([215, 108, 58.0]) * (max(st["long"], 1) ** 2, 1, 1), voxel)
    t = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    if np.einsum("ij,ij->i", np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]]), v[t].mean(1)).sum() < 0:
        t = t[:, ::-1]
    e = np.unique(np.sort(np.concatenate([q[:, [0, 1]], q[:, [1, 2]], q[:, [2, 3]], q[:, [3, 0]]]), 1), axis=0)
    n = np.maximum(np.bincount(e.ravel(), minlength=len(v)), 1)
    for amount in (0.5, -0.52) * 6:  # the grid's steps go, the volume stays
        mean = np.stack([np.bincount(e[:, 0], v[e[:, 1], k], len(v)) + np.bincount(e[:, 1], v[e[:, 0], k], len(v)) for k in range(3)], 1) / n[:, None]
        v = v + (mean - v) * amount
    stay = v[t][:, :, 0].min(1) > -92  # open where the arm goes on
    return v, t[stay]


# --- off with the old ones --------------------------------------------------------------------------------------------

def segments(p, a, b):
    """How far points are from a line's stretch, and how far along it (0..1)."""
    ab = b - a
    t = np.clip((p - a) @ ab / max(ab @ ab, 1e-9), 0, 1)
    return np.linalg.norm(p - a - t[:, None] * ab, axis=1), t


def cut(v, c, e, bones, spread, skin=(), naked=False):
    """Which corners of the scan are its hands, and for each side what lies above the cut: {"bare": skin goes on up the arm}. `c` as pictures hold it.
    `skin`: what the skin of neck and cheeks looks like; hands may be redder. `naked`: there are no sleeves."""
    import scipy.sparse as sp
    from scipy.sparse.csgraph import connected_components

    gone, about = np.zeros(len(v), bool), {}
    kind = lambda x: np.concatenate([x / (x.sum(-1, keepdims=True) + 0.05) * 2.0, x.mean(-1, keepdims=True) * 0.5], -1)  # noqa: E731
    for side in ("left", "right"):
        elbow, wrist = bones[f"{side}LowerArm"][:2]
        along = unit(wrist - elbow)
        s = (v - wrist) @ along
        off = np.linalg.norm(v - wrist - s[:, None] * along, axis=1)
        mine = np.nonzero((s > -110) & (s < 260) & (off < 150))[0]
        p, s, off = v[mine], s[mine], off[mine]
        near = np.min([segments(p, *b[:2])[0] for n, b in bones.items() if n.startswith(side) and any(k in n for k in ("Hand", "Thumb", "Index", "Middle", "Ring", "Little"))], 0)
        hand, arm = (near < 24) & (s > 25), (s > -95) & (s < -40) & (off < 95)
        if hand.sum() < 50 or arm.sum() < 50:
            raise SystemExit(f"The {side} hand of the generated body could not be found. Try another seed.")
        H, A = kind(np.median(c[mine][hand], 0)), kind(np.median(c[mine][arm], 0))
        bare = naked or bool(np.linalg.norm(H - A) < 0.11 or any(np.linalg.norm(kind(np.asarray(x)) - A) < 0.09 for x in skin))
        back = np.full(len(v), -1)
        back[mine] = np.arange(len(mine))
        E = back[e[(back[e] >= 0).all(1)]]
        soft = kind(np.stack([spread(c[mine][:, k], E, len(mine), 4) for k in range(3)], 1))
        like = np.linalg.norm(soft - H, axis=1) < np.linalg.norm(soft - A, axis=1)
        may = s > -25 if bare else (s > 45) | (like & (s > -45))
        ok = may[E].all(1)
        _, lab = connected_components(sp.csr_matrix((np.ones(ok.sum()), (E[ok, 0], E[ok, 1])), (len(mine),) * 2), directed=False)
        its = np.bincount(lab[hand & may]).argmax()
        g = lab == its
        if not bare:
            g = spread(g.astype(float), E, len(mine), 30) > 0.5  # a calm edge
            g |= frayed(p - wrist, s, along, E, g)
        gone[mine[g]] = True
        about[side] = {"bare": bare}
        print(f"hands: the {side} one is cut off {'the bare arm' if bare else 'at the cuff'}, {g.sum()} corners")
    return gone, about


def frayed(p, s, along, e, g):
    """What still hangs out of the sleeve past one smooth line round it: shreds of cloth between the old fingers."""
    from scipy.ndimage import gaussian_filter1d, maximum_filter1d, minimum_filter1d

    a = unit(np.cross(along, (0, 0, 1.0)))
    turn = np.degrees(np.arctan2(p @ a, p @ np.cross(along, a))) % 360 / 5
    edge = np.unique(e[g[e[:, 0]] != g[e[:, 1]]])
    edge = edge[~g[edge]]
    if len(edge) < 50:
        return np.zeros(len(g), bool)
    end = np.full(72, -np.inf)
    np.maximum.at(end, turn[edge].astype(int) % 72, s[edge])
    have, every = np.nonzero(np.isfinite(end))[0], np.arange(72)
    end = np.interp(every, have, end[have], period=72)
    line = maximum_filter1d(minimum_filter1d(end, 21, mode="wrap"), 21, mode="wrap")
    line = gaussian_filter1d(line, 5.0, mode="wrap") - 1.5
    out = (s > np.interp(turn - 0.5, every, line, period=72)) & ~g
    print(f"hands: the cuff ran from {end.min():.0f} to {end.max():.0f} mm along the arm, now from {line.min():.0f} to {line.max():.0f}")
    return out


def seat(bones, rims, about, long, st):
    """Where the new hands go: out of the middle of the opening, in line with the forearm, thumbs forward. Returns the bones with ours in them."""
    k, out = long / LONG, dict(bones)
    for side, rim in rims.items():
        elbow, wrist = bones[f"{side}LowerArm"][:2]
        lo, hi = np.percentile(rim, 4, 0), np.percentile(rim, 96, 0)
        middle = (lo + hi) / 2
        u = unit(middle - elbow)
        edge = np.median((rim - middle) @ u)
        at = middle + u * edge + u * (0 if not about[side]["bare"] else 25.0)
        t = unit(np.array([0, 0, 1.0]) - u * u[2])
        n = np.cross(u, t) * (1 if side == "left" else -1)
        print(f"hands: the {side} wrist moved {np.linalg.norm(at - wrist):.0f} mm, to the middle of the {'arm' if about[side]['bare'] else 'cuff'}")
        about[side] |= {"wrist": at.tolist(), "frame": np.stack([u, t, n]).tolist(), "size": k}
        put = lambda p: at + (np.asarray(p, float) * k) @ np.stack([u, t, n])  # noqa: B023, E731
        c = chains(st)
        out[f"{side}LowerArm"] = (elbow, at, bones[f"{side}LowerArm"][2])
        out[f"{side}Hand"] = (at, put(c["Middle"][0][0]), f"{side}LowerArm")
        for name, (p, _) in c.items():
            parent = f"{side}Hand"
            for joint, a, b in zip(THUMBS if name == "Thumb" else JOINTS, p, p[1:]):
                out[f"{side}{name}{joint}"] = (put(a), put(b), parent)
                parent = f"{side}{name}{joint}"
    return out


# --- colours ----------------------------------------------------------------------------------------------------------

def places(p, c):
    """For every point: which finger it is on (-1 the palm), how far along it in mm, how far sideways and up in its radii, its joints' distances."""
    best, which = np.full(len(p), 1e9), np.full(len(p), -1)
    along, side = np.zeros(len(p)), np.zeros(len(p))
    stops = np.zeros((len(p), 3))
    for i, (name, (q, r)) in enumerate(c.items()):
        legs = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]
        for j in range(3):
            d, t = segments(p, q[j], q[j + 1])
            pick = d < best
            best[pick], which[pick] = d[pick], i
            along[pick] = legs[j] + t[pick] * (legs[j + 1] - legs[j])
            w = unit(q[j + 1] - q[j])
            across = unit(np.cross((0, 0, 1.0) if name != "Thumb" else PAD, w))
            side[pick] = ((p[pick] - q[j]) @ across) / r
            stops[pick] = legs[1:]
    on = np.where(which == 4, along > 0.62 * stops[:, 0], along > 0.18 * stops[:, 0]) & (best < 1.6 * 12)
    return np.where(on, which, -1), along, side, stops


def rule(p, n, st, tone):
    """The first colours (linear) and the small forms (mm) of the sculpture, by rule: palms are paler, knuckles and tips redder, nails, creases."""
    c = chains(st)
    which, along, side, stops = places(p, c)
    skin = lin(np.array([int(tone[j : j + 2], 16) / 255 for j in (1, 3, 5)]))
    warm = skin * (1.10, 0.86, 0.84) if skin[0] > skin[2] * 1.15 else skin * 0.94
    dark = skin.mean() < 0.16
    palm = S(-0.15, 0.45, n[:, 2])
    col = np.repeat(skin[None], len(p), 0)
    mix = lambda w, to: col * (1 - w[:, None]) + to * w[:, None]  # noqa: B023, E731
    pale = skin * ((1.7, 1.55, 1.5) if dark else (1.10, 1.02, 1.0))
    col = mix(palm * 0.7, pale)
    finger = which >= 0
    back = 1 - palm
    j1, j2 = np.abs(along - stops[:, 0]), np.abs(along - stops[:, 1])
    knuckle = back * finger * (np.exp(-((j1 / 6) ** 2)) + 0.6 * np.exp(-((j2 / 4.5) ** 2)))
    for name in FINGERS:
        knuckle = np.maximum(knuckle, back * np.exp(-((np.linalg.norm(p - c[name][0][0], axis=1) / 17) ** 4)) * 0.8)
    red = np.clip(0.55 * knuckle + 0.5 * finger * S(-14, -2, along - stops[:, 2]) + 0.35 * palm * S(0.55, 1.0, np.abs(p[:, 1]) / 40), 0, 1)
    col = mix(red * 0.6, warm)
    h = np.zeros(len(p))
    b = st["bony"]
    groove = lambda d, wide: np.exp(-((d / wide) ** 2))  # noqa: E731
    if not st["gloved"]:
        inside = finger * S(0.1, 0.5, n[:, 2])
        lines = np.zeros(len(p))
        for d in (along - stops[:, 0], along - stops[:, 1] - 1, along - 0.47 * stops[:, 0]):
            lines += inside * (groove(d, 0.7) + 0.6 * groove(d - 2.3, 0.55))
        outer = finger * S(0.0, 0.5, -n[:, 2])
        bow = side**2 * 1.6
        for k in range(-2, 3):
            lines += outer * 0.55 * b * groove(along - stops[:, 0] - k * 2.1 - np.sign(k) * bow, 0.55)
            lines += outer * 0.35 * b * groove(along - stops[:, 1] - k * 1.7, 0.5) * (abs(k) < 2)
        y = p[:, 1] / st["broad"]
        x, flat = p[:, 0], ~finger * S(0.2, 0.6, n[:, 2])
        for curve, lo, hi in ((lambda y: 74 - 0.010 * (y + 34) ** 1.62 * (y > -34) + 0 * y, -34, 14), (lambda y: 64 + 0.10 * (y - 22) - 0.0045 * (y - 22) ** 2, -24, 26)):
            lines += flat * groove((x - curve(np.maximum(y, -34)))[:], 0.8) * S(lo - 3, lo + 3, y) * S(hi + 3, hi - 3, y)
        r = np.hypot(x - 30, y - 30)  # round the ball of the thumb
        lines += flat * groove(r - 34, 0.85) * (y < 27) * (x < 66) * (x > 8)
        lines += (S(0.0, 0.4, n[:, 2])) * (groove(x + 2, 0.7) + 0.6 * groove(x + 8, 0.6)) * 0.8
        lines = np.clip(lines, 0, 1.2)
        h -= 0.32 * lines * (0.6 + 0.4 * b)
        col = mix(np.clip(lines, 0, 1) * 0.38, skin * (0.62, 0.46, 0.42))
    nail = np.zeros(len(p))
    if st["nail"]:
        long = np.array([15, 11.5, 12.2, 11.4, 9.6])[np.where(which < 0, 4, (which + 1) % 5)] * st["nail"]
        r = np.where(which == 4, 0.72, 0.62)
        a = (along - (stops[:, 2] - long - 1.0)) / long  # 0 at the root, 1 at the free edge
        d = np.maximum(np.abs((a - 0.5) * 2), 0) ** 3.2 + (np.abs(side) / r) ** 3.2
        top = finger * S(-0.05, -0.35, np.where(which == 4, n @ PAD, n[:, 2]))
        d = np.where(top > 0, d ** (1 / 3.2), 9)
        nail = S(1.03, 0.96, d) * top
        rim = np.exp(-(((d - 1.05) / 0.07) ** 2)) * top * S(1.05, 0.8, a)
        pink = np.where(skin.mean() > 0.12, 1, 1.6) * skin * (1.12, 0.98, 1.02) + 0.03
        col = mix(nail * 0.85, pink)
        col = mix(nail * S(0.22, 0.08, a - 0.10 * (1 - (side / r) ** 2)) * 0.35, pink * 1.35)
        col = mix(nail * S(0.90, 0.95, a) * 0.6, np.array([0.72, 0.66, 0.58]))
        col = mix(rim * 0.45, skin * (0.66, 0.46, 0.42))
        h += 0.30 * nail - 0.55 * rim
    return np.clip(col, 0.002, 1), h, nail


def load(at):
    """The reduced sculpture: verts, faces, their places in the picture; and the full one."""
    a, d = np.load(at / "hand-low.npz"), np.load(at / "hand.npz")
    cut_ = np.cumsum(a["count"])[:-1]
    return a["verts"], np.split(a["faces"], cut_), np.split(a["tex"], cut_), d["v"].astype(float), d["t"], json.loads((at / "hands.json").read_text())


stand = lambda p: np.stack([-p[..., 1], p[..., 0], p[..., 2]], -1)  # noqa: E731  fingers up, palm to the front


def camera_of(name):
    return gl.camera(VIEWS[name][0], 0, np.array([-10.0, 62.0, 4.0]), 1150.0, 14.6, 2 / 3)


def tone_of(at, headfolder, about):
    if about["style"]["gloved"]:
        return about["colour"]
    return json.loads((Path(headfolder) / "look.json").read_text())["tone"]


def first(at, headfolder, size):
    v, faces, tex, V, T, about = load(at)
    st, tone = about["style"], tone_of(at, headfolder, about)
    a = pt.Atlas(stand(v), faces, tex, size)
    ys, xs = np.nonzero(a.mask)
    local = lambda q: np.stack([q[:, 1], -q[:, 0], q[:, 2]], 1).astype(float)  # noqa: E731
    col, h, nail = rule(local(a.pos[ys, xs]), local(a.nrm[ys, xs]), st, tone)
    full = lambda x: _onto(a, ys, xs, x)  # noqa: E731
    return a, full(col), full(h), full(nail), (stand(V), T), about, tone


def _onto(a, ys, xs, x):
    out = np.zeros((a.size, a.size, *x.shape[1:]), np.float32)
    out[ys, xs] = x
    return out


def show(at, headfolder):
    import cv2

    a, col, h, _, (V, T), about, _ = first(at, headfolder, 2048)
    st = about["style"]
    seen = pt.grow(enc(col).astype(np.float32), a.mask)
    subject = json.loads((Path(headfolder) / "subject.json").read_text())
    who = f"{'an' if subject['noun'][0] in 'aeiou' else 'a'} {subject['noun']}"
    medium = "3D character render" if st["drawn"] else "photograph"
    thing = f"a gloved left hand of {subject['text']}" if st["gloved"] else f"the bare left hand of {who}, the same person whose skin colour the render has"
    skin = "Leather or cloth with real seams, stitching and creases" if st["gloved"] else "Clean plain skin in the character's own drawing style, simple neat nails" if st["drawn"] else f"Real {'' if st['kind'] in ('man', 'woman', 'person') else st['kind'] + ' '}skin with fine pores, knuckle wrinkles, faint veins and tendons, natural creases, short clean {'unpolished ' if st['nail'] else ''}nails"
    if st["kind"] == "alien" and not st["gloved"]:
        skin = "Real alien skin with fine pores and creases, no nails"
    jobs, sheet = [], []
    for name, (_, says) in VIEWS.items():
        cam = camera_of(name)
        b = a.mesh.draw(cam, (2048, 3072))
        uv = b["uv"] * a.size - 0.5
        c = cv2.remap(seen, uv[..., 0].astype(np.float32), uv[..., 1].astype(np.float32), cv2.INTER_LINEAR)
        im = np.where(b["mask"][..., None], np.clip(c * (0.55 + 0.5 * gl.clay(b, cam, colour=(0.8,) * 3) / 255.0), 0, 1), 1.0)
        im = Image.fromarray((im * 255).astype(np.uint8)).resize((1024, 1536), Image.LANCZOS)
        im.save(at / f"hand-{name}-render.png")
        sheet.append(np.asarray(im.resize((512, 768))))
        jobs.append({"out": str(at / f"hand-{name}.png"), "like": [str(at / f"hand-{name}-render.png")], "size": [1024, 1536], "seed": 1,
                     "prompt": f"Turn this 3D render into a sharp high-resolution {medium} of {thing}, showing {says}, fingers pointing up. Keep the exact outline, the pose, the size and the position of every finger. {skin}, in exactly the same skin colour as in the render. Flat even soft studio light, no shadows, plain white background." if not st["gloved"] else f"Turn this 3D render into a sharp high-resolution {medium} of {thing}, showing {says}, fingers pointing up. Keep the exact outline, the pose, the size and the position of every finger. {skin}, in exactly the same colour as in the render. Flat even soft studio light, no shadows, plain white background."})
    Image.fromarray(np.concatenate(sheet, 1)).save(at / "hand-first.png")
    (at / "hand-jobs.json").write_text(json.dumps(jobs, indent=1))


def paint(at, headfolder, *pictures):
    import cv2

    import body

    size = 2048
    a, base, h, nail, (V, T), about, tone = first(at, headfolder, size)
    st, seen = about["style"], []
    # every picture turns the thumb's nail to itself: one of them has the say there
    ys, xs = np.nonzero(a.mask)
    p, n = (np.stack([q[ys, xs, 1], -q[ys, xs, 0], q[ys, xs, 2]], 1).astype(float) for q in (a.pos, a.nrm))
    which, along, _, stops = places(p, chains(st))
    tip, ball = (which == 4) & (along > 0.8 * stops[:, 1]), S(0.0, 0.4, n @ PAD)
    for spec in pictures:
        name, path = spec.split("=", 1)
        cam = camera_of(name)
        n = (2048, 3072)
        pic = np.asarray(Image.open(path).convert("RGB").resize(n, Image.LANCZOS))
        b = a.mesh.draw(cam, n)
        have, want = ~_paper(pic), b["mask"]
        same = (have & want).sum() / max((have | want).sum(), 1)
        if same < 0.80:
            print(f"hands: {name}: the painter moved the hand (outlines agree {same:.2f}), left out")
            continue
        pic = settled(pic, have, want)
        now = ~_paper(pic)
        c, w = pt.sample(a, pic, cam, (), now, edge=8, power=3.0)
        w[ys, xs] *= np.where(tip, ball if name == "palm" else 1.0 if name == "back-thumb" else 0.35 * (1 - nail[ys, xs]), LEAD.get(name, 1.0))
        print(f"hands: {name}: outlines agree {same:.3f}, settled {(now & want).sum() / (now | want).sum():.3f}")
        seen.append((c, w))
    colour = pt.blend(a, seen, base)[0] if seen else base
    if seen:  # the painter's lamp goes; which place is paler or redder follows the rule most of the way
        m = a.mask.astype(np.float32)
        d = pt._spread(a, np.log(np.maximum(colour, 1e-3)) - np.log(np.maximum(base, 1e-3)), m * (1 - nail), size / 26)[0]
        d -= np.average(d.reshape(-1, 3), axis=0, weights=m.ravel())
        colour = np.clip(colour * np.exp(-0.88 * d), 0, 1).astype(np.float32)
    colour = body.mend(a, colour)
    skin = lin(np.array([int(tone[j : j + 2], 16) / 255 for j in (1, 3, 5)]))
    back = (a.nrm[ys, xs][:, 2] < -0.2) & (nail[ys, xs] < 0.1)
    gain = np.clip(skin / np.median(colour[ys, xs][back], 0), 0.5, 2.0)
    print(f"hands: skin brought to {tone} by {gain.round(2)}")
    colour = np.clip(colour * gain.astype(np.float32), 0, 1)
    # a nail keeps its shine and its half-moon, and the pink the rule gives it
    lum, own = colour.mean(2, keepdims=True), base / np.maximum(base.mean(2, keepdims=True), 1e-3)
    colour = colour + (lum * own * 0.92 - colour) * (cv2.GaussianBlur(nail, (0, 0), 2)[..., None] * 0.7 if seen else 0)
    near = pt.scan_normals(a, V, None, gl.normals(V, T), 5.0)
    n_ = pt.tangent_normals(a, near)
    texel = float(np.sqrt((np.linalg.norm(np.cross(*(a.verts[a.tris][:, k] - a.verts[a.tris][:, 0] for k in (1, 2))), axis=1) / 2).sum() / a.mask.sum()))
    fine = pt.detail_height(colour, a, 0.8, 7.0, 0.10) * (1 - 0.8 * nail) if seen else 0
    h_ = cv2.GaussianBlur((h * (0.7 if seen else 1.0) / texel + fine * 1.6).astype(np.float32), (0, 0), 1.0)
    gy, gx = np.gradient(h_)
    m = cv2.erode(a.mask.astype(np.uint8), np.ones((5, 5), np.uint8))[..., None]
    n_ = pt.add_normals(n_, np.stack([-gx, -gy, np.ones_like(gx)], 2) * m + np.array([0, 0, 1.0]) * (1 - m))
    rough = np.where(nail > 0.5, 0.34, 0.55 if not st["gloved"] else 0.6).astype(np.float32)
    rough = np.clip(cv2.GaussianBlur(rough, (0, 0), 2) - 0.4 * (fine if seen else 0), 0.25, 0.9)
    ao = gl.sky(a.verts, a.tris, a.verts, gl.normals(a.verts, a.tris), 45.0)
    aom = gl.Mesh(a.verts, a.tris, None, a.uv, np.repeat(ao[:, None], 3, 1)).draw(None, (size, size))["col"][..., 0]
    orm = np.stack([0.35 + 0.65 * aom, rough, np.zeros_like(rough)], 2)
    out = {"colour": pt.grow(enc(colour).astype(np.float32), a.mask), "normal": np.where(a.mask[..., None], n_ * 0.5 + 0.5, (0.5, 0.5, 1)).astype(np.float32), "surface": pt.grow(orm.astype(np.float32), a.mask)}
    np.savez(at / "hand-pictures.npz", **{k: x.astype(np.float16) for k, x in out.items()})
    sheet = []
    for name in ("palm", "back", "thumb", "back-little"):
        cam = camera_of(name)
        b = a.mesh.draw(cam, (1024, 1536))
        uv = b["uv"] * size - 0.5
        c = cv2.remap(out["colour"], uv[..., 0].astype(np.float32), uv[..., 1].astype(np.float32), cv2.INTER_LINEAR)
        sheet.append(np.where(b["mask"][..., None], np.clip(c * (0.5 + 0.55 * gl.clay(b, cam, colour=(0.8,) * 3) / 255.0), 0, 1), 0.9))
    Image.fromarray((np.concatenate(sheet, 1) * 255).astype(np.uint8)).save(at / "hand-painted.png")


def _paper(pic):
    import body

    return body.paper(pic, 3)


def settled(pic, have, want):
    """The picture moved onto the sculpture by their outlines: a finger as a whole, so that no wrinkle on it is bent."""
    import cv2

    h, w = want.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    total = np.zeros((h, w, 2), np.float32)
    far = lambda m: cv2.distanceTransform(m.astype(np.uint8), cv2.DIST_L2, 5) - cv2.distanceTransform((~m).astype(np.uint8), cv2.DIST_L2, 5)  # noqa: E731  inside positive
    goal, mine = far(want), far(have)
    gy, gx = np.gradient(cv2.GaussianBlur(goal, (0, 0), 3))
    band = np.exp(-((goal / 6) ** 2)).astype(np.float32)
    soft = lambda x, s: cv2.resize(cv2.GaussianBlur(cv2.resize(x, (w // 4, h // 4), interpolation=cv2.INTER_AREA), (0, 0), s / 4), (w, h), interpolation=cv2.INTER_CUBIC)  # noqa: E731
    for wide in (120, 90, 60, 60, 45, 45, 45):  # along the outline, each place says how far off it is
        off = np.clip(cv2.remap(mine, xx + total[..., 0], yy + total[..., 1], cv2.INTER_LINEAR), -60, 60) - np.clip(goal, -60, 60)
        way = np.dstack([gx, gy]) * -off[..., None]
        total += (soft((way * band[..., None]).astype(np.float32), wide) / np.maximum(soft(band, wide), 1e-3)[..., None]).astype(np.float32)
    return cv2.remap(pic, xx + total[..., 0], yy + total[..., 1], cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE)


# --- on with the new ones ---------------------------------------------------------------------------------------------

def weights(p, st):
    """Which bones hold it: the nearest one's flesh, softly where two are as near."""
    c, raw = chains(st), []
    for name, (q, r) in c.items():
        for j, joint in enumerate(THUMBS if name == "Thumb" else JOINTS):
            raw.append((name + joint, segments(p, q[j], q[j + 1])[0] - r * (0.95 - 0.1 * j)))
        if name != "Thumb":
            raw.append(("Hand", segments(p, np.array([10.0, q[0][1] * 0.5, 0]), q[0] - (3, 0, 0))[0] - r * 1.15))
    raw.append(("Hand", segments(p, np.array([-5.0, 0, 0]), np.array([45.0, -4, 0]))[0] - 24))
    names = list(dict.fromkeys(n for n, _ in raw))
    d = np.stack([np.min([x for m, x in raw if m == n], 0) for n in names], 1)
    w = np.exp(-(d - d.min(1, keepdims=True)) / 2.6)
    arm = 1 - held(p[:, 0])
    w = w / w.sum(1, keepdims=True) * (1 - arm[:, None])
    return {**{n: w[:, k] for k, n in enumerate(names)}, "LowerArm": arm}


held = lambda x: S(-38, 6, x)  # noqa: E731  how much of the wrist goes with the hand


def sliced(v, tris, tex, weights, s, level, mine):
    """A mesh cut off clean where `s` (one number a corner) passes `level`; only triangles with a corner in `mine` are cut, and what lies beyond goes.
    Returns the mesh and the edges of the cut, each as its triangle had it."""
    v, s, weights = list(v), list(s), {k: list(w) for k, w in weights.items()}
    made, out, looks, rim = {}, [], [], []

    def between(i, j):
        i, j = min(i, j), max(i, j)
        if (i, j) not in made:
            t = (level - s[i]) / (s[j] - s[i])
            made[i, j] = len(v)
            v.append(v[i] * (1 - t) + v[j] * t)
            s.append(level)
            for w in weights.values():
                w.append(w[i] * (1 - t) + w[j] * t)
        return made[i, j]

    for f, q in zip(tris, tex):
        f = [int(i) for i in f]
        if not mine[f].any() or max(s[i] for i in f) <= level:
            out.append(f)
            looks.append(q)
            continue
        if min(s[i] for i in f) >= level:
            continue
        ring, spots = [], []
        for k in range(len(f)):
            i, j = f[k], f[(k + 1) % len(f)]
            a, b = q[k], q[(k + 1) % len(f)]
            if s[i] <= level:
                ring.append(i)
                spots.append(a)
            if (s[i] <= level) != (s[j] <= level):
                t = (level - s[i]) / (s[j] - s[i])
                ring.append(between(i, j))
                spots.append(a * (1 - t) + b * t)
        new = [k for k in range(len(ring)) if s[ring[k]] == level and ring[k] in made.values()] if len(ring) > 2 else []
        for k in range(1, len(ring) - 1):
            out.append([ring[0], ring[k], ring[k + 1]])
            looks.append(np.array([spots[0], spots[k], spots[k + 1]]))
        if len(new) == 2:
            a, b = new if (new[0] + 1) % len(ring) == new[1] else new[::-1]
            rim.append((ring[a], ring[b], spots[a], spots[b]))
    return np.array(v), out, looks, {k: np.array(w) for k, w in weights.items()}, rim


def bared(v, tris, tex, weights, rims, about):
    """Bare arms end in one clean ring round the forearm, just short of the ragged edge the cut left. `rims` gets the ring."""
    for side in ("left", "right"):
        a = about[side]
        if not a["bare"]:
            continue
        wrist, along = np.array(a["wrist"]), np.array(a["frame"])[0]
        s = (v - wrist) @ along
        off = np.linalg.norm(v - wrist - s[:, None] * along, axis=1)
        arm = sum(w for n, w in weights.items() if n.startswith(side) and any(k in n for k in ("LowerArm", "Hand", *FINGERS, "Thumb")))
        mine = (s > -120) & (off < 90) & (arm > 0.5)
        level = float(np.percentile((rims[side] - wrist) @ along, 2)) - 3.0
        n = len(v)
        v, tris, tex, weights, edge = sliced(v, tris, tex, weights, s, level, mine)
        rims[side] = v[n:]
        a["edge"] = level
        print(f"hands: the {side} arm ends in a ring of {len(v) - n} corners, {-level:.0f} mm above the wrist, {np.ptp((v[n:] - wrist) @ np.array(a['frame'])[1]):.0f} mm across")
    return v, tris, tex, weights


def met(v, rims, about):
    """The rings of bare arms laid onto the edges of the hands, which have fewer corners: no lip, no gap. In place."""
    from scipy.spatial import cKDTree

    for side, rim in rims.items():
        if not about[side].get("loop"):
            continue
        far, own = cKDTree(rim).query(v)
        own = np.nonzero(far < 1e-6)[0]
        a, b = np.array(about[side].pop("loop")).transpose(1, 0, 2)
        on = np.clip(((v[own][:, None] - a) * (b - a)).sum(2) / np.maximum(((b - a) ** 2).sum(1), 1e-9), 0, 1)
        spot = a + on[..., None] * (b - a)
        d = np.linalg.norm(spot - v[own][:, None], axis=2)
        best = d.argmin(1)
        print(f"hands: the {side} arm's ring moved by {d.min(1).max():.2f} mm at most to meet the hand")
        v[own] = spot[np.arange(len(own)), best]


def parts(at, rims, tone=None):
    """Both hands in the body's millimetres (floor 0), and what they look like. `rims`: {side: the edge of the opening}."""
    from face.contract import Part

    v, faces, tex, _, _, about = load(at)
    st, both = about["style"], []
    for side in ("left", "right"):
        a = about[side]
        frame, k, wrist = np.array(a["frame"]), a["size"], np.array(a["wrist"])
        p = v.copy()
        rim = (rims[side] - wrist) @ frame.T / k
        turn = lambda q: np.arctan2(q[:, 1], q[:, 2])  # noqa: E731
        bins = np.linspace(-np.pi, np.pi, 25)
        mid = (bins[1:] + bins[:-1]) / 2
        r_, t_ = np.hypot(rim[:, 1], rim[:, 2]), turn(rim)
        wide = np.array([np.median(r_[np.abs((t_ - m + np.pi) % (2 * np.pi) - np.pi) < 0.35]) if (np.abs((t_ - m + np.pi) % (2 * np.pi) - np.pi) < 0.35).any() else np.nan for m in mid])
        wide = np.where(np.isfinite(wide), wide, np.nanmedian(wide))
        around = lambda q: np.interp(turn(q), np.r_[mid - 2 * np.pi, mid, mid + 2 * np.pi], np.tile(wide, 3))  # noqa: B023, E731
        r = np.maximum(np.hypot(p[:, 1], p[:, 2]), 1e-6)
        edge = float(np.median(rim[:, 0]))
        its, (f0, t0) = weights(v, st), (faces, tex)
        if a["bare"]:  # the wrist takes the arm's own girth where they meet, corner for corner
            order = np.argsort(t_)
            around = lambda q: np.interp(turn(q), np.r_[t_[order] - 2 * np.pi, t_[order], t_[order] + 2 * np.pi], np.tile(r_[order], 3))  # noqa: B023, E731
            p, f0, t0, its, loop = sliced(p, f0, t0, its, -p[:, 0], -edge, np.ones(len(p), bool))
            r = np.maximum(np.hypot(p[:, 1], p[:, 2]), 1e-6)
            w = S(edge + 55, edge, p[:, 0])
            new = r * (1 - w) + around(p) * w
        else:  # inside the cuff, with room to spare
            w = S(edge + 14, edge - 2, p[:, 0])
            new = np.minimum(r, r * (1 - w) + np.maximum(around(p) - 4.0 / k, 12) * w)
        p[:, 1:] *= (new / r)[:, None]
        keep = [i for i, f in enumerate(f0) if a["bare"] or p[f][:, 0].max() > edge - 48 / k]
        f_, t2 = [f0[i] for i in keep], [t0[i] for i in keep]
        if a["bare"]:  # and goes on a little way inside the arm, so that no light comes through where they meet
            own = sorted({i for e in loop for i in e[:2]})
            a["loop"] = [(wrist + p[list(e[:2])] * k @ frame).tolist() for e in loop]
            deep = {i: len(p) + j for j, i in enumerate(own)}
            p = np.concatenate([p, p[own] * (1, 0.97, 0.97) - (5 / k, 0, 0)])
            its = {n: np.r_[x, x[own]] for n, x in its.items()}
            for i, j, ti, tj in loop:
                f_.append([j, i, deep[i], deep[j]])
                t2.append(np.array([tj, ti, ti, tj]))
        if side == "right":
            f_, t2 = [f[::-1] for f in f_], [q[::-1] for q in t2]
        both.append((wrist + p * k @ frame, f_, t2, {(side + n): x for n, x in its.items()}))
    n, m = len(both[0][0]), len(both[1][0])
    out = Part("hands", np.concatenate([b[0] for b in both]), [np.asarray(f) + (n if i else 0) for i, b in enumerate(both) for f in b[1]], [q for b in both for q in b[2]], "hands")
    out.weights = {**{k_: np.r_[x, np.zeros(m)] for k_, x in both[0][3].items()}, **{k_: np.r_[np.zeros(n), x] for k_, x in both[1][3].items()}}
    return out, {k_: x.astype(np.float32) for k_, x in np.load(at / "hand-pictures.npz").items()}, about


if __name__ == "__main__":
    start = time.time()
    globals()[sys.argv[2]](Path(sys.argv[1]), *sys.argv[3:])
    print(f"hands {sys.argv[2]}: {time.time() - start:.0f} s")
