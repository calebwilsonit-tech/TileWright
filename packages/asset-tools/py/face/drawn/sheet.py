# SPDX-License-Identifier: GPL-3.0-or-later
"""Reads a character sheet: lays it over its style, refuses what it does not know, turns every way of giving an outline into points, and
applies the sliders. Everything here is in hundredths of the head's height: x 0 on the middle line and positive to the character's
left, y 0 at the chin and 100 at the top of the skull, z 0 in the middle of the head and positive forwards."""

import colorsys
import copy
import glob
import json
import math
import os
import re

import numpy as np

from ..contract import ARKIT
from ..kit import area, inside, rgb
from ..maths import Cubic, chord

HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as f:
        return json.load(f)


FIELDS, ADJUST = _load("fields.json"), _load("adjust.json")
STYLES = {os.path.basename(p)[:-5]: p for p in sorted(glob.glob(os.path.join(HERE, "styles", "*.json")))}


def fail(where, why):
    raise SystemExit(f"The character sheet, at {where}: {why}")


# --- styles -----------------------------------------------------------------------------------------------------------


def laid_over(under, over):
    """`over` on top of `under`: objects are merged, everything else is replaced; null takes it away."""
    if isinstance(under, dict) and isinstance(over, dict):
        out = dict(under)
        for k, v in over.items():
            out[k] = laid_over(under[k], v) if k in under and k not in ("shape", "outline", "front", "side") else v
        return out
    return over


def style_of(style, styles=None, depth=0):
    if style is None:
        return {}
    if isinstance(style, str):
        if styles and style in styles:
            found = styles[style]
        elif style in STYLES:
            found = _load(os.path.join("styles", STYLES[style]))
        else:
            fail("style", f"there is no style called {style!r}. There are: {', '.join(sorted({*STYLES, *(styles or {})}))}.")
    elif isinstance(style, dict):
        found = style
    else:
        fail("style", "give a style's name or an object")
    if depth > 6:
        fail("style", "styles are laid over each other in a circle")
    return laid_over(style_of(found.get("style"), styles, depth + 1), {k: v for k, v in found.items() if k != "style"})


# --- outlines ---------------------------------------------------------------------------------------------------------


def _ring(n, power=2.0):
    a = np.arange(n) / n * 2 * math.pi
    c, s = np.cos(a), np.sin(a)
    return np.stack([np.sign(c) * np.abs(c) ** (2 / power), np.sign(s) * np.abs(s) ** (2 / power)], axis=1)


NAMED = {
    "round": lambda: _ring(32),
    "square": lambda: _ring(40, 6),
    "tall": lambda: _ring(36, 2.6),
    "almond": lambda: [(-1, -0.25), (-0.6, 0.45), (0, 0.95), (0.6, 0.75), (1, 0.15), (0.5, -0.65), (-0.1, -1), (-0.65, -0.75)],
    "drop": lambda: [(0, 1), (0.35, 0.35), (0.75, -0.25), (0.7, -0.75), (0, -1), (-0.7, -0.75), (-0.75, -0.25), (-0.35, 0.35)],
    "leaf": lambda: [(-1, 0), (-0.4, 0.75), (0.3, 0.75), (1, 0), (0.3, -0.75), (-0.4, -0.75)],
    "bean": lambda: [(-1, 0.1), (-0.55, 0.95), (0, 0.6), (0.55, 0.95), (1, 0.1), (0.5, -0.9), (0, -0.75), (-0.5, -0.9)],
    "half": lambda: [(-1, 1), (1, 1), (0.75, -0.3), (0, -1), (-0.75, -0.3)],
    "dome": lambda: [(-1, -1), (-0.8, 0.2), (0, 1), (0.8, 0.2), (1, -1)],
    "diamond": lambda: [(0, 1), (1, 0), (0, -1), (-1, 0)],
    "triangle": lambda: [(0, 1), (1, -1), (-1, -1)],
    "box": lambda: [(-1, 1), (1, 1), (1, -1), (-1, -1)],
    "slit": lambda: [(0, 1), (0.8, 0.3), (0.8, -0.3), (0, -1), (-0.8, -0.3), (-0.8, 0.3)],
    "star": lambda: [((1 if k % 2 == 0 else 0.42) * math.sin(k * math.pi / 5), (1 if k % 2 == 0 else 0.42) * math.cos(k * math.pi / 5)) for k in range(10)],
    "heart": lambda: [(0, 0.55), (0.45, 1), (0.95, 0.65), (0.85, 0), (0, -1), (-0.85, 0), (-0.95, 0.65), (-0.45, 1)],
    "crescent": lambda: [(-1, 0.6), (-0.6, -0.5), (0, -1), (0.6, -0.5), (1, 0.6), (0.5, 0), (0, -0.25), (-0.5, 0)],
}


