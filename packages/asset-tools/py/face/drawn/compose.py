# SPDX-License-Identifier: GPL-3.0-or-later
"""Builds what a sheet describes: a head of any outline with openings for eyes and mouth, whatever is on it, and a body if there is one."""

import copy
import math

import numpy as np

from .. import kit
from ..author import Model
from ..contract import Look
from ..maths import bell, smoothstep, to_polyline
from ..tongue import Lip, blade
from . import body, paint, pieces
from .sheet import fail


class Items:
    """The pieces of a character. Those drawn alike become one mesh; each says how its points move with the face."""

    def __init__(self):
        self.groups = {}

    def add(self, key, part, move=None, weights=None, name=None):
        """`move(face)`: the part's points in a pose; None if the face never moves it. `weights`: its bones; None for the head's own."""
        kind = "own" if weights is not None else ("face" if move else "still")
        g = self.groups.setdefault((key, part.flat, kind, name), [])
        g.append((part, move, weights))

    def finish(self):
        self.parts = []
        used = {}
        for (key, flat, kind, name), members in self.groups.items():
            label = name or key[0]
            used[label] = used.get(label, 0) + 1
            whole = kit.join(label if used[label] == 1 else f"{label} {used[label]}", [m[0] for m in members])
            whole.material, whole.flat = key, flat
            if kind == "still":
                whole.weights = {"head": np.ones(len(whole.verts))}
            elif kind == "own":
                bones = {b for m in members for b in m[2]}
                whole.weights = {b: np.concatenate([m[2].get(b, np.zeros(len(m[0].verts))) for m in members]) for b in sorted(bones)}
            self.parts.append((whole, members))

    def pose(self, face):
        out = []
        for whole, members in self.parts:
            p = copy.copy(whole)
            p.shapes, p.weights = {}, dict(whole.weights)
            if any(m[1] for m in members):
                p.verts = np.concatenate([np.asarray(m[1](face)) if m[1] else m[0].verts for m in members])
            out.append(p)
        return out


