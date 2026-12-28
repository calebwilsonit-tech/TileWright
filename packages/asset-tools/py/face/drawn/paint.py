# SPDX-License-Identifier: GPL-3.0-or-later
"""Colour and surface: what each material of a drawn character looks like, the marks on its skin, and the painted passes of its style."""

import math

import numpy as np

from .. import kit
from ..contract import Look
from ..maths import _hash, bell, cells, fbm, smoothstep, to_polyline

BARE = {"ink", "eye", "eyeWhite", "teeth", "lips"}  # surfaces the passes leave alone


def bump(model, b):
    """A place in the skin that stands out or sinks in, as a function of (x, y) in mm."""
    k, out, hard = model.k, b.get("out", 3.0) * model.k, b.get("hard") or 0.0

    def profile(r):
        return (1 - hard) * np.exp(-1.6 * r**2) + hard * smoothstep(1.0, 0.72 + 0.1 * (1 - hard), r)

    if b.get("path") is not None:
        lines = [model.mm(b["path"][:, :2])]
        wide = (b.get("wide") or 5.0) * k
        if b.get("mirror", np.abs(b["path"][:, 0]).min() > 0.5):
            lines.append(lines[0] * (-1, 1))

        def ridge(p):
            h = 0
            for line in lines:
                far, at = to_polyline(p, line)
                h = np.maximum(h, profile(far / (wide / 2)) * np.minimum(1, 0.25 + 3 * np.minimum(at, 1 - at)))
            return out * h

        return ridge
    at, size = model.mm(b["at"]), np.asarray(b.get("size", (8, 8)), float) * k
    a = math.radians(b.get("turn") or 0)
    spots = [(at, a)]
    if b.get("mirror", abs(b["at"][0]) > 0.5):
        spots.append((at * (-1, 1), -a))

    def swelling(p):
        h = 0
        for c, t in spots:
            d = p - c
            x, y = d[:, 0] * math.cos(t) + d[:, 1] * math.sin(t), d[:, 1] * math.cos(t) - d[:, 0] * math.sin(t)
            h = h + profile(np.hypot(x / size[0], y / size[1]))
        return out * h

    return swelling


def tiled(uv, freq, seed):
    """Smooth noise in -1..1 on a picture whose edges fit each other."""
    freq = max(1, int(round(freq)))
    p = uv * freq
    c = np.floor(p).astype(np.int64)
    f = p - c
    f = f * f * (3 - 2 * f)
    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1])
            out = out + w * _hash((c[:, 0] + dx) % freq, (c[:, 1] + dy) % freq, 0 * c[:, 0], seed)
    return out * 2 - 1


class Ground:
    """Where a picture's pixels are: in hundredths of the head on the skin, or on a repeating square on everything else."""

    def __init__(self, points=None, uv=None):
        self.p, self.uv = points, uv

    def noise(self, size, seed, octaves=3, stretch=None):
        """Noise with features about `size` hundredths of the head big."""
        if self.p is not None:
            q = self.p / size
            if stretch is not None:
                q = stretch(q)
            return fbm(q, seed, octaves)
        out, total = 0, 0
        for k in range(octaves):
            uv = self.uv if stretch is None else self.uv * (1, 6)
            out = out + tiled(uv % 1, 60 / size * 2**k, seed + k) * 0.5**k
            total += 0.5**k
        return out / total

    def down(self):
        """0 at the top to 1 at the bottom."""
        return 1 - np.clip(self.p[:, 1] / 100, 0, 1) if self.p is not None else 1 - self.uv[:, 1]

    def shaded(self):
        """1 where a drawing would be darkest: below, and at the sides."""
        if self.p is None:
            return smoothstep(0.35, 1.0, self.down())
        side = np.abs(self.p[:, 0]) / max(np.abs(self.p[:, 0]).max(), 1e-6)
        return np.clip(smoothstep(0.45, 1.0, side) * 0.9 + smoothstep(0.55, 1.0, self.down()) * 0.8, 0, 1)


