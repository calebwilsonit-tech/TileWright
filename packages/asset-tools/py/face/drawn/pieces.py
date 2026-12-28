# SPDX-License-Identifier: GPL-3.0-or-later
"""The things a character is put together from. A new kind of piece is one function here: it gives a list of Parts in millimetres."""

import math

import numpy as np

from .. import kit
from ..maths import smoothstep
from .sheet import fail, smooth

KINDS = {}
SIDES = {"left": "right", "right": "left"}


def kind(name):
    def keep(f):
        KINDS[name] = f
        return f

    return keep


# --- where a piece is, and the sliders that change it -----------------------------------------------------------------


def _lines(q):
    """The places a piece's points are kept in, and whether they are heights only."""
    for key in ("path", "roots"):
        if q.get(key) is not None:
            yield key, q[key]


def middle(q):
    if q.get("at") is not None:
        a = np.asarray(q["at"], float)
        return a if len(a) == 3 else np.array([*a, q.get("z") or 0.0])
    for key in ("outline", "front"):
        if q.get(key) is not None and not q[key][1]:
            p = q[key][0]
            c = (p.min(0) + p.max(0)) / 2
            return np.array([q.get("z") or 0.0, c[1], c[0]]) if q.get("plane") == "side" else np.array([*c, q.get("z") or 0.0])
    for _, p in _lines(q):
        c = p.mean(0)
        return np.array([*c[:2], c[2] if len(c) > 2 else q.get("z") or 0.0])
    return None


def scale(q, shift, factor, wide=1.0, thick=1.0, about="middle"):
    """Move a piece by `shift` and make it `factor` as big, in place."""
    for key in ("thick",):
        if q.get(key) is not None and q["kind"] != "strand":
            q[key] = q[key] * factor * thick
    if q.get("wide") is not None:
        q["wide"] = q["wide"] * factor * wide
    c = middle(q)
    if c is None:
        return
    shift = np.array([*shift, 0.0])
    if about == "root":  # an ear grows out of the head from where it is joined to it
        pts = q["outline"][0] if q.get("outline") is not None and not q["outline"][1] else None
        if pts is not None and q.get("plane") != "side":
            c = np.array([pts[np.abs(pts[:, 0]).argmin(), 0], c[1], c[2]])
    if q.get("size") is not None:
        q["size"] = q["size"] * factor
    if q.get("at") is not None:
        a = np.asarray(q["at"], float)
        q["at"] = a + shift[: len(a)]
    order = [2, 1] if q.get("plane") == "side" else [0, 1]
    for key in ("outline", "front"):
        if q.get(key) is not None and not q[key][1]:
            q[key] = ((q[key][0] - c[order]) * factor + c[order] + shift[order], False)
    if q.get("side") is not None and not q["side"][1]:
        z = np.array([q["side"][0][:, 0].mean(), c[1]])
        q["side"] = ((q["side"][0] - z) * factor + z + (0, shift[1]), False)
    for key, p in _lines(q):
        n = p.shape[1]
        at = c[order] if n == 2 else c
        q[key] = (p - at) * factor + at + (shift[order] if n == 2 else shift)


# --- the kinds --------------------------------------------------------------------------------------------------------