def corners(p, sharp=52):
    """Which points of a closed line are corners: where it turns by more than `sharp` degrees."""
    a, b = p - np.roll(p, 1, axis=0), np.roll(p, -1, axis=0) - p
    turn = np.abs(np.degrees(np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(1))))
    return np.nonzero(turn > sharp)[0]


def _spline(p, count, loop=False):
    if loop:
        p = np.vstack([p, p[:1]])
    if len(p) < 3:
        fine = np.stack([np.linspace(p[0, k], p[-1, k], count * 4) for k in range(p.shape[1])], axis=1)
    else:
        knots = chord(p)
        fine = Cubic(knots, p, loop)(np.linspace(0, knots[-1], max(count, 4) * 6))
    length = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(fine, axis=0), axis=1))])
    want = np.linspace(0, length[-1], count + 1)
    return np.stack([np.interp(want, length, fine[:, k]) for k in range(p.shape[1])], axis=1)[:-1]


def smooth(points, sharp=None, count=96):
    """A closed line of about `count` steps: curved through its points, but with a corner wherever the points turn sharply."""
    p = np.asarray(points, float)
    sharp = corners(p) if sharp is None else np.asarray(sharp, int)
    if len(sharp) == 0:
        return _spline(p, count, True)
    total = np.linalg.norm(p - np.roll(p, 1, axis=0), axis=1).sum()
    out = []
    for i, a in enumerate(sharp):
        b = sharp[(i + 1) % len(sharp)]
        n = (b - a) % len(p) or len(p)
        run = p[(a + np.arange(n + 1)) % len(p)]
        size = np.linalg.norm(np.diff(run, axis=0), axis=1).sum()
        out.append(_spline(run, max(2, round(count * size / total))))
    return np.concatenate(out)


def wander(n, seed, waves=5):
    """Smooth unevenness round a closed line of n points, about -1..1."""
    rng = np.random.default_rng(seed)
    a = np.arange(n) / n * 2 * math.pi
    return sum(rng.normal() * np.cos(k * a + rng.random() * 6.3) / k**0.5 for k in range(2, 2 + waves)) / 2.2


