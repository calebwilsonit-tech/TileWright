# SPDX-License-Identifier: GPL-3.0-or-later
"""Fits what is inside a mouth to the lips it is behind, on the finished head, however the head was made. A face shape is a straight movement
and a game adds several of them up, so the tongue cannot find its own way out: its rest place, its way and what the lips do have to agree.

    rest       its tip lies as high as the edge of the lower teeth, behind them (as a real one does), so that it need not climb over them
    tongueOut  opens the jaw as far as the tongue is thick, and lays the tongue over the lower teeth and the lower lip
    the others the tongue rides on the lower lip; where a shape would still push a lip into it, that shape moves it clear
    teeth      where a shape draws the lips over the teeth, the teeth stand back

The way is measured on the meshes themselves, by looking straight down and up from the tongue to what is under and over it."""

import numpy as np

from .contract import ARKIT
from .inside import SOFT, Mouth, pierce, poses
from .maths import smoothstep, triangles

STEPS = tuple(i / 7 for i in range(7))
LEAST, MOST = 0.26, 0.66  # how much of jawOpen is in tongueOut
OPEN = 1.5  # how far the jaw can be open with all shapes added up
MOUTHS = [n for n in ARKIT if n[:5] in ("mouth", "cheek") or n in ("jawForward", "jawLeft", "jawRight")]


def blade(centre, half, length, thick, name="tongue", rows=12, cols=12):
    """A plain tongue: `centre` the middle of its tip's end, lying back from there. Returns (rings, how far along each ring is)."""
    rings, along = [], np.linspace(0, 1, rows)
    for t in along:
        a = 2 * np.pi * np.arange(cols) / cols
        w = half * np.interp(t, [0, 0.35, 0.7, 0.86, 0.95, 1], [0.45, 0.75, 0.95, 0.85, 0.6, 0.25])
        h = thick * np.interp(t, [0, 0.35, 0.7, 0.86, 0.95, 1], [1, 1, 0.8, 0.62, 0.42, 0.16])
        x = w * np.sign(np.cos(a)) * np.abs(np.cos(a)) ** 0.8
        groove = 0.16 * h * np.exp(-((x / (0.22 * half)) ** 2)) * (np.sin(a) > 0) * smoothstep(1, 0.8, t)
        z = centre[2] - length * (1 - t)
        rings.append(np.column_stack([centre[0] + x, centre[1] + 0.5 * h * np.sin(a) - groove, np.full(cols, z)]))
    return rings, along


# the shapes one at a time, then the left and right ones together
TOGETHER = [(n,) for n in MOUTHS] + [(n, n[:-4] + "Right") for n in MOUTHS if n.endswith("Left") and n[:-4] + "Right" in MOUTHS]


class Lip:
    """The line where the lips meet, from the right corner to the left: the places on the skin's edge, lower and upper, in order."""

    def __init__(self, face, low, up, rooted=False):
        """`rooted`: the tongue goes on down the throat, so its root stays with the jaw and only the rest of it follows the lips."""
        self.rooted = rooted
        self.face, self.low, self.up = face, np.asarray(low), np.asarray(up)

    def line(self, x, value):
        """`value` (one row for each place of the lower edge) read at places x across the mouth."""
        at = self.face.verts[self.low, 0]
        o = np.argsort(at)
        return np.stack([np.interp(x, at[o], value[o, i]) for i in range(value.shape[1])], axis=1)

    def at_low(self, value):
        """What is known along the upper edge, read at the places of the lower one."""
        a, b = self.face.verts[self.low, 0], self.face.verts[self.up, 0]
        o = np.argsort(b)
        return np.stack([np.interp(a, b[o], value[o, i]) for i in range(value.shape[1])], axis=1)

    def moved(self, name, top=False):
        d = self.face.shapes.get(name)
        i = self.up if top else self.low
        return np.zeros((len(i), 3)) if d is None else d[i]