class Asked:
    """One piece, with its numbers in millimetres and its defaults filled in."""

    def __init__(self, model, q, where, draped):
        self.model, self.q, self.where, self.k = model, q, where, model.k
        self.flat = model.facets if q.get("facets") is None else q["facets"]
        self.side = q.get("plane") == "side"
        self.draped = q.get("drape") if q.get("drape") is not None else draped
        self.z = (q.get("z") or 0.0) * self.k
        at = q.get("at")
        if at is not None and len(at) == 3:
            self.z = at[2] * self.k

    def get(self, key, default=None):
        v = self.q.get(key)
        return default if v is None else v

    def outline(self, key):
        """An outline in mm: (x, y), or (z, y) for one drawn from the side."""
        v = self.q.get(key)
        if v is None:
            fail(self.where, f"a {self.q['kind']} needs \"{key}\"")
        p, unit = v
        if unit:
            at, size = self.q.get("at"), self.q.get("size")
            if at is None or size is None:
                fail(self.where, "an outline within -1..1 (a named shape) needs \"at\" and \"size\"")
            if self.side or key == "side":
                deep = size[2] if len(size) > 2 else size[0]
                p = p * (deep, size[1]) + (0 if key == "side" else (at[2] if len(at) > 2 else 0.0), at[1])
            else:
                p = p * size[:2] + at[:2]
        return np.column_stack([p[:, 0], p[:, 1] - self.model.eye_y]) * self.k

    def line(self, key):
        """A path in mm, always three numbers a point."""
        p = self.q.get(key)
        if p is None:
            fail(self.where, f"a {self.q['kind']} needs \"{key}\"")
        if p.shape[1] == 3:
            out = self.model.mm(p)
            if self.draped:
                out[:, 2] = self.model.lay(out[:, :2]) + p[:, 2] * self.k
            return out
        if self.side:
            return self.model.mm(np.column_stack([np.full(len(p), self.z / self.k), p[:, 1], p[:, 0]]))
        out = self.model.mm(np.column_stack([p, np.full(len(p), 0.0)]))
        out[:, 2] = self.z + (self.model.lay(out[:, :2]) if self.draped else 0)
        return out

    def step(self, size, parts):
        return max(size / (parts * self.model.density**0.5 * (0.4 if self.flat else 1)), 0.25 * self.k)


@kind("solid")
def _solid(a):
    p = a.outline("outline")
    size = np.ptp(p, axis=0).max()
    surface = a.model.lay if a.draped and not a.side else None
    part = kit.cushion(p, a.get("thick", 8.0) * a.k, "piece", None, a.get("plump", 1.0), a.step(size, 11), 0.35 if a.draped else 1.0, a.flat, surface)
    if a.side:
        v = part.verts
        part.verts = np.column_stack([v[:, 2] + a.z, v[:, 1], v[:, 0]])
        part.faces, part.tex = [f[::-1] for f in part.faces], [t[::-1] for t in part.tex]
    else:
        part.verts[:, 2] += a.z
    return [part]


@kind("form")
def _form(a):
    front = a.outline("front")
    side = a.outline("side") if a.q.get("side") is not None else None
    d = a.model.density
    rows, cols = max(5, round((7 if a.flat else 18) * d**0.5)), max(6, round((9 if a.flat else 26) * d**0.5))
    mid = a.z
    if a.draped:
        c = (front.min(0) + front.max(0)) / 2
        mid += float(a.model.lay(c[None])[0])
    form = kit.Form.outlined(front, side, a.get("depth", 0.9), mid, a.get("square", 2.0), rows, a.flat)
    return [form.solid(cols, rows, "piece", None, flat=a.flat)]


@kind("ball")
def _ball(a):
    at, size = a.q.get("at"), a.q.get("size")
    if at is None or size is None:
        fail(a.where, "a ball needs \"at\" and \"size\"")
    size = np.asarray(size, float) * a.k
    size = size if len(size) == 3 else np.array([*size, min(size)])
    c = a.model.mm(np.array([*at[:2], 0.0]))
    c[2] = a.z + (float(a.model.lay(c[None, :2])[0]) if a.draped else 0)
    return [kit.ball(c, size, "piece", None, 8 if a.flat else 24, 5 if a.flat else 14, a.flat)]