def lay(colour, spec, ground, palette, strength, seed):
    """One painted pass on top of `colour` (n, 3), linear."""
    kind, size, amount = spec.get("kind") or "wash", spec.get("size") or 10.0, (0.3 if spec.get("amount") is None else spec["amount"]) * strength
    turn = math.radians(45 if spec.get("turn") is None else spec["turn"])
    ink = palette(spec["colour"], "passes") if spec.get("colour") else None

    def darken(cover, much=0.75):
        cover = np.clip(cover * amount, 0, 1)[:, None]
        return colour * (1 - cover) + (ink if ink is not None else colour * (1 - much)) * cover

    def shift(n):
        """Lighter where n > 0, darker (or towards the colour) where it is below."""
        n = np.clip(n * amount, -1, 1)[:, None]
        low = (ink if ink is not None else colour * 0.45)
        return np.where(n < 0, colour + (low - colour) * -n, colour * (1 + 0.5 * n) + 0.012 * n)

    along = np.array([math.cos(turn), math.sin(turn)])
    flat = ground.p[:, :2] if ground.p is not None else (ground.uv * 60)
    a, b = flat @ along, flat @ np.array([-along[1], along[0]])
    if kind == "wash":
        n = ground.noise(size * 1.6, seed, 3)
        pools = 1 - smoothstep(0.0, 0.09, np.abs(ground.noise(size * 1.6, seed + 9, 2)))  # paint gathers at the edge of a wet patch
        return shift(n * 1.5 - pools * 0.35)
    if kind == "grain":
        return shift(ground.noise(max(size * 0.1, 0.6), seed, 2) * 0.9)
    if kind == "brush":
        if ground.p is not None:
            streak = fbm(np.stack([a / (size * 1.8), b / (size * 0.16), ground.p[:, 2] / size], axis=1), seed, 3)
        else:
            streak = ground.noise(size, seed, 3, stretch=True)
        return shift(streak * 1.6)
    if kind == "hatch":
        gap = max(size * 0.25, 0.8)
        wave = np.abs(((b + 0.6 * ground.noise(18, seed, 2)) / gap) % 1 - 0.5) * 2
        line = smoothstep(0.62, 0.86, wave)
        return darken(line * smoothstep(0.25, 0.6, ground.shaded() + 0.25 * ground.noise(14, seed + 3, 2)), 0.85)
    if kind == "speckle":
        q = ground.p / size if ground.p is not None else np.column_stack([ground.uv * 60 / size, 0 * ground.uv[:, 0]])
        near, _ = cells(q, seed)
        return darken(smoothstep(0.24, 0.17, near))
    if kind == "gradient":
        return darken(smoothstep(0.15, 1.0, ground.down()), 0.5)
    if kind == "grime":
        return darken(np.clip(ground.shaded() * (0.8 + 0.7 * ground.noise(size, seed, 4)) + 0.25 * smoothstep(0.1, 0.5, ground.noise(size * 0.7, seed + 5, 3)), 0, 1), 0.8)
    if kind in ("cracks", "mottle"):
        q = ground.p / size if ground.p is not None else np.column_stack([ground.uv * 60 / size, 0 * ground.uv[:, 0]])
        q = q + 0.25 * np.column_stack([ground.noise(size, seed + i, 2) for i in range(3)])
        one, two = cells(q, seed)
        if kind == "cracks":
            return darken(smoothstep(0.09, 0.02, two - one) * smoothstep(-0.1, 0.25, ground.noise(size * 3, seed + 7, 2)), 0.85)
        return shift(np.sign(ground.noise(size * 1.3, seed, 1)) * 0.6)
    raise SystemExit(f"There is no pass called {kind!r}.")


def picture(linear):
    c = np.clip(linear, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055).astype(np.float32)