class Fit:
    def __init__(self, parts, lip, k, around):
        """`lip`: a Lip. `k`: how big this head's millimetre is (1 for a head of life size)."""
        self.parts, self.lip, self.k, self.around = parts, lip, k, around
        self.clear, self.home = 0.35 * k, None
        for p in parts:
            i = np.nonzero(p.names() == "tongue")[0]
            if len(i):
                self.home, self.index = p, i

    def run(self):
        self._part_lips(LEAST)
        self._teeth()
        if self.home is not None:
            before = self.home.verts.copy(), {n: d.copy() for n, d in self.home.shapes.items()}
            # a mouth with little room gets a slimmer tongue (its sides meet the eye teeth first), then a thinner one that lies less close
            # and at last one that lies further back
            for much, broad, clear, back in ((0.21, 0.56, 1, 0), (0.21, 0.44, 1, 0), (0.17, 0.4, 1.5, 0), (0.14, 0.4, 1, 0), (0.11, 0.38, 1, 0), (0.09, 0.34, 0.7, 0),
                                             (0.14, 0.4, 1, 3), (0.11, 0.36, 1, 5), (0.09, 0.32, 0.7, 8), (0.07, 0.28, 0.6, 5)):
                self.home.verts, self.home.shapes = before[0].copy(), {n: d.copy() for n, d in before[1].items()}
                self._part_lips(LEAST)
                self.clear = 0.35 * self.k * clear
                self._tongue(much, broad, back * self.k)
                if not self._pokes():
                    break
        return {"tongueOpensJaw": round(self.share, 2)}

    def _pokes(self):
        """The real test, for the tongue alone: does it go through anything in any pose?"""
        mouth = Mouth(self.parts)
        mouth.teeth = mouth.teeth[:0]
        return any(mouth.poking(w) for w in sorted(poses().values(), key=lambda w: -sum(w.values())))

    # --- the jaw
    def _part_lips(self, share):
        self.share = share
        for p in self.parts:
            d = p.shapes.get("jawOpen")
            p.shapes.pop("tongueOut", None)
            if d is not None:
                p.shapes["tongueOut"] = d * share

    # --- the teeth
    def _teeth(self):
        """Any shape that pulls a lip into the teeth pushes them back as far as is needed, whatever the jaw does."""
        mouth = Mouth(self.parts, False)
        if not len(mouth.skin):
            return
        self.lips, mouth.points = mouth, np.unique(mouth.skin)
        for part in self.parts:
            what = part.names()
            for name in ("upper teeth", "lower teeth"):
                mine = np.nonzero(what == name)[0]
                if not len(mine):
                    continue
                # at rest first, then what each shape adds to that
                self.tris = triangles(part.faces)
                self.tris = self.tris[np.isin(self.tris, mine).all(1)]
                self.behind = part.verts[mine, 2] - 7 * self.k
                back = self._deep(part, mine, {})
                part.verts[mine, 2] -= back
                for shapes in [("jawOpen",)] + TOGETHER:
                    if shapes == ("jawOpen",):
                        tries = [{"jawOpen": w} for w in (0.25, 0.5, 1.0, OPEN)]
                    elif shapes == ("mouthClose",):
                        tries = [{"jawOpen": 1.0, "mouthClose": 1.0}, {"jawOpen": 0.5, "mouthClose": 0.5}, {"jawOpen": OPEN, "mouthClose": 1.0}, {"jawOpen": 1.0, "mouthClose": 0.5}]
                    else:
                        tries = [{**{n: w for n in shapes}, "jawOpen": j} for w in (0.5, 1.0) for j in (0.0, 0.5, 1.0, OPEN)]
                    need = max(self._deep(part, mine, w) / w[shapes[0]] for w in tries) / len(shapes)
                    if need > 0:
                        for n in shapes:
                            part.shapes.setdefault(n, np.zeros_like(part.verts))[mine, 2] -= need * 1.02

    def _deep(self, part, mine, weights):
        """How far these teeth would have to go back to be behind the lips in this pose."""
        mouth = self.lips
        q = part.verts[mine] + sum((w * part.shapes[n][mine] for n, w in weights.items() if n in part.shapes), np.zeros((len(mine), 3)))
        i, z = pierce(q, mouth.at(weights), mouth.skin, 2)
        near = z > self.behind[i]  # not the chin or the neck further back
        deep = np.maximum(q[i, 2][near] - z[near] + 2 * self.clear, 0).max(initial=0.0)
        # and the other way: a lip's edge can lie between the corners of a tooth
        p = mouth.at(weights)
        p = p[mouth.points]
        p = p[(np.abs(p[:, :2] - q[:, :2].mean(0)) < np.ptp(q[:, :2], axis=0)).all(1)]
        whole = np.zeros_like(part.verts)
        whole[mine] = q
        i, z = pierce(p, whole, self.tris, 2)
        near = p[i, 2] > self.behind.min()
        return float(max(deep, np.maximum(z[near] - p[i, 2][near] + self.clear, 0).max(initial=0.0)))

    # --- the tongue
    def _tongue(self, much, broad, back):
        """Lay it, no thicker than `much` of what the teeth part and no wider than `broad` of the mouth, its tip `back` behind the teeth."""
        k, lip, home = self.k, self.lip, self.home
        v0 = home.verts[self.index].copy()
        base = {n: d[self.index].copy() for n, d in home.shapes.items() if n != "tongueOut"}
        still = np.zeros_like(v0)
        count = (len(v0) - 2) // self.around
        row = np.concatenate([np.repeat(np.arange(count), self.around), [0, count - 1]])
        by = lambda f, v: np.array([f(v[row == r]) for r in range(count)])  # noqa: E731
        at = by(np.mean, v0[:, 2])
        along = (at - at[0]) / (at[-1] - at[0])
        low = by(np.min, v0[:, 1])
        under = v0[:, 1] <= by(np.mean, v0[:, 1])[row] + 1e-6

        skin, jaw = lip.face, self._row("lower teeth")
        line, moved = skin.verts[lip.low], lip.moved("jawOpen")
        middle, front, wide = float(line[:, 0].mean()), float(line[:, 2].max()), float(np.abs(line[:, 0] - line[:, 0].mean()).max())
        # from the back of the lower teeth to the front of the lower lip: what it must come over
        start = float(jaw[:, 2].min()) if len(jaw) else front - 4 * k
        # where a shape makes the lower teeth stand back, the tongue has to lie behind that too
        teeth_back = [-float(p.shapes[n][p.names() == "lower teeth", 2].min()) for p in self.parts if (p.names() == "lower teeth").any() for n in MOUTHS if n in p.shapes]
        start -= back + (min(max(teeth_back, default=0.0), 5 * k) if not lip.rooted else 0)
        guard = max(float(line[np.abs(line[:, 0] - middle) < 0.4 * wide, 1].max()), float(jaw[:, 1].max()) if len(jaw) else -1e9)
        gape = lip.moved("jawOpen") - lip.at_low(lip.moved("jawOpen", True))
        opening = float(np.linalg.norm(gape, axis=1).max())
        between_teeth = self._gape(opening)

        # --- at rest: behind the teeth, a little above their edge; no thicker than can pass between them
        rise = smoothstep(0.15, 0.7, along) if lip.rooted else np.ones(count)
        tall = by(np.ptp, v0[:, 1])
        thick = min(float(tall[int(0.75 * count)]), much * between_teeth)
        flat = 1 - (1 - np.minimum(1, thick / tall)) * smoothstep(0.15, 0.55, along)
        over = 0.4 * thick
        rest = v0.copy()
        rest[:, 1] = low[row] + (v0[:, 1] - low[row]) * flat[row]
        rest[:, 1] += ((guard + self.clear + over - low) * rise)[row]
        rest[:, 2] -= (max(at[-1] - (start - 1.2 * k), 0) * rise)[row]
        z = by(np.mean, rest[:, 2])
        half = np.ptp(v0[:, 0]) / 2
        slim = min(1.0, broad * wide / half)
        slim_at = 1 + (slim - 1) * smoothstep(0.05, 0.5, along)[row]
        if not lip.rooted:  # a drawn mouth narrows further than a real one: its tongue is slim from the start
            rest[:, 0] = middle + (rest[:, 0] - middle) * slim_at
            slim_at = np.ones(len(v0))

        # --- out: straight on over the teeth and the lip, its tip as far in front of them as it is wide, and round
        reach = front - z[-1] + max(0.75 * slim * half, 8 * k)
        on = smoothstep(0.05, 0.8, along) * reach
        side = by(lambda x: np.abs(x - middle).max(), rest[:, 0])
        end = 1.15 * slim * half
        width = slim * half * np.sqrt(np.clip(1 - np.clip(1 - ((z + on)[-1] + 0.02 * end - z - on) / end, 0, 1) ** 2.4, 0, 1))
        width = np.where(smoothstep(0.05, 0.5, along) < 1, side * by(np.mean, slim_at), np.maximum(width, 0.3 * k))
        out = np.column_stack([(rest[:, 0] - middle) * (width / np.maximum(side, 1e-6) - 1)[row], (-over * rise)[row], on[row]])
        hold = (smoothstep(0.0, 0.6, along) if lip.rooted else np.ones(count))[row][:, None]
        x = rest[:, 0] + out[:, 0]
        self._part_lips(float(np.clip((thick + 4 * self.clear + max(guard - self._upper(), 0)) / between_teeth, LEAST, MOST)))
        rides = {}
        for n in MOUTHS + ["jawOpen"]:
            more = lip.line(x, lip.moved(n))
            if n != "jawOpen":
                more[:, 1] = np.maximum(more[:, 1], 0)
                if n in ("mouthLeft", "mouthRight", "jawLeft", "jawRight"):
                    more[:, 0] *= 0.45  # there is room beside it, and the teeth do not go along
                more[:, 2] = 0  # lips or a jaw that come forward leave the tongue behind the teeth
            rides[n] = base.get(n, still) * (1 - hold) + hold * more
        self.rides, self.rest, self.out = rides, rest, out

        mouth = Mouth(self.parts)
        t = mouth.verts[mouth.skin]
        lips = mouth.skin[(np.abs(t[:, :, 0] - middle).min(1) < 1.1 * wide) & (np.abs(t[:, :, 1] - line[:, 1].mean()).min(1) < 14 * k) & (t[:, :, 2].max(1) > start - 4 * k)]
        # it comes over the front teeth; the back ones stand beside it
        above, below = (t[mouth.verts[t][:, :, 2].min(1) > mouth.verts[t][:, :, 2].max() - 9 * k] if len(t) else t for t in (mouth.upper, mouth.lower))
        mouth.keep(np.concatenate([lips, above, below]))
        lips, above, below = (mouth.now[t] for t in (lips, above, below))
        seen, tips = {}, {id(t): np.unique(t) for t in (above, below)}
        mine = triangles(home.faces)
        number = np.full(len(home.verts), -1)
        number[self.index] = np.arange(len(self.index))
        mine = number[mine[(number[mine] >= 0).all(1)]]
        side_low, side_up = np.nonzero(under[: self.around])[0], np.nonzero(~under[: self.around])[0]
        around = lambda n: (np.concatenate([np.repeat(np.tile(np.arange(count - 1), len(STEPS)), n), np.full(n, count - 1)]), np.concatenate([np.repeat(np.concatenate([np.arange(count - 1) + (u > 0) for u in STEPS]), n), np.full(n, count - 1)]))  # noqa: E731

        def scene(pose):
            key = tuple(sorted(pose.items()))
            if key not in seen:
                a, b = (skin.verts[i] + sum((w * lip.moved(n, up) for n, w in pose.items()), 0) for i, up in ((lip.low, False), (lip.up, True)))
                seen[key] = mouth.at(pose), a[np.argsort(a[:, 0])], b[np.argsort(b[:, 0])]
            return seen[key]

        def missing(pose, up=False, teeth=True, soft=0.0):
            """How far each row lies too low (or, `up`, too high) for the lips and teeth in this pose.
            `soft`: how far teeth may press into it."""
            q, a, b = scene(pose)
            first, second = around(len(side_up if up else side_low))
            rings = self.place(pose)[: count * self.around].reshape(count, self.around, 3)[:, side_up if up else side_low]
            # looked at between its rows too, or a thin line on a lip would slip through
            p = np.concatenate([rings[:-1] * (1 - u) + rings[1:] * u for u in STEPS] + [rings[-1:]]).reshape(-1, 3)
            between = 0.5 * (np.interp(p[:, 0], a[:, 0], a[:, 1]) + np.interp(p[:, 0], b[:, 0], b[:, 1]))
            need = np.full(count, -np.inf)
            # the lips' surfaces sort themselves by the line between them; the teeth by the jaw they are in
            for tris, sort in ((lips, True), (above if up else below, False))[: 2 if teeth else 1]:
                i, y = pierce(p, q, tris, 1)
                if sort:
                    ok = y > between[i] if up else y < between[i]
                    i, y = i[ok], y[ok]
                far = (p[i, 1] - y + 0.4 * self.clear if up else y + self.clear - p[i, 1]) - (0 if sort else soft)
                np.maximum.at(need, first[i], far)
                np.maximum.at(need, second[i], far)
            # a lip can be a sheet that ends in an edge, which no line up or down would meet: ask that edge what is over or under it
            # the same goes for the points of teeth
            edge = np.concatenate([b if up else a, q[tips[id(above if up else below)]]]) if teeth else b if up else a
            i, y = pierce(edge, self.place(pose), mine, 1)
            if len(i):
                reach_ = np.full(len(edge), -np.inf)
                np.maximum.at(reach_, i, (y - edge[i, 1] + 0.4 * self.clear if up else edge[i, 1] + self.clear - y) - np.where(i < len(a), 0, soft))
                on = np.isfinite(reach_)
                far = np.abs(self.place(pose)[: count * self.around, 2].reshape(count, -1).mean(1)[None] - edge[on, 2][:, None])
                for near in np.argsort(far, axis=1)[:, :2].T:
                    np.maximum.at(need, near, reach_[on])
            need[along < 0.4] = -np.inf
            return need

        lies = (smoothstep(0.1, 0.6, along) if lip.rooted else smoothstep(-0.4, 0.4, along))[row]  # the root sinks less
        first_rides, first_out = {n: d.copy() for n, d in rides.items()}, out.copy()
        while True:
            # with the jaw as it is: how high it goes on its way. With the jaw wide open: how far the jaw takes it down
            for _ in range(2):
                # lowered, then lifted until it just lies on what is under it
                drop = 0.8 * thick + 0.12 * opening
                out[:, 1] -= drop * lies
                need = np.max([missing({"tongueOut": f}) / f for f in (1.0, 0.75, 0.5)], axis=0)
                out[:, 1] += self._soft(np.where(np.isfinite(need), need, 0), np.isfinite(need))[row] * lies
                sink = 0.5 * thick + 0.25 * opening
                rides["jawOpen"][:, 1] -= sink * lies
                need = np.max([missing({"tongueOut": f, "jawOpen": 1.0}) / (1 + f * self.share) for f in (1.0, 0.75, 0.5)], axis=0)
                rides["jawOpen"][:, 1] += self._soft(np.where(np.isfinite(need), need, 0), np.isfinite(need))[row] * lies
            for f in (1.0, 0.75, 0.5):
                out[:, 1] += self._soft(missing({"tongueOut": f}) / f)[row]
            for shapes in TOGETHER:
                for f, j, w in ((1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.5, 0.0, 1.0), (0.5, 1.0, 1.0), (1.0, 0.0, 0.5), (1.0, 1.0, 0.5)):
                    if shapes == ("mouthClose",) and not j:
                        continue
                    need = missing({"tongueOut": f, "jawOpen": j, **{n: w for n in shapes}}) / (w * len(shapes))
                    if need.max() > 0:
                        for n in shapes:
                            rides[n][:, 1] += self._soft(need)[row]
            # is there still room under the upper lip? If not, the jaw has to open further
            tight = max(float((missing({"tongueOut": f, **{n: 1.0 for n in shapes}, **({"jawOpen": 1.0} if shapes == ("mouthClose",) else {})}, True, f == 1.0, 0.75 * SOFT * thick) / f).max()) for shapes in TOGETHER for f in (0.5, 1.0))
            if tight <= 0 or self.share >= MOST:
                break
            self._part_lips(min(MOST, self.share + max(0.02, 0.9 * tight / opening)))
            mouth.again(self.parts)
            seen.clear()
            rides.update({n: d.copy() for n, d in first_rides.items()})
            out[:] = first_out
        home.verts[self.index] = rest
        for n, d in {**rides, "tongueOut": out + self.share * rides["jawOpen"]}.items():
            home.shapes.setdefault(n, np.zeros_like(home.verts))[self.index] = d

    def place(self, pose):
        q = self.rest + pose.get("tongueOut", 0) * (self.out + self.share * self.rides["jawOpen"])
        for n, w in pose.items():
            if n in self.rides:
                q = q + w * self.rides[n]
        return q

    @staticmethod
    def _soft(need, known=None):
        """A soft line over the rows, nowhere under `need` where that is above 0. `known`: the rows that have a say; the others follow them."""
        y = np.maximum(np.where(np.isfinite(need), need, 0), 0)
        if known is not None and known.any():
            y = np.interp(np.arange(len(y)), np.nonzero(known)[0], y[known])
        line = y
        for _ in range(8):
            line = np.maximum(np.convolve(np.pad(line, 2, mode="edge"), np.array([1, 2, 3, 2, 1]) / 9, "valid"), y)
        return line

    def _gape(self, otherwise):
        """How far an open jaw parts the front teeth."""
        for p in self.parts:
            i = np.nonzero(p.names() == "lower teeth")[0]
            if len(i) and "jawOpen" in p.shapes:
                v = p.verts[i]
                front = i[v[:, 2] > v[:, 2].max() - 3 * self.k]
                return min(otherwise, float(np.linalg.norm(p.shapes["jawOpen"][front], axis=1).mean()))
        return otherwise

    def _row(self, name):
        """The front ones of a row of teeth: those the tongue comes between."""
        for p in self.parts:
            i = np.nonzero(p.names() == name)[0]
            if len(i):
                v = p.verts[i]
                return v[v[:, 2] > v[:, 2].max() - 9 * self.k]
        return np.zeros((0, 3))

    def _upper(self):
        v = self._row("upper teeth")
        return float(v[:, 1].min()) if len(v) else 1e9


def fit(parts, lip, k=1.0, around=0):
    """`around`: how many points one ring of the tongue has."""
    return Fit(parts, lip, k, around).run()