class Reader:
    def __init__(self, sheet, drawing):
        self.sheet, self.drawing = sheet, drawing
        self.hand = {k: v[2] for k, v in FIELDS["hand"].items()} | (sheet.get("hand") or {})
        self.count = 0
        frame = sheet.get("frame") or {}
        self.frame = None
        if frame:
            try:
                crown, chin = np.asarray(frame["crown"], float), np.asarray(frame["chin"], float)
                size = chin[1] - crown[1]
            except (KeyError, TypeError, ValueError, IndexError):
                fail("frame", "give {\"crown\": [px, py], \"chin\": [px, py]}")
            if size < 8:
                fail("frame", "the chin must be below the crown, in pixels counted from the top left")
            self.frame = lambda p: np.stack([(p[:, 0] - (chin[0] + crown[0]) / 2) * 100 / size, (chin[1] - p[:, 1]) * 100 / size], axis=1)

    def pixels(self, where, p):
        if self.frame is None:
            fail(where, "pixels need a \"frame\": where the crown and the chin are in the drawing")
        return self.frame(np.asarray(p, float))

    def numbers(self, where, value, width=(2, 3)):
        try:
            p = np.asarray(value, float)
        except (TypeError, ValueError):
            fail(where, "every point must be numbers")
        if p.ndim != 2 or p.shape[1] not in width or not np.isfinite(p).all():
            fail(where, f"give a list of points, each {' or '.join(str(w) for w in width)} numbers")
        return p

    def points(self, where, value):
        """A line's points."""
        if isinstance(value, dict):
            if "px" in value:
                return self.pixels(where, self.numbers(where, value["px"], (2,)))
            if "stroke" in value:
                found = next((s for s in (self.drawing or {}).get("strokes", []) if s["id"] == value["stroke"]), None)
                if found is None:
                    fail(where, f"the drawing has no stroke {value['stroke']}")
                p = self.pixels(where, found["path"])
                return p[::-1] if value.get("reverse") else p
            fail(where, "give a list of points, {\"px\": [...]} or {\"stroke\": n}")
        return self.numbers(where, value)

    def outline(self, where, value):
        """A closed line: (points anticlockwise, is it within -1..1)."""
        unit, sharp, plain = False, None, False
        if isinstance(value, str):
            if value not in NAMED:
                fail(where, f"there is no shape called {value!r}. There are: {', '.join(NAMED)}.")
            p, unit = np.array(NAMED[value](), float), True
        elif isinstance(value, dict):
            sharp, plain = value.get("corners"), value.get("smooth") is False
            if "region" in value:
                ids = value["region"] if isinstance(value["region"], list) else [value["region"]]
                regions = {r["id"]: r for r in (self.drawing or {}).get("regions", [])}
                missing = [i for i in ids if i not in regions]
                if missing:
                    fail(where, f"the drawing has no region {missing[0]}" + ("" if self.drawing else " (no drawing was read: give one)"))
                p = regions[ids[0]]["outline"] if len(ids) == 1 else _together([regions[i]["outline"] for i in ids])
                p = self.pixels(where, p)
            elif "px" in value:
                p = self.pixels(where, self.numbers(where, value["px"], (2,)))
            elif "ellipse" in value:
                x, y, rx, ry = value["ellipse"]
                p = _ring(40, value.get("square", 2)) * (rx, ry) + (x, y)
                sharp = []
            elif "half" in value:
                h = self.numbers(where, value["half"], (2,))
                other = h[::-1] * (-1, 1)
                p = np.concatenate([h, [q for q in other if abs(q[0]) > 1e-6]])
            elif "points" in value:
                p = self.numbers(where, value["points"], (2,))
            else:
                fail(where, "give points, {\"half\": [...]}, {\"ellipse\": [x, y, rx, ry]}, {\"region\": n} or {\"px\": [...]}")
            unit = bool(value.get("unit"))
        else:
            p = self.numbers(where, value, (2,))
        if len(p) < 3:
            fail(where, "an outline needs at least 3 points")
        p = np.asarray(p, float)
        if area(p) < 0:
            p = p[::-1]
            sharp = None if sharp is None else sorted(len(p) - 1 - int(i) for i in sharp)
        if plain:
            sharp = np.arange(len(p))
        out = smooth(p, sharp)
        # points given as "smooth": false are meant exactly: a tooth, a shard, a badge
        return (out if plain else self.drawn(out, unit)), unit

    def drawn(self, p, unit=False):
        """An outline as this style's hand would draw it."""
        h = self.hand
        self.count += 1
        size = np.ptp(p, axis=0).max()
        if h["round"] > 0:
            n = max(1, round(len(p) * 0.07 * h["round"]))
            k = np.hanning(2 * n + 3)[1:-1]
            k /= k.sum()
            wide = np.concatenate([p[-n:], p, p[:n]])
            p = np.stack([np.convolve(wide[:, i], k, "valid") for i in (0, 1)], axis=1)
        if h["angular"] > 0:
            n = int(round(22 - 16 * h["angular"]))
            keep = _simplest(p, n)
            p = np.concatenate([a + (b - a) * np.linspace(0, 1, 7)[:-1, None] for a, b in zip(keep, np.roll(keep, -1, axis=0))])
        if (h["wobble"] or h["swell"]) and not unit:
            run = np.roll(p, -1, axis=0) - np.roll(p, 1, axis=0)
            out = np.stack([run[:, 1], -run[:, 0]], axis=1) / np.maximum(np.linalg.norm(run, axis=1, keepdims=True), 1e-9)
            p = p + out * (h["swell"] + min(h["wobble"], size * 0.06) * wander(len(p), self.count))[:, None]
        return p


def _simplest(p, n):
    """The n points of a closed line that say most about its shape."""
    keep = list(range(len(p)))
    while len(keep) > n:
        q = p[keep]
        a, b = np.roll(q, 1, axis=0), np.roll(q, -1, axis=0)
        cost = np.abs((q[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1]) - (q[:, 1] - a[:, 1]) * (b[:, 0] - a[:, 0]))
        keep.pop(int(cost.argmin()))
    return p[keep]