class Drawn(Model):
    def __init__(self, sheet, size=1024):
        self.size = size
        super().__init__(sheet)

    # --- from the sheet's hundredths of a head to millimetres with the eyes at the origin
    def mm(self, p):
        p = np.asarray(p, float)
        return p * self.k - (np.array([0, self.eye_y, 0]) * self.k)[: p.shape[-1]]

    def units(self, p):
        p = np.asarray(p, float)
        return (p + (np.array([0, self.eye_y, 0]) * self.k)[: p.shape[-1]]) / self.k

    def build(self):
        s, a = self.s, self.s["adjust"]
        self.k = s["headSize"] / 100 if s.get("headSize") else 2.3
        self.facets, self.density = bool(s.get("facets")), (s.get("density") or 1.0) * a["density"]
        self.items = Items()
        self.body = None
        self._adjust()
        self.eye_y = float(s["eyes"]["at"][1])
        self.mouth = Mouth(self, s["mouth"])
        self.left, self.right = Eye(self, s["eyes"], 1), Eye(self, laid(s["eyes"], s["eyes"].get("right")), -1)
        self._skin()
        # everything that lies on the face is measured against this map of its height
        self.height = Height(self.form)
        self.mouth.add()
        self.left.add()
        self.right.add()
        for group, follows in (("nose", "skin"), ("brows", "brow"), ("ears", "head"), ("hair", "head"), ("pieces", "head")):
            for i, piece in enumerate(s.get(group) or []):
                pieces.add(self, piece, f"{group}[{i}]", follows, mirror=group in ("brows", "ears"))
        self._neck()
        self.body = body.Body(self, s["body"]) if s.get("body") else None
        self.items.finish()

    def _adjust(self):
        """The sliders, on the finished sheet: they work on any character, whatever its outlines are."""
        s, a = self.s, self.s["adjust"]
        e, m, h = s["eyes"], s["mouth"], s["head"]
        if m.get("path") is not None:
            p = m["path"][:, :2]
            m["at"], m["width"] = np.array([(p[0, 0] + p[-1, 0]) / 2, p[:, 1].mean()]), float(p[-1, 0] - p[0, 0])
        mid, brow = float(m["at"][1]), float(e["at"][1])

        def tall(y):
            y = np.asarray(y, float)
            up = np.where(y > brow, brow + (y - brow) * a["crown"], y)
            return np.where(up < mid, mid + (up - mid) * a["chin"], up)

        def across(x, y):
            low = smoothstep(brow, mid * 0.6, y)
            return x * a["headWidth"] * (1 + (a["jawWidth"] - 1) * low)

        move = lambda p: np.stack([across(p[:, 0], p[:, 1]), tall(p[:, 1])], axis=1)  # noqa: E731
        h["front"] = move(h["front"][0])
        h["side"] = np.stack([h["side"][0][:, 0] * a["headDepth"], tall(h["side"][0][:, 1])], axis=1) if h.get("side") else None
        h["depth"] = h["depth"] * a["headDepth"] / a["headWidth"]
        for spec in [e] + ([e["right"]] if e.get("right") else []):
            if spec.get("at") is not None:
                spec["at"] = spec["at"] * (a["eyeSpacing"] * a["headWidth"], 1) + (0, a["eyeHeight"])
            if spec.get("size") is not None:
                spec["size"] = spec["size"] * a["eyeSize"] * (1, a["eyeOpen"])
            for layer in spec.get("layers") or []:
                if not layer.get("still"):
                    layer["size"] = np.asarray(layer.get("size", np.ones(2)), float) * a["irisSize"]
        e["turn"] = (e.get("turn") or 0) + a["eyeTilt"]
        if m.get("path") is not None:
            p = m["path"][:, :2]
            m["path"] = (p - m["at"]) * (a["mouthWidth"], 1) + m["at"]
        else:
            half = m["width"] / 2 * a["mouthWidth"]
            t = np.linspace(-1, 1, 9)
            m["path"] = np.stack([m["at"][0] + half * t, m["at"][1] + (m.get("curve") or 0) * (np.abs(t) ** 2 - 0.5)], axis=1)
        x = (m["path"][:, 0] - m["path"][:, 0].mean()) / max(np.ptp(m["path"][:, 0]) / 2, 1e-6)
        m["path"] = m["path"] + np.stack([0 * x, a["mouthHeight"] + a["mouthCurve"] * (x**2 - 0.35)], axis=1)
        for b in s.get("brows") or []:
            pieces.scale(b, (0, a["browHeight"]), 1, wide=a["browThickness"])
        for q in s.get("nose") or []:
            pieces.scale(q, (0, a["noseHeight"]), a["noseSize"])
        for q in s.get("ears") or []:
            pieces.scale(q, (0, 0), a["earSize"], about="root")
        for q in s.get("hair") or []:
            pieces.scale(q, (0, 0), 1, thick=a["hairVolume"], wide=a["hairVolume"])

    # --- the skin
    def _skin(self):
        s, k = self.s, self.k
        h = s["head"]
        bumps = [paint.bump(self, b) for b in h.get("bumps") or []]
        side = h.get("side")
        rows = max(9, round((13 if self.facets else 26) * self.density**0.5))
        front = self.mm(h["front"])
        self.form = kit.Form.outlined(front, None if side is None else self.mm(np.column_stack([0 * side[:, 0], side[:, 1], side[:, 0]]))[:, [2, 1]], h["depth"], 0.0, h["square"], rows, self.facets, bumps)
        # columns are close together in front, where the face is, and wider apart behind
        n = max(6, round((8 if self.facets else 17) * self.density))
        t = np.linspace(0, 1, n + 1)
        columns = t * 0.62 + 0.38 * t**2.4
        count = max(9, round((14 if self.facets else 34) * self.density))
        lines = np.linspace(0, 1, count + 1)[1:-1]
        gap = 1.0 if self.facets else 0.72
        margin = {"mouth": self.mouth.reach * 0.42 * gap}
        openings = {"mouth": lambda q, top: self.mouth.edge(q, top, None)}
        for e in (self.left, self.right):
            if e.kind == "set":
                openings[e.name] = (lambda e: lambda q, top: e.edge(q, top, None))(e)
                margin[e.name] = min(e.size) * 0.22 + 2.2 * k
        rings = 3 if self.facets else max(3, round(4 * self.density**0.5))
        for tries in range(5):
            try:
                self.shell = kit.Shell(self.form, columns, lines, openings, margin, rings)
                break
            except ValueError as why:
                if tries == 4:
                    fail("eyes and mouth", str(why))
                margin = {n: v * 0.6 for n, v in margin.items()}
                lines = np.linspace(0, 1, round(count * (1.3 + tries * 0.4)) + 1)[1:-1]
        self.eyes_set = [e for e in (self.left, self.right) if e.kind == "set"]

    def _add_skin(self):
        pass

    # --- how the face moves its skin
    def skin(self, p, face, known=None):
        """Where points on or in the skin go in a pose. `known`: (which of them, are they above the mouth?) for points that lie on its line."""
        m, k = self.mouth, self.k
        p = np.asarray(p, float)
        d = np.zeros_like(p)
        front = smoothstep(-0.7, 0.55, p[:, 2] / self.deep)  # it fades slowly round the head, or the skin would crease
        jaw = self.jaw_share(p)
        side, ahead = face.jaw_shift
        d[:, 1] -= jaw * m.open * 0.82 * face.jaw
        d[:, 2] -= jaw * m.open * 0.10 * face.jaw
        d[:, 0] += jaw * side * m.half * 0.24
        d[:, 2] += jaw * ahead * m.half * 0.18
        # round the mouth it goes with the nearest lip
        far, s, upper = m.near(p)
        if known is not None:
            upper = np.where(known[0], known[1], upper)
        near = bell(np.maximum(far, 0), m.reach) * front
        if near.max() > 0.01:
            lip = m.offsets(s, upper, face)
            own = d.copy()
            d += (lip - own) * near[:, None]
        puff = face.cheek(1)[1]
        for sgn in (1, -1):
            c = np.array([sgn * m.cheek[0], m.cheek[1]])
            w = bell(np.hypot(p[:, 0] - c[0], (p[:, 1] - c[1])), m.cheek[2]) * front
            up, _ = face.cheek(sgn)
            d[:, 1] += w * up * 0.05 * self.tall
            d[:, 2] += w * (up * 0.035 + puff * 0.075) * self.tall
            d[:, 0] += w * sgn * puff * 0.075 * self.tall
            e = self.left if sgn > 0 else self.right
            q = (p[:, 0] - e.at[0]) / (e.size[0] * 0.9)
            above = p[:, 1] - e.at[1] - e.size[1] * 0.5
            w = bell(q, 1.0) * smoothstep(-0.2 * e.size[1], 0.4 * e.size[1], above) * bell(np.maximum(above - 0.06 * self.tall, 0), 0.13 * self.tall) * front
            inner, outer, frown = face.brow(sgn)
            t = np.clip(sgn * q * 0.6 + 0.5, 0, 1)
            d[:, 1] += w * (inner * (1 - t) + outer * t) * 0.05 * self.tall
            d[:, 0] -= w * sgn * frown * 0.02 * self.tall
            sneer = face.sneer(sgn)
            if sneer:
                n = self.nose_at
                w = bell(np.hypot(p[:, 0] - n[0] - sgn * 0.03 * self.tall, p[:, 1] - n[1]), 0.10 * self.tall) * front
                d[:, 1] += w * sneer * 0.035 * self.tall
                d[:, 2] += w * sneer * 0.012 * self.tall
        return p + d

    def jaw_share(self, p):
        """How much of the skin goes down with the jaw: the chin all of it, nothing above the mouth's line."""
        m = self.mouth
        x = p[:, 0] - m.at[0]
        # the line goes on level from the corners towards the ears
        line = np.interp(x, m.path[:, 0] - m.at[0], m.path[:, 1])
        low = np.maximum(line - self.low, 1e-6)
        front = smoothstep(-0.95, 0.35, p[:, 2] / self.deep)
        return smoothstep(0.0, 0.8, (line - p[:, 1]) / low) * front

    def brow_move(self, p, side, face):
        """Where a brow's points go: its two ends by themselves."""
        e = self.left if side > 0 else self.right
        inner, outer, frown = face.brow(side)
        t = np.clip(side * (p[:, 0] - e.at[0]) / max(e.size[0], 1e-6) * 0.7 + 0.5, 0, 1)
        out = p.copy()
        out[:, 1] += (inner * (1 - t) + outer * t) * 0.065 * self.tall
        out[:, 0] -= side * frown * 0.03 * self.tall * (1 - 0.6 * t)
        out[:, 2] = p[:, 2] + self.height(out[:, :2]) - self.height(p[:, :2])
        return out

    def lay(self, xy):
        return self.height.lay(xy)

    # --- what author.py asks
    def pose(self, face):
        return self.items.pose(face)

    def gaps(self, face):
        return {"leftEye": self.left.gap(face), "rightEye": self.right.gap(face), "mouth": self.mouth.gap(face)}

    def lip(self, parts):
        return self.mouth.lip(parts)

    def looks(self):
        return self.materials.looks()

    @property
    def materials(self):
        if not hasattr(self, "_materials"):
            self._materials = paint.Materials(self)
        return self._materials

    @property
    def tall(self):
        return float(self.form.rows[0, 0] - self.form.rows[-1, 0])

    @property
    def deep(self):
        return float(self.form.rows[:, 2].max())

    @property
    def low(self):
        return float(self.form.rows[-1, 0])

    @property
    def nose_at(self):
        for q in self.s.get("nose") or []:
            c = pieces.middle(q)
            if c is not None:
                return self.mm(c[:2])
        return np.array([0.0, (self.left.at[1] + self.mouth.at[1]) / 2])

    def _neck(self):
        n = self.s.get("neck")
        if n is None or (self.s.get("body") and n == {} and False):
            return
        from .sheet import FIELDS

        v = {k: f[2] for k, f in FIELDS["neck"].items() if len(f) > 2} | {k: x for k, x in n.items() if x is not None}
        x, z = v.get("at", np.array([0.0, -6.0]))
        k, low = self.k, self.low
        top = low + 16 * k
        rows = [(top, 0.4), (top - 0.5 * k, 0.92), (low, 1.0), (low - v["length"] * k * 0.55, None), (low - v["length"] * k, 2.0)]
        out = []
        for y, w in rows:
            half = (v["width"] * (w or 1.0) if w != 2.0 else v["base"]) / 2 * k
            out.append((y, half, z * k + half * 0.95, z * k - half * 0.95, z * k, 2.0, 0, x * k, 0))
        out.append((out[-1][0] - 0.2 * k, 0.0, z * k, z * k, z * k, 2.0, 0, x * k, 0))
        form = kit.Form(out, True)
        part = form.solid(8 if self.facets else 24, 8 if self.facets else 12, "neck", None, flat=self.facets)
        down = smoothstep(low + 4 * k, low - 8 * k, part.verts[:, 1])
        self.items.add(self.materials.key(v.get("colour") or self.s["head"]["colour"]), part, weights={"neck": down, "head": 1 - down})

    def marks(self):
        f = self.form
        out = {"leftEye": np.array([self.left.at[0], self.left.at[1], self.left.centre[2]]), "chin": f.at(0.0, 1.0), "crown": f.at(0.0, 0.0), "mouth": self.mouth.middle, "zero": self.mm(np.zeros(3)), "hundred": self.mm(np.array([0, 100.0, 0]))}
        return {k: np.asarray(v, float).reshape(3) for k, v in out.items()}

    def bones(self):
        f, low, z = self.form, self.low, 0.0
        n = self.s.get("neck") or {}
        x0, z0 = (np.asarray(n["at"]) * self.k) if n.get("at") is not None else (0.0, -6 * self.k)
        joint = np.array([x0, low + 6 * self.k, z0])
        out = {
            "neck": (joint - (0, 18 * self.k, 0), joint, None), "head": (joint, (x0, f.rows[0, 0], z0), "neck"),
            "jaw": ((0, self.mouth.at[1] + 0.1 * self.tall, z), (0, low, self.deep * 0.7), "head"),
        }
        for name, e in (("leftEye", self.left), ("rightEye", self.right)):
            out[name] = (tuple(e.centre), tuple(e.centre + (0, 0, 0.08 * self.tall)), "head")
        if self.body:
            out = {**self.body.bones(), **out}
            out["neck"] = (self.body.neck, joint, "upperChest")
        return out