@kind("wedge")
def _wedge(a):
    """A nose of a few planes: `at` is the bridge, `size` half its width at the wings, its height, and how far the tip stands out."""
    at, size = a.q.get("at"), a.q.get("size")
    if at is None or size is None or len(size) < 3:
        fail(a.where, "a wedge needs \"at\" (its top) and \"size\" ([half width, height, how far out])")
    w, h, out = np.asarray(size, float) * a.k
    top = a.model.mm(np.array([*at[:2], 0.0]))
    lay = lambda x, y, z: np.array([top[0] + x, top[1] + y, (float(a.model.lay(np.array([[top[0] + x, top[1] + y]]))[0]) if a.draped else a.z) + z])  # noqa: E731
    v = np.array([
        lay(-0.28 * w, 0, 0.02 * out), lay(0.28 * w, 0, 0.02 * out), lay(-0.24 * w, -0.45 * h, 0.55 * out), lay(0.24 * w, -0.45 * h, 0.55 * out),
        lay(-0.34 * w, -0.86 * h, out), lay(0.34 * w, -0.86 * h, out), lay(-w, -0.92 * h, 0.12 * out), lay(w, -0.92 * h, 0.12 * out), lay(0, -h * 1.04, 0.45 * out),
        lay(-0.5 * w, 0, -2 * a.k), lay(0.5 * w, 0, -2 * a.k), lay(-w, -h, -3 * a.k), lay(w, -h, -3 * a.k),
    ])
    faces = [[0, 2, 3, 1], [2, 4, 5, 3], [0, 6, 4, 2], [1, 3, 5, 7], [4, 6, 8], [5, 8, 7], [4, 8, 5], [0, 9, 11, 6], [1, 7, 12, 10], [6, 11, 8], [8, 12, 7], [8, 11, 12], [9, 0, 1, 10], [9, 10, 12, 11]]
    part = kit._outward(kit.Part("piece", v, faces, [np.array([(0.5, 0.5)] * len(f)) for f in faces], None, True))
    return [part]


def _strand(a, path, wide, seed=0):
    n = max(3, round((5 if a.flat else 12) * min(2.0, max(0.7, len(path) / 4))))
    line = kit.bend(path, n) if len(path) > 2 else path[0] + (path[-1] - path[0]) * np.linspace(0, 1, n)[:, None]
    w = np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(wide)), wide) if len(wide) > 1 else wide[0] * np.interp(np.linspace(0, 1, n), [0, 0.15, 0.75, 1], [0.55, 1, 0.85, 0.12])
    w = np.maximum(w, 0.03 * a.k)
    # it lies flat on the head: its flat side faces away from the head's middle
    out = line - np.array([0.0, a.model.form.rows[:, 0].mean(), 0.0]) * (1, 1, 1)
    if a.draped:
        out = np.tile(np.array([0.0, 0.0, 1.0]), (n, 1))
    out = out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    share = a.get("thick", 0.55)
    return kit.rope(line, w, w * min(share, 5.0), "piece", None, out, int(a.get("sides", 4 if a.flat else 7)), a.flat)


@kind("strand")
def _one(a):
    return [_strand(a, a.line("path"), np.asarray(a.get("wide", np.array([4.0])), float) * a.k)]


@kind("tuft")
def _tuft(a):
    roots = a.line("roots")
    count, uneven = int(a.get("count", 8)), a.get("spread", 0.2)
    rng = np.random.default_rng(int(a.get("seed", 1)))
    t = np.linspace(0, 1, count) if count > 1 else np.array([0.5])
    along = lambda p: np.stack([np.interp(t, np.linspace(0, 1, len(p)), p[:, i]) for i in range(3)], axis=1) if len(p) > 1 else np.tile(p, (count, 1))  # noqa: E731
    start = along(roots)
    fall = np.atleast_2d(a.get("fall", np.array([0.0, -20.0, 0.0]))) * a.k
    bend = np.atleast_2d(a.get("bend", np.array([0.0, 0.0, 6.0]))) * a.k
    fall = np.pad(fall, ((0, 0), (0, 3 - fall.shape[1])))
    bend = np.pad(bend, ((0, 0), (0, 3 - bend.shape[1])))
    fall, bend = along(fall), along(bend)
    wide = np.asarray(a.get("wide", np.array([6.0])), float) * a.k
    out = []
    for i in range(count):
        size = np.linalg.norm(fall[i])
        end = fall[i] * (1 + uneven * rng.uniform(-0.6, 0.6)) + rng.normal(size=3) * uneven * size * 0.22
        push = bend[i] * (1 + uneven * rng.uniform(-0.8, 0.8))
        path = np.array([start[i], start[i] + end * 0.3 + push * 0.8, start[i] + end * 0.68 + push * 0.85, start[i] + end])
        out.append(_strand(a, path, wide * (1 + uneven * rng.uniform(-0.5, 0.5))))
    return out


