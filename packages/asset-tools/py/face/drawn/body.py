# SPDX-License-Identifier: GPL-3.0-or-later
"""The rest of the character, in the same hundredths of its head: a torso from its outline, limbs along lines, hands, feet, and the
whole humanoid skeleton (../skeleton.py), so that every clip and every motion capture moves every character."""

import numpy as np

from .. import kit
from ..maths import smoothstep
from ..skeleton import FINGERS, JOINTS, THUMB, HandPlan, parents, unit
from . import pieces
from .sheet import FIELDS, fail

HANDS, FEET = ("mitten", "ball", "fingers", "hand"), ("foot", "shoe", "boot", "bare")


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
        rows, cols = (8, 8) if facets else (22, 28)
        self.form = kit.Form.outlined(front, side, t["depth"], -4 * k, t["square"], rows, facets)
        part = self.form.solid(cols, rows, "torso", None, flat=facets)
        self.high, self.low = float(part.verts[:, 1].max()), float(part.verts[:, 1].min())
        arms, legs = spec.get("arms"), spec.get("legs")
        self.arm = self._line(arms, "body.arms") if arms else None
        self.leg = self._line(legs, "body.legs", a["legLength"]) if legs else None
        self.tall = self.high - self.low
        # a dress or a coat goes on below the hips: the joints stay where the legs begin
        hip = self.low + 0.18 * self.tall if self.leg is None else min(max(self.leg[0][1], self.low), self.high - 0.5 * self.tall)
        shoulder = self.high - 0.12 * self.tall if self.arm is None else self.arm[0][1]
        self.levels = [hip, *(hip + (shoulder - hip) * f for f in (0.22, 0.5, 0.78))]
        self.joints = {}
        colour = t.get("colour") or fail("body.torso", "give its colour")
        model.items.add(model.materials.key(colour), part, weights=self.cloth(part.verts))
        self.neck = np.array([0.0, self.high - 2 * k, -4 * k])
        self.hand = self.foot = None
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
            if q.get("edge") is not None:  # [degrees, height]
                q["edge"] = (np.asarray(q["edge"], float) - (0, self.top)) * (1, self.grow) + (0, self.top)
            if q.get("at") is not None:
                c = np.array([0, self.top, 0])[: len(q["at"])]
                q["at"] = (q["at"] - c) * self.grow + c
                q["size"] = None if q.get("size") is None else q["size"] * self.grow
            pieces.add(_OnBody(model, self), q, f"body.pieces[{i}]", "cloth")

    def cloth(self, v):
        """How cloth lying on the body follows it: up the spine by height, and below the hips partly with the leg that is nearer."""
        y, lv = v[:, 1], self.levels
        up = [smoothstep(lv[i], lv[i + 1], y) for i in range(3)]
        out = {"hips": 1 - up[0], "spine": up[0] * (1 - up[1]), "chest": up[1] * (1 - up[2]), "upperChest": up[2]}
        if self.leg is not None:
            knee, ankle = self.leg[len(self.leg) // 2][1], self.leg[-1][1]
            down = 0.75 * smoothstep(lv[0] + 0.02 * self.tall, knee, y)
            shin = down * smoothstep(knee + 0.1 * (lv[0] - knee), ankle, y) * 0.8
            apart = max(abs(self.leg[0][0]), 1e-6)
            left = smoothstep(-0.9 * apart, 0.9 * apart, v[:, 0])
            out["hips"] = out["hips"] - down
            for side, share in (("left", left), ("right", 1 - left)):
                out[side + "UpperLeg"], out[side + "LowerLeg"] = (down - shin) * share, shin * share
        return out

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

    def _both(self, part, weights, colour):
        """On the left, and mirrored on the right."""
        key = self.model.materials.key(colour)
        self.model.items.add(key, part, weights=weights)
        self.model.items.add(key, kit.mirrored(part), weights={(b.replace("left", "right") if b.startswith("left") else b): v for b, v in weights.items()})

    def _limb(self, limb, line, names, where, size):
        m, k = self.model, self.model.k
        arm = names[2] == "Hand"
        wide = np.atleast_1d(limb.get("wide") if limb.get("wide") is not None else np.array([14.0, 11.0, 9.0])) * k * self.grow * m.s["adjust"]["limbThickness"]
        colour = limb.get("colour") or "skin"
        flat = m.facets
        n = 7 if flat else 18
        path = kit.bend(line, n)
        t = np.linspace(0, 1, n)
        w = np.interp(t, np.linspace(0, 1, len(wide)), wide)
        # where along it the middle joint is
        middle = line[len(line) // 2]
        joint = float(t[np.linalg.norm(path - middle, axis=1).argmin()])
        self.joints[names[0]] = (line[0], middle, line[-1])
        root = "leftShoulder" if arm else "hips"
        # an arm grows out of the shoulder: it is narrower where it begins
        neck = np.interp(t, [0, 0.16], [0.66 if arm else 1.0, 1.0])
        w = w * neck

        def tube(a, b, w, name="limb", cuff=False):
            """A stretch of the limb, with round ends."""
            keep = np.linspace(a, b, max(4, round(n * (b - a))))
            p = np.stack([np.interp(keep, t, path[:, i]) for i in range(3)], axis=1)
            q = np.interp(keep, t, w)
            run0, run1 = unit(p[0] - p[1]), unit(p[-1] - p[-2])
            s = [0.9, 0.55] if not flat else [0.7]
            pre = [(p[0] + run0 * q[0] / 2 * h, q[0] * np.sqrt(1 - h * h)) for h in s]
            post = [] if cuff else [(p[-1] + run1 * q[-1] / 2 * h, q[-1] * np.sqrt(1 - h * h)) for h in s[::-1]]
            p = np.concatenate([[x[0] for x in pre], p] + ([[x[0] for x in post]] if post else []))
            q = np.concatenate([[x[1] for x in pre], q, [x[1] for x in post]])
            keep = np.concatenate([[a] * len(pre), keep, [b] * len(post)])
            sides = 6 if flat else 14
            part = kit.rope(p, q, q, name, None, sides=sides, flat=flat)
            along = np.concatenate([np.repeat(keep, sides), [keep[0], keep[-1]]])
            return part, along

        def weigh(along):
            bend, r = smoothstep(joint - 0.1, joint + 0.1, along), smoothstep(0.10, 0.0, along) * 0.35
            return {root: r, "left" + names[0]: (1 - bend) * (1 - r), "left" + names[1]: bend * (1 - r)}

        # a leg under a long robe is only built from a little above the hem: what nobody can see could only come through the cloth
        tall = abs(line[0][1] - line[-1][1])
        begin = 0.0 if arm else float(np.clip(np.interp(-(self.low + 0.2 * tall), -path[:, 1], t), 0, 0.85))
        part, along = tube(begin, 1, w, cuff=bool(limb.get("cuff")))
        self._both(part, weigh(along), colour)
        over = limb.get("over")
        if over:
            until = float(over.get("until") or 0.5)
            ow = np.atleast_1d(over["wide"] * k * self.grow * m.s["adjust"]["limbThickness"] if over.get("wide") is not None else wide * 1.25)
            part, along = tube(0, until, np.interp(np.clip(t / until, 0, 1), np.linspace(0, 1, len(ow)), ow) * neck, name="sleeve", cuff=True)
            self._both(part, weigh(along), over.get("colour") or fail(where + ".over", "give its colour"))
        end = limb.get("end") or {}
        shape = end.get("kind") or ("mitten" if arm else "foot")
        if shape not in (*(HANDS if arm else FEET), "none"):
            fail(where + ".end.kind", f"it is one of {', '.join((*(HANDS if arm else FEET), 'none'))}, not {shape!r}")
        s = np.asarray(end["size"] if end.get("size") is not None else ((3.4, 8, 6) if shape in ("hand", "fingers") else (6, 8, 5)) if arm else (7, 5, 12), float) * k * self.grow * size
        if len(s) != 3:
            fail(where + ".end.size", "give three numbers")
        colour = end.get("colour") or colour
        shaft = end.get("shaft")
        if shaft and not arm:
            part, along = tube(1 - (1 - joint) * float(shaft), 1, w * 1.24, name="boot", cuff=True)
            self._both(part, weigh(along), colour)
        way = unit(line[-1] - line[-2])
        if arm:
            many = int(end.get("fingers") or (4 if shape == "hand" else 3))
            self.hand = HandPlan(line[-1], way, s, many)
            self._hand(shape, s, colour, line[-1] + way * s[1] * 0.6)
        else:
            self._foot(shape, s, colour, end, line[-1])

    def _hand(self, shape, s, colour, c):
        if shape == "none":
            return
        flat, plan = self.model.facets, self.hand
        cols, rows = (7, 5) if flat else (18, 11)
        if shape in ("mitten", "ball"):
            frame = np.stack([plan.palm, -plan.way, plan.thumb], axis=1)
            palm = kit.ball((0, 0, 0), s, "hand", None, cols, rows, flat)
            y = -palm.verts[:, 1] / s[1]
            palm.verts = palm.verts @ frame.T + c
            if np.linalg.det(frame) < 0:  # these three ways are a mirror's: without this the hand would be inside out
                palm.faces, palm.tex = [f[::-1] for f in palm.faces], [t[::-1] for t in palm.tex]
            near, tip = smoothstep(0.0, 0.4, y), smoothstep(0.4, 0.85, y)
            self._both(palm, {"leftHand": 1 - near, "leftMiddleProximal": near - tip, "leftMiddleIntermediate": tip}, colour)
            if shape == "mitten":
                a = c + frame @ np.array([0, 0.25 * s[1], 0.7 * s[2]])
                b = a + frame @ np.array([0.15 * s[0], -0.75 * s[1], 0.9 * s[2]])
                r = np.array([0.7, 0.75, 0.55, 0.05]) * s[0] * 0.8
                thumb = kit.rope(np.array([a, a * 0.45 + b * 0.55, b, b + (b - a) * 0.12]), r, r, "hand", None, sides=5 if flat else 10, flat=flat)
                self._both(thumb, {"leftThumbProximal": np.ones(len(thumb.verts))}, colour)
            return
        # a hand with fingers: a palm, and every finger along its own bones
        sides = 5 if flat else 10
        at = np.array([-0.12, 0.1, 0.4, 0.75, 0.98, 1.1]) * s[1]
        broad, thick = np.array([0.55, 0.74, 0.95, 1.0, 0.9, 0.5]) * 2 * s[2], np.array([0.75, 0.95, 1.0, 0.85, 0.66, 0.35]) * 2 * s[0]
        palm = kit.rope(np.array([plan.at(y, 0, 0) for y in at]), broad, thick, "hand", None, plan.palm, 6 if flat else 14, flat)
        self._both(palm, {"leftHand": np.ones(len(palm.verts))}, colour)
        for name in (*FINGERS[: plan.count], "Thumb"):
            chain = plan.chains[name]
            r = min(plan.radius * (1.12 if name == "Thumb" else 1.0), 1.05 * s[0])
            leg = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(chain, axis=0), axis=1))])
            stops = [-0.12 * leg[-1], *([0.1 * leg[-1], leg[1], leg[2], leg[3] - r * 0.6] if flat else [0.12 * leg[1], *(leg[j] + e * 0.35 * r for j in (1, 2) for e in (-1.6, 0, 1.6)), leg[3] - 0.95 * r, leg[3] - 0.4 * r]), leg[3]]
            stops = np.maximum.accumulate(np.minimum(stops, leg[3]))  # on a stubby finger they would overtake each other
            keep = np.concatenate([[True], np.diff(stops) > 0.05 * r])
            keep[-1] = True
            stops = stops[keep]
            line = np.stack([np.interp(stops, leg, chain[:, i]) for i in range(3)], axis=1)
            line[0] = chain[0] - unit(chain[1] - chain[0]) * 0.12 * leg[-1]
            wide = 2 * r * np.interp(stops / leg[-1], [0, 0.5, 0.85, 0.95, 1], [1, 0.96, 0.86, 0.68, 0.18])
            part = kit.rope(line, wide, wide * 0.95, "hand", None, plan.palm, sides, flat)
            along = np.concatenate([np.repeat(stops, sides), [stops[0], stops[-1]]])
            a, b = smoothstep(leg[1] - 0.6 * r, leg[1] + 0.6 * r, along), smoothstep(leg[2] - 0.6 * r, leg[2] + 0.6 * r, along)
            base = smoothstep(0.35 * leg[1], -0.1 * leg[1], along) * 0.6
            bones = [f"left{b_}" for b_ in (THUMB if name == "Thumb" else [name + j for j in JOINTS])]
            self._both(part, {"leftHand": base, bones[0]: (1 - a) * (1 - base), bones[1]: a * (1 - b), bones[2]: a * b}, colour)

    def _foot(self, shape, s, colour, end, ankle):
        flat = self.model.facets
        half, high, long = s
        under = 1.1 if shape in ("shoe", "boot", "bare") else 0.9
        floor = ankle[1] - under * high
        back, front = ankle[2] - (0.55 if under > 1 else 0.58) * long, ankle[2] + 1.42 * long
        ball = back + 0.66 * (front - back)
        self.foot = {"ankle": ankle, "ball": np.array([ankle[0], floor + 0.45 * high, ball]), "tip": np.array([ankle[0], floor + 0.35 * high, front]), "half": half}
        if shape == "none":
            return

        def weigh(v):
            toes = smoothstep(ball - 0.12 * long, ball + 0.22 * long, v[:, 2])
            return {"leftFoot": 1 - toes, "leftToes": toes}

        if shape == "foot":
            p = kit.ball((0, 0, 0), s, "foot", None, *((7, 5) if flat else (18, 11)), flat)
            p.verts[:, 1] = np.maximum(p.verts[:, 1], -high * 0.55)  # it stands flat
            p.verts += ankle + np.array([0, -high * 0.35, long * 0.42])
            self._both(p, weigh(p.verts), colour)
            return
        bare, sole = shape == "bare", end.get("sole")
        lift = float(end.get("soleThick") or 1.2) * self.model.k * self.grow if sole and not bare else 0.0
        toe = float(end.get("toe") or 0)  # 0 round, 1 pointed
        # across and up, from the heel to the tip
        t = np.array([0, 0.05, 0.2, 0.45, 0.66, 0.82, 0.93, 0.98, 1.0]) if flat else np.array([0, 0.004, 0.016, 0.04, 0.08, 0.15, 0.25, 0.37, 0.48, 0.58, 0.68, 0.76, 0.83, 0.89, 0.94, 0.972, 0.99, 0.998, 1.0])
        heel, tip = np.clip((0.15 - t) / 0.15, 0, 1), np.clip((t - 0.74) / 0.26, 0, 1)
        ends = np.sqrt(1 - heel**2) * ((1 - toe) * np.sqrt(1 - tip**2.4) + toe * (1 - tip) ** 0.8)
        plan = np.maximum(np.interp(t, [0, 0.2, 0.45, 0.68, 1], [0.8, 0.79, 0.76, 1.0, 1.0]) * ends, 0.015)
        rise = np.interp(t, [0, 0.2, 0.36, 0.5, 0.68, 0.86, 1], [0.92, 1, 1, 0.82, 0.58, 0.46, 0.42] if not bare else [0.85, 0.95, 1, 0.74, 0.42, 0.3, 0.24]) * (0.45 + 0.55 * np.sqrt(np.clip(1 - np.maximum(heel, tip) ** 3, 0, 1)))
        if bare:
            t = t * 0.86
        ways = np.arange(8 if flat else 16) / (8 if flat else 16) * 2 * np.pi

        def shell(wide, low, top, box, name):
            """`wide` and `top` along it; the lower half of each ring is flat, `box` how square its sides are."""
            rings = []
            for i, u in enumerate(t):
                c, z = np.cos(ways), np.sin(ways)
                x = np.sign(c) * np.abs(c) ** (2 / box) * wide[i]
                y = np.where(z > 0, np.abs(z) ** (2 / box) * top[i], low * np.abs(z) ** 0.4)
                rings.append(np.column_stack([ankle[0] + x, floor + y, np.full(len(ways), back + u * (front - back))]))
            return kit._outward(kit._tube(rings, name, None, flat=flat))

        upper = shell(plan * half, lift * 0.5 if lift else 0.0, lift + rise * (2 * high - lift), 2.5, "foot")
        self._both(upper, weigh(upper.verts), colour)
        if lift:
            under = shell(plan * half * 1.09 + 0.02 * half, 0.0, np.full(len(t), lift * 1.25), 7.0, "sole")
            self._both(under, weigh(under.verts), sole)
        for i in range(int(end.get("toes") if end.get("toes") is not None else 5) if bare else 0):
            many = int(end.get("toes") or 5)
            f = 1 - 2 * i / max(many - 1, 1)  # the big one on the inside
            r = half * (0.95 / many) * (1.35 if i == 0 else 1.0)
            x = ankle[0] - f * (half - r)
            z0, z1 = back + 0.76 * (front - back), front - 0.05 * long * i * 5 / many
            y = floor + r * 0.85
            p = np.array([[x, y + 0.5 * r, z0], [x, y + 0.3 * r, z0 * 0.4 + z1 * 0.6], [x, y, z1 - 0.7 * r], [x, y * 1.0, z1]])
            toe_ = kit.rope(p, np.array([1.7, 1.9, 1.9, 0.6]) * r, np.array([1.5, 1.7, 1.6, 0.6]) * r, "toe", None, (0, 1, 0), 5 if flat else 9, flat)
            self._both(toe_, weigh(toe_.verts), colour)

    def bones(self):
        """{bone: (head, tail, parent)}: what the head does not have of its own."""
        lv, z = self.levels, -4 * self.model.k
        tree = parents(self.arm is not None, self.leg is not None)
        spine = [*lv, self.high]
        out = {name: ((0.0, spine[i], z), (0.0, spine[i + 1], z)) for i, name in enumerate(("hips", "spine", "chest", "upperChest"))}
        for upper, (a, b, c) in self.joints.items():
            arm = "Arm" in upper
            mine = {upper: (a, b), upper.replace("Upper", "Lower"): (b, c)}
            if arm:
                mine |= {"Shoulder": (np.array([0.25 * a[0], a[1], a[2]]), a), **self.hand.bones()}
            else:
                f = self.foot
                mine |= {"Foot": (c, f["ball"]), "Toes": (f["ball"], f["tip"])}
            for side, sgn in (("left", 1), ("right", -1)):
                for name, (p, q) in mine.items():
                    out[side + name] = (tuple(np.asarray(p) * (sgn, 1, 1)), tuple(np.asarray(q) * (sgn, 1, 1)))
        return {n: (*out[n], up) for n, up in tree.items() if n in out}

    def motion(self):
        """What the clips need to know: how far the arms must hang out to clear the body, and how near each other the feet can pass."""
        k, out = self.model.k, dict(self.spec.get("motion") or {})
        if self.arm is not None:
            edge = self.form.at(np.full(60, 0.5), np.linspace(1, 0, 60))  # the side of the body, from the bottom up
            a, b, c = self.joints["UpperArm"]
            length = np.linalg.norm(b - a) + np.linalg.norm(c - b) + self.hand.size[1] * 1.6
            thick = max(self.hand.size[0], 2 * k)
            for turn in range(0, 76, 2):
                d = np.linspace(0.3, 1, 20) * length
                x, h = a[0] + d * np.sin(np.radians(turn)), a[1] - d * np.cos(np.radians(turn))
                if (x - thick * 0.9 >= np.where(h > self.low, np.interp(h, edge[:, 1], edge[:, 0]), 0)).all():
                    break
            out["flare"] = float(max(0, turn - 7))
        if self.leg is not None:
            out["narrow"] = float(np.clip(1.06 * self.foot["half"] / max(abs(self.leg[-1][0]), 1e-6), 0.72, 1.0))
        return out


class _OnBody:
    """The model as a piece on the body sees it: what it is draped on is the torso."""

    def __init__(self, model, body):
        self.__dict__.update(model=model, body=body, form=body.form)
        self.table = None

    def lay(self, xy):
        if self.table is None:
            from .compose import Height

            self.table = Height(self.body.form)
        return self.table.lay(xy)

    def __getattr__(self, name):
        return getattr(self.model, name)