def laid(under, over):
    return {**under, **{k: v for k, v in (over or {}).items() if v is not None}}


class Height:
    """How far forward the face is above every (x, y): a table, so that things can be laid on it quickly."""

    def __init__(self, form, count=120):
        p = form.rows
        self.lo = np.array([(p[:, 7] - p[:, 1]).min(), p[:, 0].min()])
        self.hi = np.array([(p[:, 7] + p[:, 1]).max(), p[:, 0].max()])
        self.n, self.rows = count, p
        gx, gy = np.meshgrid(np.linspace(self.lo[0], self.hi[0], count), np.linspace(self.lo[1], self.hi[1], count))
        self.z = form.on(np.stack([gx.ravel(), gy.ravel()], axis=1))[:, 2].reshape(count, count)

    def __call__(self, xy):
        t = np.clip((np.asarray(xy, float) - self.lo) / (self.hi - self.lo), 0, 1) * (self.n - 1)
        i = np.minimum(t.astype(int), self.n - 2)
        f = t - i
        x, y, a, b = i[:, 0], i[:, 1], f[:, 0], f[:, 1]
        z = self.z
        return (z[y, x] * (1 - a) + z[y, x + 1] * a) * (1 - b) + (z[y + 1, x] * (1 - a) + z[y + 1, x + 1] * a) * b


    def lay(self, xy):
        """The same for things that hang over the edge of the face, like a beard: there it goes on level instead of falling away behind."""
        rows = self.rows
        xy = np.asarray(xy, float).copy()
        tall = rows[0, 0] - rows[-1, 0]
        xy[:, 1] = np.clip(xy[:, 1], rows[-1, 0] + 0.07 * tall, rows[0, 0] - 0.05 * tall)
        half = np.interp(-xy[:, 1], -rows[:, 0], rows[:, 1]) * 0.965
        mid = np.interp(-xy[:, 1], -rows[:, 0], rows[:, 7])
        out = np.maximum(np.abs(xy[:, 0] - mid) - half, 0)
        xy[:, 0] = np.clip(xy[:, 0], mid - half, mid + half)
        return self(xy) - out * 1.2