def _round_edge(a, e):
    """The place (v) on the head's form of an edge given as [[degrees from the front, height], ...]: a function of `u` round the form."""
    e = e[np.argsort(e[:, 0])]
    if e[0, 0] >= 0:
        e = np.concatenate([(e * (-1, 1))[::-1], e])
        e = e[np.concatenate([[True], np.diff(e[:, 0]) > 1e-6])]
    form = a.model.form
    v = np.linspace(0, 1, 160)
    # the edge runs smoothly through its places, unless the character is made of flat faces
    degrees = np.arange(-180, 180, 3.0)
    line = np.interp(degrees, e[:, 0], e[:, 1])
    if not a.flat:
        w = np.hanning(17)[1:-1]
        line = np.convolve(np.concatenate([line[-7:], line, line[:7]]), w / w.sum(), "valid")

    def edge(u):
        y = (np.interp(u * 180, np.append(degrees, 180), np.append(line, line[0])) - a.model.eye_y) * a.k
        heights = form.at(np.full(160, u), v)[:, 1]
        return float(np.interp(-y, -np.minimum.accumulate(heights), v))

    return edge


@kind("band")
def _band(a):
    """`edge`: its lower edge, as a cap's; `tall`: how far its upper edge is above that."""
    e = a.q.get("edge")
    if e is None:
        fail(a.where, "a band needs \"edge\"")
    cols = max(12, round((14 if a.flat else 56) * a.model.density**0.5))
    return [kit.band(a.model.form, _round_edge(a, e), _round_edge(a, e + (0, a.get("tall", 7.0))), a.get("thick", 2.0) * a.k, "piece", None, cols, a.flat)]


@kind("cap")
def _cap(a):
    """`edge`: [[degrees from the front, height], ...]."""
    e = a.q.get("edge")
    if e is None:
        fail(a.where, "a cap needs \"edge\"")
    form, edge = a.model.form, _round_edge(a, e)
    tips = a.q.get("tips") or {}
    count, length = int(tips.get("count") or 0), float(tips.get("length") or 0) * a.k
    pull = None
    if count and length:
        def pull(u):
            wave = (u + 1) / 2 * count
            return length * (1 - abs((wave % 1) * 2 - 1)) ** 0.8 * (0.75 + 0.5 * ((math.floor(wave) * 0.618) % 1))
    cols = max(24 if not count else count * (4 if not a.flat else 2), round((14 if a.flat else 56) * a.model.density**0.5))
    return [kit.cap(form, edge, a.get("thick", 4.0) * a.k, "piece", None, cols, 5 if a.flat else 12, a.flat, pull)]


# --- putting them on --------------------------------------------------------------------------------------------------


def add(model, q, where, follows="head", mirror=False):
    if "kind" not in q:
        fail(where, f"say its \"kind\": {', '.join(KINDS)}")
    follows = q.get("follows") or follows
    on_face = follows in ("skin", "brow", "jaw", "upperLip", "lowerLip")
    a = Asked(model, q, where, on_face)
    parts = KINDS[q["kind"]](a)
    if q.get("turn") is not None:
        yaw, pitch, roll = np.radians(np.pad(q["turn"], (0, 3 - len(q["turn"]))))
        spin = kit.turned(yaw, pitch) @ np.array([[math.cos(roll), -math.sin(roll), 0], [math.sin(roll), math.cos(roll), 0], [0, 0, 1]])
        everything = np.concatenate([p.verts for p in parts])
        c = (everything.min(0) + everything.max(0)) / 2
        for p in parts:
            p.verts = (p.verts - c) @ spin.T + c
    colour = q.get("colour") or ("hair" if where.startswith(("hair", "brows")) else "skin")
    both = q.get("mirror") if q.get("mirror") is not None else mirror
    line = q.get("line") is not False and q["kind"] != "wedge" or q.get("line") is True
    if where.startswith("brows") and q.get("line") is None:
        line = False
    pen = (model.s.get("line") or {}).get("width") or 0
    drawn = None
    if a.draped and line and pen and q["kind"] in ("solid", "ball"):
        # an outline made by a bigger shape behind would sink into what it lies on: this one gets its line drawn round it
        v = parts[0].verts
        small = float(np.ptp(v[:, :2], axis=0).min())  # a small thing gets a finer line, as anyone would draw it
        line, drawn = False, _round(a, min(pen * 0.8 * a.k, small * 0.16) * model.s["adjust"]["lineWidth"])
    key = model.materials.key(colour, to=q.get("to"), line=line)
    if drawn is not None:
        parts = [*parts, drawn]
        ink = model.materials.key((model.s.get("line") or {}).get("colour") or "ink", surface="ink", line=False)
    for p in parts:
        for side in ((1, -1) if both else (0,)):
            put = kit.mirrored(p) if side < 0 else p
            _place(model, ink if p is drawn else key, put, follows, side)