def _together(outlines):
    """One outline round several that touch each other."""
    from . import trace

    every = np.concatenate([np.asarray(o, float) for o in outlines])
    lo, size = every.min(0), max(np.ptp(every, axis=0).max(), 1e-6)
    n = 260
    g = np.stack(np.meshgrid(np.arange(n), np.arange(n)), axis=-1).reshape(-1, 2) / (n - 20) * size + lo - 10 / (n - 20) * size
    m = np.zeros(n * n, bool)
    for o in outlines:
        m |= inside(g, np.asarray(o, float))
    m = m.reshape(n, n)
    for _ in range(4):  # the ink between them goes too
        closed = trace._grow(m, 4)
        m = m | ~trace._grow(~closed, 4)
        marks = trace.label(m.astype(int))
        ids, count = np.unique(marks[m], return_counts=True)
        if len(ids) == 1:
            break
    if len(ids) > 1:
        fail("a list of regions", "they do not touch each other")
    outside = trace.label(m.astype(int)) == trace.label(m.astype(int))[0, 0]
    return trace.simplify(trace.boundary(~outside), 34) / (n - 20) * size + lo - 10 / (n - 20) * size


# --- checking and reading -------------------------------------------------------------------------------------------------

LISTS = {"pieces": "piece", "marks": "mark", "passes": "pass", "bumps": "bump", "layers": "layer"}
NESTED = {"colourRule", "hand", "line", "surface", "head", "eyes", "mouth", "neck", "body", "bodyForm", "limb", "limbOver", "limbEnd", "motion", "lidLine"}


def _check(reader, where, section, value, partial=False):
    if not isinstance(value, dict):
        fail(where, "an object is needed here")
    known = FIELDS[section]
    out = {}
    for key, v in value.items():
        at = f"{where}.{key}" if where else key
        if key not in known:
            fail(at, f"unknown. Here you can say: {', '.join(known)}.")
        spec = known[key]
        kind = spec[0]
        if v is None:
            out[key] = None
        elif kind == "number":
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not spec[3] <= v <= spec[4]:
                fail(at, f"give a number from {spec[3]} to {spec[4]}, not {v!r}")
            out[key] = float(v)
        elif kind == "bool":
            out[key] = bool(v)
        elif kind == "pair":
            if not (isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) for x in v)):
                fail(at, "give two numbers")
            out[key] = np.array(v, float)
        elif kind == "outline":
            out[key] = reader.outline(at, v)
        elif kind == "points":
            if isinstance(v, list) and v and not isinstance(v[0], list):  # one point
                out[key] = reader.numbers(at, [v])[0]
            else:
                out[key] = reader.points(at, v)
        elif kind == "widths":
            out[key] = np.atleast_1d(np.asarray(v, float))
        elif kind == "colour":
            if not isinstance(v, str):
                fail(at, "give a colour's name or #rrggbb")
            out[key] = v
        elif kind in LISTS:
            v = v if isinstance(v, list) else [v]
            out[key] = [_check(reader, f"{at}[{i}]", LISTS[kind], x) for i, x in enumerate(v)]
        elif kind in NESTED:
            out[key] = _check(reader, at, kind, v)
        elif kind == "surfaces":
            out[key] = {k: _check(reader, f"{at}.{k}", "surface", x) for k, x in v.items()}
        elif "|" in kind:
            if v not in kind.split("|"):
                fail(at, f"it is one of {', '.join(kind.split('|'))}, not {v!r}")
            out[key] = v
        elif kind == "weights":
            strange = [n for n in v if n not in ARKIT and f"{n}Left" not in ARKIT]
            if strange:
                fail(at, f"there is no face shape called {strange[0]!r}")
            out[key] = both_sides(v)
        else:
            out[key] = v
    return out


def both_sides(weights):
    """Face shapes, where a name without Left or Right means both."""
    out = {}
    for n, w in (weights or {}).items():
        for name in ([n] if n in ARKIT else [f"{n}Left", f"{n}Right"]):
            out[name] = float(w)
    return out