class Mouth:
    def __init__(self, model, spec):
        self.model, self.spec = model, spec
        self.path = model.mm(spec["path"])
        if len(self.path) > 2 and not model.facets:
            self.path = kit.bend(self.path, 25)
        step = np.linalg.norm(np.diff(self.path, axis=0), axis=1)
        self.t = np.concatenate([[0], np.cumsum(step)]) / max(step.sum(), 1e-9) * 2 - 1
        self.half = np.ptp(self.path[:, 0]) / 2
        self.at = np.array([self.path[:, 0].mean(), np.interp(0, self.t, self.path[:, 1])])
        self.open, self.reach = spec["open"] * model.k, spec["reach"] * model.k
        self.lips = spec.get("lips") or None

    def line(self, s):
        return np.stack([np.interp(s, self.t, self.path[:, i]) for i in (0, 1)], axis=-1)

    @property
    def cheek(self):
        """(x, y, how big) of the cheek beside it."""
        m = self.model
        rows = m.form.rows
        y = self.at[1] + 0.12 * m.tall
        half = np.interp(-y, -rows[:, 0], rows[:, 1])
        return half * 0.56, y, 0.17 * m.tall

    @property
    def middle(self):
        return np.array([self.at[0], self.at[1], float(self.model.height(self.at[None])[0])])

    def offsets(self, s, top, face):
        """How far the lips have moved at places s, in mm. The opening is as tall as the sheet says, however wide the mouth is."""
        x, up, low, z = face.lips(s, 1.0)
        still = face.lips(s, 0.0) if face.jaw or face("mouthClose") else (x, up, low, z)
        # what the jaw adds is measured by the opening, everything else by the mouth's width
        act = self.spec["act"]
        grow = lambda with_, without: (with_ - without) * self.open + without * self.half * act  # noqa: E731
        y = np.where(top, grow(up, still[1]), grow(low, still[2]))
        # a drawn mouth opens far for its width: its corners stay nearly where they are, or the skin beside them would crease
        arch = np.sqrt(np.clip(1 - np.abs(np.asarray(s, float)) ** 2.6, 0, 1))
        y = y + 0.27 * face.jaw * (1 - arch) * self.open
        # a lively style may stretch a mouth as far as it likes, but a pucker that closed it from the sides would leave no way through
        narrow = np.asarray(x) * np.sign(np.asarray(s, float)) < 0
        return np.stack([x * self.half * np.where(narrow, min(act, 1.0), act), y, z * self.half * act], axis=-1)

    def near(self, p):
        """(how far, at which s, above?) of points from the closed mouth."""
        flat = np.asarray(p)[:, :2]
        far, at = to_polyline(flat, self.path)
        s = np.interp(at * (len(self.path) - 1), np.arange(len(self.path)), self.t)
        above = flat[:, 1] >= self.line(s)[:, 1]
        return far, s, above

    def edge(self, s, top, face):
        m = self.model
        xy = self.line(s)
        z = m.form.on(xy)[:, 2] if not hasattr(m, "height") else m.height(xy)
        p = np.column_stack([xy, z])
        return p if face is None else p + self.offsets(s, top, face)

    def add(self):
        m, spec, k = self.model, self.spec, self.model.k
        shell, items = m.shell, m.items
        head = m.s["head"]["colour"]
        def moved(face):
            opened = {"mouth": lambda s, top: self.edge(s, top, face)}
            for e in m.eyes_set:
                opened[e.name] = (lambda e: lambda s, top: e.edge(s, top, face))(e)
            mouth = shell.names.index("mouth")
            return shell.place(lambda p, hole, top: m.skin(p, face, (hole == mouth, top)), opened)
        from ..contract import Part

        from ..rig import Pose

        rest = Pose()
        items.add(m.materials.key(head, skin=True), Part("face", moved(rest), shell.faces, shell.tex, None, m.facets), moved, name="face")
        # what is behind the lips
        loop = shell.loops["mouth"]
        s, top = shell.s[loop], shell.top[loop]
        depth = max(self.open * 0.9, 9 * k)
        def bag(face):
            rim = self.edge(s, top, face)
            wide = [(0.6 * k, 1.0, 0), (0.25 * depth, 1.12, 0), (0.6 * depth, 1.05, 0), (depth, 0.7, 0)]
            return kit.pocket(rim, wide, "mouth", None)
        first = bag(rest)
        first.flat = m.facets
        items.add(m.materials.key(spec["inside"], surface="mouthInside", line=False), first, lambda face: bag(face).verts)
        n = 9 if m.facets else 21
        at = np.linspace(-1, 1, n)
        push = 0.0
        if self.lips:
            l = self.lips
            colour = l.get("colour") or "tongue"
            out = float(l.get("out", 1.2)) * k
            for up in (True, False):
                thick = float(l.get("upper" if up else "lower", 3)) * k
                def lip(face, up=up, thick=thick, out=out):
                    p = self.edge(at, np.full(n, up), face)
                    bulk = face.lip_bulk()[0 if up else 1]
                    w = thick * bulk * np.sqrt(np.clip(1 - np.abs(at) ** 2.4, 0, 1)) + 0.05 * k
                    p[:, 1] += (w * 0.42) * (1 if up else -1)
                    p[:, 2] += out * 0.25 + (bulk - 1) * out
                    return kit.rope(p, w, np.minimum(w, out * 2) * 0.9 + 0.02 * k, "lips", None, sides=4 if m.facets else 8, flat=m.facets)
                items.add(m.materials.key(colour, surface="lips", line=False), lip(rest), lambda face, f=lip: f(face).verts)
            push = out * 0.6
        ink = (spec.get("ink") or 0) * k * m.s["adjust"]["lineWidth"]
        if ink:
            for up in (True, False):
                def line(face, up=up):
                    p = self.edge(at, np.full(n, up), face)
                    p[:, 2] += 0.45 * k + ink * 0.25 + push * (1 - at**4)
                    w = ink * (0.35 + 0.65 * np.clip(1 - np.abs(at) ** 3, 0, 1)) * (0.6 + 0.4 * min(face.lip_bulk()))
                    return kit.rope(p, w, w * 0.6, "mouth line", None, sides=5)
                items.add(m.materials.key(spec["colour"], surface="ink", line=False), line(rest), lambda face, f=line: f(face).verts)
        self._teeth(rest, depth, at)

    def jaw_only(self, face):
        """How far the jaw takes what is fixed to it: as far as the middle of the lower lip, when nothing but the jaw moves."""
        from ..rig import Pose

        only = Pose({n: w for n, w in face.w.items() if n.startswith("jaw")})
        return self.offsets(np.zeros(1), np.zeros(1, bool), only)[0]

    def _teeth(self, rest, depth, at):
        m, spec, k = self.model, self.spec, self.model.k
        t = spec.get("teeth")
        back = 0.16 * depth
        if t:
            points, colour = int(t.get("points") or 0), t.get("colour") or "teeth"
            cols = np.linspace(-0.86, 0.86, max(9, points * 2 + 1))
            for up in (True, False):
                tall = float(t.get("upper" if up else "lower") or 0) * k
                if tall <= 0:
                    continue
                xy = self.line(cols)
                z = m.height(xy) - back
                sharp = np.where(np.arange(len(cols)) % 2 == 1, 1.0, 0.25) if points else np.full(len(cols), 1.0)
                gum = 0.35 * tall
                way = -1 if up else 1
                rings = []
                for y, dz in ((gum * -way, 0.0), (None, 0.0), (None, -1.2 * k), (gum * -way, -1.2 * k)):
                    drop = way * tall * sharp if y is None else y
                    rings.append(np.column_stack([xy[:, 0], xy[:, 1] + drop, z + dz]))
                verts = np.concatenate(rings)
                c = len(cols)
                faces = [[a * c + i, a * c + i + 1, ((a + 1) % 4) * c + i + 1, ((a + 1) % 4) * c + i] for a in range(4) for i in range(c - 1)]
                part = kit._outward(kit.Part("upper teeth" if up else "lower teeth", verts, faces, [np.zeros((4, 2))] * len(faces), None, bool(points) or m.facets))
                def bite(face, v=verts, up=up, tall=tall):
                    if up:
                        return v + (0, 0.25 * max(face("mouthUpperUpLeft"), face("mouthUpperUpRight")) * 0, 0)
                    # the lower ones go with the jaw, and hide behind the lip when it is only the lips that part. Shut, they lie below
                    # the line and come up as it opens: drawn teeth are taller than there is room for in a closed mouth
                    return v + self.jaw_only(face) + (0, tall * (face.jaw - 0.85), 0)
                items = m.items
                if up:
                    items.add(m.materials.key(colour, surface="teeth", line=False), part)
                else:
                    part.verts = bite(rest)
                    items.add(m.materials.key(colour, surface="teeth", line=False), part, bite)
        if spec.get("tongue"):
            self.around = 8 if m.facets else 14
            half, thick = self.half * 0.6, max(self.open * 0.24, 3 * k)
            at0 = np.array([self.at[0], self.at[1] - 0.5 * thick, float(m.height(self.at[None])[0]) - back - 2.5 * k])
            rings, _ = blade(at0, half, depth * 0.72, thick, rows=9 if m.facets else 16, cols=self.around)
            ball = kit._tube(rings, "tongue", None, flat=m.facets)
            def lick(face, v=ball.verts):
                # it goes with the jaw; face/tongue.py lays it on the lips
                return v + self.jaw_only(face)
            m.items.add(m.materials.key(spec["tongue"], surface="mouthInside", line=False), ball, lick)

    def lip(self, parts):
        """Where the lips meet, on the finished skin: see tongue.Lip."""
        shell = self.model.shell
        loop = np.asarray(shell.loops["mouth"])
        s, top = np.asarray(shell.s)[loop], np.asarray(shell.top)[loop]
        o = np.argsort(s)
        out = Lip(next(p for p in parts if p.name == "face"), loop[o][~top[o]], loop[o][top[o]])
        out.around = getattr(self, "around", 0)
        return out

    def gap(self, face):
        s = np.linspace(-1, 1, 21)
        up, low = self.edge(s, np.ones(21, bool), face), self.edge(s, np.zeros(21, bool), face)
        return float(np.linalg.norm(up - low, axis=1).max())