def _round(a, wide):
    """An ink line round a piece that lies on something."""
    if a.q["kind"] == "ball":
        t = np.arange(20) / 20 * 2 * math.pi
        at = a.model.mm(np.array([*a.q["at"][:2], 0.0]))[:2]
        p = at + np.stack([np.cos(t), np.sin(t)], axis=1) * np.asarray(a.q["size"], float)[:2] * a.k
    else:
        p = a.outline("outline")
        p = p[:: max(1, len(p) // 48)]
    ring = np.column_stack([p, a.model.lay(p) + a.z + wide * 0.15])
    run = np.roll(ring, -1, axis=0) - np.roll(ring, 1, axis=0)
    run /= np.maximum(np.linalg.norm(run, axis=1, keepdims=True), 1e-9)
    side = np.cross(run, (0, 0, 1.0))
    side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
    n, sides = len(ring), 5
    turn = np.arange(sides) / sides * 2 * math.pi
    verts = np.concatenate([ring[i] + np.outer(np.cos(turn), side[i]) * wide / 2 + np.outer(np.sin(turn), (0, 0, 1)) * wide / 2 for i in range(n)])
    faces = [[i * sides + j, i * sides + (j + 1) % sides, ((i + 1) % n) * sides + (j + 1) % sides, ((i + 1) % n) * sides + j] for i in range(n) for j in range(sides)]
    part = kit._outward(kit.Part("ink", verts, faces, [np.zeros((4, 2))] * len(faces), None))
    return part


def _place(model, key, part, follows, side):
    v = part.verts
    if follows == "head":
        model.items.add(key, part)
    elif follows == "skin":
        # it goes with the skin under it, whatever stands out in front of it
        base = np.column_stack([v[:, :2], model.lay(v[:, :2])])
        inside = base[:, 2] > -1e8
        model.items.add(key, part, lambda face: v + (model.skin(base, face) - base) * inside[:, None])
    elif follows == "jaw":
        chin = np.array([[0.0, model.low + 0.12 * model.tall, model.deep * 0.7]])
        model.items.add(key, part, lambda face: v + model.skin(chin, face)[0] - chin[0])
    elif follows in ("upperLip", "lowerLip"):
        # all of it goes with the one place of the lip it is nearest to: a tooth does not stretch
        c = v.mean(0)
        _, at, _ = model.mouth.near(c[None])
        model.items.add(key, part, lambda face: v + model.mouth.offsets(at, np.array([follows == "upperLip"]), face))
    elif follows == "cloth":
        if model.body is None:
            fail("pieces", "it follows the cloth, but there is no body")
        model.items.add(key, part, weights=model.body.cloth(v))
    elif follows == "brow":
        way = side if side else (1 if v[:, 0].mean() >= 0 else -1)
        model.items.add(key, part, lambda face: model.brow_move(v, way, face))
    else:
        if side < 0 and follows.startswith("left"):
            follows = "right" + follows[4:]
        if model.body is None and follows not in ("neck",):
            fail("pieces", f"it follows {follows}, but there is no body")
        model.items.add(key, part, weights={follows: np.ones(len(v))})
