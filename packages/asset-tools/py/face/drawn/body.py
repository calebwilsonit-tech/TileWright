# SPDX-License-Identifier: GPL-3.0-or-later
"""The rest of the character, in the same hundredths of its head: a torso from its outline, limbs along lines, hands, feet, and the
bones the engine's own animations drive."""

import numpy as np

from .. import kit
from ..maths import smoothstep
from . import pieces
from .sheet import FIELDS, fail


class Body:
    def __init__(self, model, spec):
        self.model, self.spec = model, spec
        a, k = model.s["adjust"], model.k
        self.grow = a["bodySize"]
        # the body grows downwards from the neck
        t = spec.get("torso")
        if not t or t.get("front") is None:
            fail("body.torso", "a body needs a torso with a \"front\"")
        t = {k_: v[2] for k_, v in FIELDS["bodyForm"].items() if len(v) > 2} | t
        self.top = float(t["front"][0][:, 1].max())
        front = self.fit(t["front"][0])
        side = t.get("side")
        if side is not None:
            side = self.fit(side[0])
        facets = model.facets
        rows, cols = (8, 8) if facets else (18, 28)
        self.form = kit.Form.outlined(front, side, t["depth"], -4 * k, t["square"], rows, facets)
        part = self.form.solid(cols, rows, "torso", None, flat=facets)
        self.high, self.low = float(part.verts[:, 1].max()), float(part.verts[:, 1].min())
        arms, legs = spec.get("arms"), spec.get("legs")
        self.arm = self._line(arms, "body.arms") if arms else None
        self.leg = self._line(legs, "body.legs", a["legLength"]) if legs else None
        hip = self.low + 0.18 * (self.high - self.low)
        self.levels = [hip, self.low + 0.42 * (self.high - self.low), self.low + 0.66 * (self.high - self.low)]
        y = part.verts[:, 1]
        w1, w2 = smoothstep(self.levels[0], self.levels[1], y), smoothstep(self.levels[1], self.levels[2], y)
        self.weights = lambda y: {"hips": 1 - smoothstep(self.levels[0], self.levels[1], y), "spine": smoothstep(self.levels[0], self.levels[1], y) * (1 - smoothstep(self.levels[1], self.levels[2], y)), "chest": smoothstep(self.levels[1], self.levels[2], y) * smoothstep(self.levels[0], self.levels[1], y)}
        del w1, w2
        colour = t.get("colour") or fail("body.torso", "give its colour")
        model.items.add(model.materials.key(colour), part, weights=self.weights(y))
        self.neck = np.array([0.0, self.high - 2 * k, -4 * k])
        if self.arm is not None:
            self._limb(arms, self.arm, ("UpperArm", "LowerArm", "Hand"), "body.arms", a["handSize"])
        if self.leg is not None:
            self._limb(legs, self.leg, ("UpperLeg", "LowerLeg", "Foot"), "body.legs", a["footSize"])
        for i, q in enumerate(spec.get("pieces") or []):
            for key in ("outline", "front", "side"):
                if q.get(key) is not None and not q[key][1]:
                    q[key] = ((q[key][0] - (0, self.top)) * self.grow + (0, self.top), False)
            for key in ("path", "roots"):
                if q.get(key) is not None:
                    p = q[key]
                    q[key] = (p - np.array([0, self.top, 0])[: p.shape[1]]) * self.grow + np.array([0, self.top, 0])[: p.shape[1]]
            if q.get("at") is not None:
                c = np.array([0, self.top, 0])[: len(q["at"])]
                q["at"] = (q["at"] - c) * self.grow + c
                q["size"] = None if q.get("size") is None else q["size"] * self.grow
            pieces_model = _OnBody(model, self)
            pieces.add(pieces_model, q, f"body.pieces[{i}]", "chest")

    def fit(self, p):
        """From the sheet to mm, with the slider for the body's size."""
        p = np.asarray(p, float).copy()
        c = np.zeros(p.shape[1])
        c[1] = self.top
        p = (p - c) * self.grow + c
        p[:, 1] -= self.model.eye_y
        return p * self.model.k

    def _line(self, limb, where, longer=1.0):
        p = limb.get("path")
        if p is None or len(p) < 3:
            fail(where, "give a path of three points or more: " + ("shoulder, elbow, wrist" if "arms" in where else "hip, knee, ankle"))
        p = p if p.shape[1] == 3 else np.column_stack([p, np.full(len(p), -4.0)])
        p = p.copy()
        p[:, 1] = p[0, 1] + (p[:, 1] - p[0, 1]) * longer
        return self.fit(p)

    def _limb(self, limb, line, names, where, size):
        m, k = self.model, self.model.k
        wide = np.atleast_1d(limb.get("wide") if limb.get("wide") is not None else np.array([14.0, 11.0, 9.0])) * k * self.grow * m.s["adjust"]["limbThickness"]
        colour = limb.get("colour") or "skin"
        flat = m.facets
        n = 7 if flat else 18
        path = kit.bend(line, n)
        t = np.linspace(0, 1, n)
        w = np.interp(t, np.linspace(0, 1, len(wide)), wide)
        length = np.linalg.norm(np.diff(path, axis=0), axis=1).sum()
        # where along it the middle joint is
        joint = float(t[np.linalg.norm(path - line[len(line) // 2], axis=1).argmin()])
        self.model.joints = getattr(self.model, "joints", {})
        self.model.joints[names[0]] = (line[0], line[len(line) // 2], line[-1])
        root = "chest" if "Arm" in names[0] else "hips"

        def tube(a, b, w, more=0.0, name="limb", closed=True):
            """A stretch of the limb, with round ends."""
            keep = np.linspace(a, b, max(4, round(n * (b - a))))
            p = np.stack([np.interp(keep, t, path[:, i]) for i in range(3)], axis=1)
            q = np.interp(keep, t, w) + more
            if closed:
                run0, run1 = p[0] - p[1], p[-1] - p[-2]
                run0, run1 = run0 / np.linalg.norm(run0), run1 / np.linalg.norm(run1)
                s = [0.9, 0.55] if not flat else [0.7]
                pre = [(p[0] + run0 * q[0] / 2 * h, q[0] * np.sqrt(1 - h * h)) for h in s]
                post = [(p[-1] + run1 * q[-1] / 2 * h, q[-1] * np.sqrt(1 - h * h)) for h in s[::-1]]
                p = np.concatenate([[x[0] for x in pre], p, [x[0] for x in post]])
                q = np.concatenate([[x[1] for x in pre], q, [x[1] for x in post]])
                keep = np.concatenate([[a] * len(pre), keep, [b] * len(post)])
            sides = 6 if flat else 14
            part = kit.rope(p, q, q, name, None, sides=sides, flat=flat)
            along = np.concatenate([np.repeat(keep, sides), [keep[0], keep[-1]]])
            return part, along

        def weigh(along):
            bend, tip, r = smoothstep(joint - 0.1, joint + 0.1, along), 0 * along, smoothstep(0.10, 0.0, along) * 0.35
            return {root: r, "left" + names[0]: (1 - bend) * (1 - r), "left" + names[1]: bend * (1 - r), "left" + names[2]: tip}

        def both(part, weights, key):
            m.items.add(key, part, weights=weights)
            m.items.add(key, kit.mirrored(part), weights={(b.replace("left", "right") if b.startswith("left") else b): v for b, v in weights.items()})

        part, along = tube(0, 1, w)
        both(part, weigh(along), m.materials.key(colour))
        over = limb.get("over")
        if over:
            until = float(over.get("until", 0.5))
            ow = np.atleast_1d(np.asarray(over.get("wide", wide / k / self.grow * 1.25), float)) * k * self.grow * m.s["adjust"]["limbThickness"]
            part, along = tube(0, until, np.interp(np.clip(t / until, 0, 1), np.linspace(0, 1, len(ow)), ow), name="sleeve")
            both(part, weigh(along), m.materials.key(over.get("colour") or fail(where + ".over", "give its colour")))
        end = limb.get("end") or {}
        shape = end.get("kind", "mitten" if "Arm" in names[0] else "foot")
        if shape == "none":
            return
        s = np.asarray(end.get("size", (6, 8, 5) if "Arm" in names[0] else (7, 5, 12)), float) * k * self.grow * size
        way = line[-1] - line[-2]
        way = way / np.linalg.norm(way)
        c = line[-1] + way * s[1] * 0.6
        out = []
        cols, rows = (7, 5) if flat else (18, 11)
        if shape == "foot":
            c = line[-1] + np.array([0, -s[1] * 0.35, s[2] * 0.42])
            p = kit.ball((0, 0, 0), s, "foot", None, cols, rows, flat)
            p.verts[:, 1] = np.maximum(p.verts[:, 1], -s[1] * 0.55)  # it stands flat
            p.verts += c
            out.append(p)
        else:
            ups = np.array([0.0, 0.0, 1.0])
            side = np.cross(way, ups)
            side /= max(np.linalg.norm(side), 1e-9)
            frame = np.stack([side, -way, np.cross(side, -way)], axis=1)
            palm = kit.ball((0, 0, 0), s if shape != "fingers" else s * (1, 0.72, 0.8), "hand", None, cols, rows, flat)
            palm.verts = palm.verts @ frame.T + c
            out.append(palm)
            if shape in ("mitten", "fingers"):
                thumb = c + frame @ np.array([0, 0.25 * s[1], 0.7 * s[2]])
                tip = thumb + frame @ np.array([-0.15 * s[0], -0.75 * s[1], 0.9 * s[2]])
                out.append(kit.rope(np.array([thumb, (thumb * 0.45 + tip * 0.55), tip, tip + (tip - thumb) * 0.12]), np.array([0.7, 0.75, 0.55, 0.05]) * s[0] * 0.8, np.array([0.7, 0.75, 0.55, 0.05]) * s[0] * 0.8, "hand", None, sides=5 if flat else 10, flat=flat))
            if shape == "fingers":
                many = int(end.get("fingers", 3))
                for i in range(many):
                    f = (i - (many - 1) / 2) / max(many - 1, 1) * 2
                    a0 = c + frame @ np.array([0, -0.45 * s[1], f * 0.6 * s[2]])
                    a1 = a0 + frame @ np.array([0, -1.0 * s[1], f * 0.22 * s[2]])
                    r = s[2] * 1.15 / many
                    out.append(kit.rope(np.array([a0, a0 * 0.5 + a1 * 0.5, a1, a1 + (a1 - a0) * 0.1]), np.array([1, 1, 0.85, 0.1]) * r, np.array([1, 1, 0.85, 0.1]) * r, "hand", None, sides=5 if flat else 9, flat=flat))
        part = kit.join("end", out)
        part.flat = flat
        both(part, {"left" + names[2]: np.ones(len(part.verts))}, m.materials.key(end.get("colour") or colour))

    def bones(self):
        lv, z = self.levels, -4 * self.model.k
        at = lambda y: (0.0, y, z)  # noqa: E731
        out = {"hips": (at(lv[0]), at(lv[1]), None), "spine": (at(lv[1]), at(lv[2]), "hips"), "chest": (at(lv[2]), at(self.high), "spine")}
        for upper, (a, b, c) in getattr(self.model, "joints", {}).items():
            arm = "Arm" in upper
            names = (upper, upper.replace("Upper", "Lower"), "Hand" if arm else "Foot")
            for side, sgn in (("left", 1), ("right", -1)):
                f = lambda p: tuple(np.asarray(p) * (sgn, 1, 1))  # noqa: E731, B023
                tip = c + (c - b) * 0.25 if arm else c + np.array([0, -0.02, 1.0]) * np.linalg.norm(c - b) * 0.3
                out[side + names[0]] = (f(a), f(b), "chest" if arm else "hips")
                out[side + names[1]] = (f(b), f(c), side + names[0])
                out[side + names[2]] = (f(c), f(tip), side + names[1])
        return out


class _OnBody:
    """The model as a piece on the body sees it: what it is draped on is the torso."""

    def __init__(self, model, body):
        self.__dict__.update(model=model, body=body, form=body.form)
        self.table = None

    def height(self, xy):
        if self.table is None:
            from .compose import Height

            self.table = Height(self.body.form)
        return self.table(xy)

    def __getattr__(self, name):
        return getattr(self.model, name)