class Eye:
    def __init__(self, model, spec, side):
        self.model, self.spec, self.side = model, spec, side
        self.name, k = "leftEye" if side > 0 else "rightEye", model.k
        self.kind = spec["kind"]
        self.size = np.asarray(spec["size"], float) * k
        self.at = model.mm(spec["at"]) * (side, 1)
        shape = spec["shape"][0]
        turn = math.radians(spec.get("turn") or 0)
        self.turn = np.array([[math.cos(turn), -math.sin(turn)], [math.sin(turn), math.cos(turn)]])
        self.outline = self._put(shape)
        # its corners are its ends; between them run its upper and lower edges
        p = self.outline
        axis = np.array([side, 0.0]) @ self._way().T
        along = (p - self.at) @ axis
        a, b = int(along.argmin()), int(along.argmax())
        ring = lambda i, j: p[(i + np.arange((j - i) % len(p) + 1)) % len(p)]  # noqa: E731
        one, two = ring(a, b), ring(b, a)[::-1]
        if side < 0:
            one, two = one[::-1], two[::-1]
        if one[:, 1].mean() < two[:, 1].mean():
            one, two = two, one
        if one[0, 0] > one[-1, 0]:
            one, two = one[::-1], two[::-1]
        self.up, self.low = one, two
        self.travel = np.asarray(spec["travel"], float) if spec.get("travel") is not None else np.array([0.42, 0.3])
        self.centre = np.array([*self.at, 0.0])

    def _way(self):
        t = self.turn
        return t if self.side > 0 else np.array([[t[0, 0], -t[0, 1]], [-t[1, 0], t[1, 1]]])

    def _put(self, unit):
        """From the eye's own -1..1 to the head's (x, y)."""
        p = (np.asarray(unit, float) * self.size / 2) @ self.turn.T
        return p * (self.side, 1) + self.at

    @staticmethod
    def _along(line, s):
        t = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
        return np.stack([np.interp((np.asarray(s, float) + 1) / 2 * t[-1], t, line[:, i]) for i in (0, 1)], axis=-1)

    def lids(self, s, face):
        """(upper, lower) edges at places s, in (x, y). Shut, both are on one line."""
        up, low = self._along(self.up, s), self._along(self.low, s)
        if face is None:
            return up, low
        at = self.spec["meet"]
        shut = low * (1 - at) + up * at
        a, b = face.lids(self.side)
        return up + (shut - up) * a, low + (shut - low) * b

    def edge(self, s, top, face):
        m = self.model
        up, low = self.lids(s, face)
        xy = np.where(np.asarray(top)[:, None], up, low)
        z = m.form.on(xy)[:, 2] if not hasattr(m, "height") else m.height(xy)
        return np.column_stack([xy, z])

    def gap(self, face):
        s = np.linspace(-1, 1, 21)
        if self.kind == "set":
            up, low = self.lids(s, face)
            return float(np.linalg.norm(up - low, axis=1).max())
        a, b = face.lids(self.side)
        if self.kind == "ball":
            up, low = self._cover(face)
            return float(max(up - low, 0) * self.size[1] / 2)
        return float(self.size[1] * max(0.0, 1 - 0.5 * (a + b)))

    # --- building
    def add(self):
        getattr(self, f"_{self.kind}")()

    def _patch(self, outline, step):
        pts, tris, _ = kit.sheet(outline, step)
        lo, size = pts.min(0), np.maximum(np.ptp(pts, axis=0), 1e-9)
        t = (pts - lo) / size
        return pts, [list(map(int, f)) for f in tris], [t[f] for f in tris]

    def _layers(self):
        """Each layer's (outline in the eye's -1..1, spec, how many are under it)."""
        for i, layer in enumerate(self.spec.get("layers") or []):
            shape, unit = layer.get("shape") or (kit_ring(), True)
            at, size = np.asarray(layer.get("at", (0, 0)), float), np.asarray(layer.get("size", (1, 1)), float)
            p = shape * size + at
            # a light is on the same side of both eyes: it comes from the room
            if layer.get("still") and self.side < 0:
                p = (shape * size + at * (-1, 1)) if True else p
            yield p, layer, i + 1

    def _lines(self, lift):
        """The lines that belong to the lids."""
        from ..rig import Pose

        m, k, rest = self.model, self.model.k, Pose()
        thin = m.s["adjust"]["lineWidth"]
        for key in ("upper", "lower", "fold"):
            l = self.spec.get(key)
            if not l:
                continue
            wide = (l.get("wide") or 1.5) * k * thin
            taper = l.get("taper") if l.get("taper") is not None else np.array([0.25, 0.5])
            n = 9 if m.facets else 19
            s = np.linspace(-1, 1, n)
            wing = l.get("wing")
            colour = m.materials.key(l.get("colour") or "ink", surface="ink", line=False)
            count, length = int(l.get("lashes") or 0), (l.get("length") or 5) * k
            def path(face, l=l, key=key, s=s):
                up, low = self.lids(s, face)
                p = low.copy() if key == "lower" else up.copy()
                if l.get("lift"):
                    # a fold stays above the lid, and follows it only part of the way
                    calm = self.lids(s, None)[0]
                    p = (calm * 0.75 + p * 0.25 if key == "fold" else p) + (0, l["lift"] * k)
                return p
            def line(face, path=path, wide=wide, taper=taper, wing=wing, n=n):
                p = path(face)
                w = np.interp(np.linspace(0, 1, n), [0, 0.3, 0.75, 1], [taper[0], 0.85, 1, taper[1]]) * wide
                if self.side < 0:
                    p = p[::-1]
                if wing is not None:
                    end = p[-1] + (wing * k) * (self.side, 1)
                    p = np.concatenate([p, p[-1] + (end - p[-1]) * np.array([[0.4], [0.75], [1.0]])])
                    w = np.concatenate([w, w[-1] * np.array([0.8, 0.45, 0.05])])
                q = np.column_stack([p, m.height(p) + lift])
                return kit.rope(q, w, w * 0.45, "lines", None, sides=5)
            m.items.add(colour, line(rest), lambda face, f=line: f(face).verts)
            if count:
                spots = np.linspace(-0.55, 1, count)
                way = -1 if key == "lower" else 1
                def lashes(face, l=l, key=key, way=way, spots=spots, length=length, wide=wide):
                    up, low = self.lids(spots * self.side, face)
                    a, b = face.lids(self.side)
                    p = low if key == "lower" else up
                    flip = way * (1 - 1.35 * max(a if key != "lower" else 0, 0))
                    out = []
                    for q, t in zip(p, spots):
                        d = np.array([self.side * (0.25 + 0.75 * t), 0.75 * flip])
                        d = d / np.linalg.norm(d) * length * (0.65 + 0.35 * (t + 0.55) / 1.55)
                        c = np.array([q, q + d * 0.5 + (0, 0.04 * length * way), q + d])
                        out.append(kit.rope(np.column_stack([c, m.height(c) + lift + np.array([0, 0.14, 0.3]) * length]), np.array([0.5, 0.35, 0.03]) * wide, 0.3 * wide, "lines", None, sides=4))
                    return kit.join("lines", out)
                m.items.add(colour, lashes(rest), lambda face, f=lashes: f(face).verts)

    def _gaze(self, face):
        g = np.array(face.gaze(self.side))
        return g * self.travel * self.size / 2

    def _set(self):
        from ..rig import Pose

        m, k, spec, rest = self.model, self.model.k, self.spec, Pose()
        sink = spec["sink"] * k
        half = self.size / 2
        # the lids' edge, going in to the eye
        loop = m.shell.loops[self.name]
        s, top = m.shell.s[loop], m.shell.top[loop]
        def rim(face):
            return kit.pocket(self.edge(s, top, face), [(0.5 * k, 1.0), (sink * 1.5, 1.05), (sink * 1.6, 0.4)], "lids", None)
        first = rim(rest)
        first.flat = m.facets
        m.items.add(m.materials.key(spec.get("lid") or "skin", surface="lid", line=False), first, lambda face: rim(face).verts)
        level = None
        if m.facets:
            # an eye of a few triangles is one plane: on a curve its layers would cut through each other
            q = self.at + np.array([(-0.8, 0), (0.8, 0), (0, -0.8), (0, 0.8)]) * half
            h = m.height(q)
            level = (h.mean() - sink, (h[1] - h[0]) / (1.6 * half[0]), (h[3] - h[2]) / (1.6 * half[1]))
        def deep(xy):
            if level:
                return level[0] + (xy - self.at) @ np.array(level[1:])
            r2 = (((xy - self.at) / (half * 1.25)) ** 2).sum(1)
            return m.height(xy) - sink + spec["bulge"] * 0.55 * sink * np.clip(1 - r2, -0.6, 1)
        step = max(half.max() / (3.5 if m.facets else 7), 0.4)
        # the white reaches past the opening on all sides
        grown = self.at + (self.outline - self.at) * 1.28 + np.sign(self.outline - self.at) * 0.6 * k
        pts, tris, tex = self._patch(grown, step)
        part = kit.Part("eye", np.column_stack([pts, deep(pts)]), tris, tex, None, m.facets)
        m.items.add(m.materials.key(spec["white"], to=spec.get("whiteTo"), surface="eyeWhite", line=False), part)
        self.centre = np.array([*self.at, float(deep(self.at[None])[0]) - half.max()])
        for p, layer, i in self._layers():
            pts, tris, tex = self._patch(self._put(p), step)
            up = 0.16 * i * k * max(1, sink / (4 * k)) * (3 if m.facets else 1)
            fall = lambda q, up=up: np.column_stack([q, deep(q) + up])  # noqa: E731
            part = kit.Part("eye", fall(pts), tris, tex, None, m.facets)
            move = None if layer.get("still") else (lambda face, pts=pts, fall=fall: fall(pts + self._gaze(face)))
            m.items.add(m.materials.key(layer["colour"], to=layer.get("to"), surface="eye", line=False), part, move)
        self._lines(0.35 * k)

    def _bead(self):
        from ..rig import Pose

        m, k, spec, rest = self.model, self.model.k, self.spec, Pose()
        half = self.size / 2
        thick = spec["bulge"] * half.min() * 0.9
        step = max(half.max() / (3 if m.facets else 6), 0.35)
        body_ = kit.cushion(self.outline, thick * 2, "eye", None, 1.0, step, 0.5, m.facets, m.height)
        pts, tris, rim = kit.sheet(self.outline, step)
        swell = kit.swell(pts, tris, rim) * thick
        near = lambda q: swell_at(q, pts, tris, swell) + m.height(q)  # noqa: E731
        self.centre = np.array([*self.at, float(near(self.at[None])[0]) - half.max()])
        meet = self.at[1] + half[1] * (spec["meet"] * 2 - 1) * 0.7
        def press(v, face):
            """A shut bead is a line."""
            a, b = face.lids(self.side)
            v = v.copy()
            above = v[:, 1] > meet
            shut = np.where(above, a, b)
            line = 0.10
            v[:, 1] = meet + (v[:, 1] - meet) * (1 - shut * (1 - line)) - (0.12 * half[0] * np.clip(shut, 0, 1) * (1 - ((v[:, 0] - self.at[0]) / half[0]) ** 2)) * 0.6
            h = m.height(v[:, :2])
            v[:, 2] = h + (v[:, 2] - h) * (1 - 0.6 * np.clip(shut, 0, 1))
            return m.skin(v, _still_eyes(face))
        m.items.add(m.materials.key(spec["white"], surface="eyeWhite"), body_, lambda face: press(body_.verts, face))
        for p, layer, i in self._layers():
            q, tri, tex = self._patch(self._put(p), step)
            q = self.at + (q - self.at) * 1.0
            still = layer.get("still")
            def place(face, q=q, i=i, still=still):
                xy = q if still else q + self._gaze(face)
                shut = np.clip(np.mean(face.lids(self.side)), 0, 1)  # what is painted on a shut eye is inside it
                return press(np.column_stack([xy, near(xy) + 0.14 * i * k - 0.5 * thick * smoothstep(0.75, 1, shut)]), face)
            m.items.add(m.materials.key(layer["colour"], to=layer.get("to"), surface="eye", line=False), kit.Part("eye", place(rest), tri, tex, None, m.facets), place)
        self._lines(thick * 0.4 + 0.3 * k)

    def _cover(self, face):
        """Heights, -1..1 of the ball, of the upper and the lower lid's edge."""
        r = self.spec.get("rest") if self.spec.get("rest") is not None else np.array([0.18, 0.08])
        a, b = face.lids(self.side)
        at = self.spec["meet"] * 1.4 - 0.7
        up, low = 1 - 2 * r[0], -1 + 2 * r[1]
        return up + (at - up) * a, low + (at - low) * b

    def _ball(self):
        from ..rig import Pose

        m, k, spec, rest = self.model, self.model.k, self.spec, Pose()
        half = np.array([*self.size / 2, spec["bulge"] * self.size.min() / 2])
        self.centre = c = np.array([*self.at, float(m.height(self.at[None])[0]) - 0.15 * half[2]])
        cols, rows = (12, 8) if m.facets else (28, 16)
        m.items.add(m.materials.key(spec["white"], surface="eyeWhite"), kit.ball(c, half, "eye", None, cols, rows, m.facets))
        def on(xy, up):
            """A patch wrapped round the ball: distances along it stay as drawn."""
            r = np.hypot(xy[:, 0], xy[:, 1])
            a = np.minimum(r, 2.6)
            d = np.stack([xy[:, 0] / np.maximum(r, 1e-9) * np.sin(a), xy[:, 1] / np.maximum(r, 1e-9) * np.sin(a), np.cos(a)], axis=1)
            return d * (1 + up)
        for p, layer, i in self._layers():
            q, tri, tex = self._patch(p * (self.side, 1), 0.16)
            still = layer.get("still")
            def place(face, q=q, i=i, still=still):
                d = on(q, 0.012 * i)
                if not still:
                    g = np.array(face.gaze(self.side)) * self.travel * (1.25, 1.25)
                    d = d @ kit.turned(g[0], g[1]).T
                return c + d * half
            part = kit.Part("eye", place(rest), tri, tex, None, m.facets)
            m.items.add(m.materials.key(layer["colour"], to=layer.get("to"), surface="eye", line=False), part, None if still else place)
        for upper in (True, False):
            def lid(face, upper=upper):
                up, low = self._cover(face)
                angle = math.asin(np.clip(up if upper else low, -1, 1))
                part = kit.visor((0, 0, 0), 1.06, math.radians(172 if upper else -172), angle, "lid", None, 10 if m.facets else 22, 4 if m.facets else 8, 0.07 if upper else 0.06, 0.0, m.facets)
                part.verts = part.verts * half + c
                return part
            m.items.add(m.materials.key(spec.get("lid") or "skin", surface="lid"), lid(rest), lambda face, f=lid: f(face).verts)


def kit_ring(n=28):
    a = np.arange(n) / n * 2 * math.pi
    return np.stack([np.cos(a), np.sin(a)], axis=1)


def _still_eyes(face):
    return face


def swell_at(q, pts, tris, h):
    """The height of a flat mesh's skin at (x, y) points; 0 outside it."""
    a, b, c = pts[tris[:, 0]], pts[tris[:, 1]], pts[tris[:, 2]]
    d = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    d = np.where(np.abs(d) < 1e-12, 1e-12, d)
    x, y = q[:, 0][:, None], q[:, 1][:, None]
    v = ((x - a[:, 0]) * (c[:, 1] - a[:, 1]) - (y - a[:, 1]) * (c[:, 0] - a[:, 0])) / d
    w = ((b[:, 0] - a[:, 0]) * (y - a[:, 1]) - (b[:, 1] - a[:, 1]) * (x - a[:, 0])) / d
    u = 1 - v - w
    ok = np.minimum(np.minimum(u, v), w)
    i = ok.argmax(1)
    row = np.arange(len(q))
    z = u[row, i] * h[tris[i, 0]] + v[row, i] * h[tris[i, 1]] + w[row, i] * h[tris[i, 2]]
    return np.where(ok[row, i] > -1e-6, z, 0)