BASE = {
    "palette": {"skin": "#e0ac86", "ink": "#2a1d24", "eyeWhite": "#f7f3ea", "iris": "#4a6c8c", "pupil": "#16121a", "light": "#ffffff", "mouthInside": "#5a1f2a", "teeth": "#f4eee0", "tongue": "#c9606a", "hair": "#4a3428"},
    "head": {"front": {"half": [[0, 100], [24, 95], [36, 74], [36, 50], [30, 24], [15, 4], [0, 0]]}, "colour": "skin"},
    "eyes": {"kind": "set", "at": [16, 46], "size": [18, 11], "shape": "almond", "white": "eyeWhite", "lid": "skin", "layers": [{"size": [0.5, 0.85], "colour": "iris"}, {"size": [0.24, 0.42], "colour": "pupil"}]},
    # Leave room above the chin for the lower teeth when a full jaw opening meets a sideways smile.
    "mouth": {"at": [0, 20], "colour": "ink", "inside": "mouthInside", "tongue": "tongue", "teeth": {"upper": 3, "lower": 2, "colour": "teeth"}},
    "neck": {},
    "line": {"colour": "ink"},
}


def read(sheet, style=None, adjust=None, drawing=None, styles=None):
    """The finished sheet, everything in it as arrays, floats and linear colours."""
    if not isinstance(sheet, dict):
        fail("the top", "an object is needed")
    whole = laid_over(laid_over(BASE, laid_over(style_of(style, styles), style_of(sheet.get("style"), styles))), {k: v for k, v in sheet.items() if k != "style"})
    if whole.get("frame"):
        drawing = {**(drawing or {})}
    reader = Reader(whole, drawing)
    out = _check(reader, "", "sheet", {k: v for k, v in copy.deepcopy(whole).items() if k != "style"})
    out["adjust"] = slide = {k: v["default"] for k, v in ADJUST.items()}
    for k, v in (adjust or {}).items():
        if k not in ADJUST:
            fail(f"adjust.{k}", f"unknown. There are: {', '.join(ADJUST)}.")
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not ADJUST[k]["min"] <= v <= ADJUST[k]["max"]:
            fail(f"adjust.{k}", f"it goes from {ADJUST[k]['min']} to {ADJUST[k]['max']}")
        slide[k] = float(v)
    own = style_of(style, styles).get("palette") or {}
    own = {**own, **(style_of(sheet.get("style"), styles).get("palette") or {})}
    given = sheet.get("palette") or {}
    colours = Palette(out, {k for k in given if given[k] != own.get(k)})
    out["colour"] = colours
    for key in ("eyes", "head", "mouth"):
        out[key] = {**{k: v[2] for k, v in FIELDS[key].items() if len(v) > 2}, **out[key]}
    _place_eyes(out["eyes"])
    return out


def _place_eyes(e):
    """An eye given by its real outline is where that outline is."""
    p, unit = e["shape"]
    if not unit:
        lo, hi = p.min(0), p.max(0)
        e["at"], e["size"] = (lo + hi) / 2, hi - lo
        e["shape"] = ((p - e["at"]) / (e["size"] / 2), True)
        if e["at"][0] < 0:  # it was the right eye that was traced
            e["shape"] = (e["shape"][0][::-1] * (-1, 1), True)
            e["at"] = e["at"] * (-1, 1)


class Palette:
    """Named colours as linear light, after what the style does to colours."""

    def __init__(self, sheet, ruled):
        self.ruled = ruled  # the character's own colours; the style's are already as it wants them
        self.named, rule = sheet.get("palette") or {}, sheet.get("colours") or {}
        self.s, self.v = rule.get("saturation"), rule.get("value")
        self.lean = rule.get("lean") or 0
        self.towards = rgb(rule["towards"]) if rule.get("towards") else None
        for k, v in self.named.items():
            if not (isinstance(v, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v)):
                fail(f"palette.{k}", f"give #rrggbb, not {v!r}")

    def __call__(self, name, where="a colour"):
        if name is None:
            fail(where, "a colour is needed")
        code = self.named.get(name, name)
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", code):
            fail(where, f"there is no colour called {name!r} in the palette. There are: {', '.join(self.named)}.")
        c = [int(code[i : i + 2], 16) / 255 for i in (1, 3, 5)]
        if name in self.named and name not in self.ruled:
            return rgb(code)
        h, s, v = colorsys.rgb_to_hsv(*c)
        if self.s is not None and s > 0.02:
            s = min(max(s, self.s[0]), self.s[1])
        if self.v is not None:
            v = min(max(v, self.v[0]), self.v[1])
        c = np.array(colorsys.hsv_to_rgb(h, s, v))
        c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
        return c if self.towards is None else c * (1 - self.lean) + self.towards * self.lean