class Materials:
    def __init__(self, model):
        self.model, self.sheet, self.asked = model, model.s, {}
        self.passes = [p for p in model.s.get("passes") or [] if (p.get("amount") is None or p["amount"] > 0) and model.s["adjust"]["texture"] > 0]

    def key(self, colour, to=None, surface=None, skin=False, line=True):
        """The name of the material for this colour, on this kind of thing."""
        self.sheet["colour"](colour)  # refuses one that is not there
        name = "skin" if skin else colour if surface is None or surface == colour else f"{surface} {colour}"
        name += (f" to {to}" if to else "") + ("" if line or surface in BARE else " plain")
        self.asked[(name, colour, to, surface, skin, line)] = True
        return (name, colour, to, surface, skin, line)

    def _spec(self, colour, surface):
        s = self.sheet
        out = {k: v for k, v in (s.get("shading") or {}).items() if v is not None}
        for k in (colour, surface):
            out.update({a: b for a, b in ((s.get("surfaces") or {}).get(k) or {}).items() if b is not None})
        return out

    def looks(self):
        s, m = self.sheet, self.model
        pen, thin = s.get("line") or {}, s["adjust"]["lineWidth"]
        out = {}
        for i, key in enumerate(self.asked):
            name, colour, to, surface, skin, line = key
            v = self._spec(colour, surface)
            kind = {"flat": "unlit"}.get(v.get("kind", "pbr"), v.get("kind", "pbr"))
            base = s["colour"](colour)
            wide = (pen.get("width") or 0) * m.k * thin if line and v.get("line", True) and surface not in BARE else 0.0
            pictures = {}
            passes = [] if surface in BARE or colour in BARE else [p for p in self.passes if not p.get("on") or colour in p["on"]]
            if skin and (passes or s.get("marks") or to):
                pictures["colour"] = self._skin(base, passes)
            elif to or passes:
                pictures["colour"] = self._plain(base, to, passes, i)
            shade = v.get("shade")
            out[key] = Look(
                (1, 1, 1) if pictures else base, kind, rough=v.get("rough", 0.7), coat=v.get("coat", 0.0), outline=wide,
                ink=s["colour"](pen.get("colour") or "ink"), bands=int(v.get("bands", 2)), shade=s["colour"](shade) if shade else (0.55, 0.52, 0.66),
                glow=v.get("glow", 0.0), subsurface=0.0 if surface in ("eye", "ink") else v.get("soft", 0.0), metal=v.get("metal", 0.0), pictures=pictures or None, name=name, two_sided=surface in ("eye",),
            )
        return out

    def _plain(self, base, to, passes, seed):
        n = 256 if passes else 64
        t = (np.arange(n) + 0.5) / n
        x, y = np.meshgrid(t, t)
        uv = np.stack([x.ravel(), y.ravel()], axis=1)
        c = np.tile(base, (n * n, 1))
        if to:
            w = smoothstep(0.08, 0.92, 1 - uv[:, 1])[:, None]
            c = c * (1 - w) + self.sheet["colour"](to) * w
        ground = Ground(uv=uv)
        for j, p in enumerate(passes):
            c = lay(c, p, ground, self.sheet["colour"], self.sheet["adjust"]["texture"], 11 + 7 * j + seed)
        return picture(c).reshape(n, n, 3)

    def _skin(self, base, passes):
        m, n = self.model, self.model.size
        t = (np.arange(n) + 0.5) / n
        u, v = np.meshgrid(t * 2 - 1, 1 - t)
        # worked out on a coarse net and filled in between: the form is smooth
        g = max(64, n // 8)
        gu, gv = np.meshgrid(np.linspace(-1, 1, g + 1), np.linspace(0, 1, g + 1))
        net = m.units(m.form.at(gu, gv))
        i, j = np.minimum((u + 1) / 2 * g, g - 1e-6), np.minimum(v * g, g - 1e-6)
        a, b = i.astype(int), j.astype(int)
        fa, fb = (i - a)[..., None], (j - b)[..., None]
        p = (net[b, a] * (1 - fa) + net[b, a + 1] * fa) * (1 - fb) + (net[b + 1, a] * (1 - fa) + net[b + 1, a + 1] * fa) * fb
        front = (np.abs(u) < 0.52).ravel()
        p = p.reshape(-1, 3)
        c = np.tile(base, (n * n, 1))
        ground = Ground(points=p)
        strength = self.sheet["adjust"]["texture"]
        for j, q in enumerate(passes):
            c = lay(c, q, ground, self.sheet["colour"], strength, 11 + 7 * j)
        for k, mark in enumerate(self.sheet.get("marks") or []):
            cover = np.zeros(len(p))
            cover[front] = self._mark(mark, p[front, :2], k)
            cover = (cover * (1.0 if mark.get("strength") is None else mark["strength"]))[:, None]
            c = c * (1 - cover) + self.sheet["colour"](mark.get("colour"), "marks") * cover
        return picture(c).reshape(n, n, 3)

    def _mark(self, mark, p, i):
        soft = mark.get("soft") or 0.3
        lines, closed = [], True
        if mark.get("path") is not None:
            closed = False
            lines = [mark["path"][:, :2]]
        elif mark.get("outline") is not None:
            q, unit = mark["outline"]
            lines = [q * mark.get("size", np.ones(2) * 5) + mark["at"] if unit else q]
        elif mark.get("at") is not None:
            lines = [kit.np.asarray(_circle()) * mark.get("size", np.ones(2) * 5) + mark["at"]]
        else:
            raise SystemExit("A mark needs an outline, a path, or at and size.")
        if mark.get("mirror", abs(lines[0][:, 0].mean()) > 1.0 and (lines[0][:, 0].min() > 0 or lines[0][:, 0].max() < 0)):
            lines.append(lines[0] * (-1, 1))
        out = np.zeros(len(p))
        for line in lines:
            lo, hi = line.min(0) - soft * 2 - (mark.get("wide") or 0), line.max(0) + soft * 2 + (mark.get("wide") or 0)
            who = np.nonzero(((p > lo) & (p < hi)).all(1))[0]
            if not len(who):
                continue
            q = p[who]
            far, at = to_polyline(q, np.vstack([line, line[:1]]) if closed else line)
            if closed:
                far = np.where(np.concatenate([kit.inside(c, line) for c in np.array_split(q, max(1, len(q) // 20000))]), -far, far)
                w = smoothstep(soft, -soft, far)
            else:
                wide = (mark.get("wide") or 1.5) / 2 * (0.35 + 0.65 * np.sqrt(np.clip(4 * at * (1 - at), 0, 1)))
                w = smoothstep(wide + soft, np.maximum(wide - soft, 0), far)
            out[who] = np.maximum(out[who], w)
        return out


def _circle(n=40):
    a = np.arange(n) / n * 2 * math.pi
    return np.stack([np.cos(a), np.sin(a)], axis=1)
