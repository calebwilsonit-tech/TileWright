# SPDX-License-Identifier: GPL-3.0-or-later
"""From a measured head to any style of head.

Everything about a face that has to fit together (lids on eyes, lips on each other, teeth behind lips, all 52 shapes) is built in one
anatomical space. A style is then one smooth, one-to-one map of that space. It is applied to every part, and to where every shape
takes every vertex, so what touched still touches: a sealed lip stays sealed and a closed lid stays on its eye, whatever the style.
Close round each eye the map only scales, turns nothing and squashes nothing, so an eyeball stays a ball and can still look about."""

import numpy as np

from ..maths import smoothstep
from .sculpt import Clay

FRONT = 10.0  # the plane of the face: a bigger skull grows back from here
NECK_AXIS = -84.0


def _ease(rho, s, reach):
    """A distance `rho` scaled by `s` up to 1 and back to itself at `reach`, always growing, so space never folds."""
    reach = np.broadcast_to(reach, rho.shape)
    t = np.clip((rho - 1) / np.maximum(reach - 1, 1e-6), 0, 1)
    span = reach - 1
    start = np.minimum(s, 2.8 * np.maximum(reach - s, 1e-3) / np.maximum(span, 1e-6))
    h00, h10, h01, h11 = 2 * t**3 - 3 * t**2 + 1, t**3 - 2 * t**2 + t, -2 * t**3 + 3 * t**2, t**3 - t**2
    between = h00 * s + h10 * span * start + h01 * reach + h11 * span
    return np.where(rho <= 1, rho * s, np.where(rho >= reach, rho, between))


def _swell(p, centre, size, s, reach):
    """Scale what is within `size` of `centre` by `s`, easing out to nothing."""
    if s == 1:
        return p
    d = p - centre
    rho = np.linalg.norm(d / size, axis=-1)
    return centre + d * (_ease(rho, s, reach) / np.maximum(rho, 1e-9))[..., None]


class Style:
    """Steps that each only ever stretch or shrink along their way, so none can fold space, and neither can all of them together. Each
    step also leaves the surroundings of the eyes alone or scales them evenly, so all of them together do too."""

    def __init__(self, f, eye):
        self.f = f
        self.eye = np.asarray(eye, float)
        y = np.arange(-260.0, 200.0, 0.5)
        k = self._skull(y) * (1 + (f["faceLength"] - 1) * smoothstep(-18, -34, y) * smoothstep(-150, -122, y))
        up = np.concatenate([[0], np.cumsum((k[1:] + k[:-1]) / 4)])
        self.ys, self.yt = y, up - np.interp(0, y, up)
        z = np.arange(-260.0, 120.0, 0.5)
        k = 1 + (f["headDepth"] - 1) * smoothstep(-14, -50, z)
        deep = np.concatenate([[0], np.cumsum((k[1:] + k[:-1]) / 4)])
        self.zs, self.zt = z, deep - np.interp(0, z, deep)
        self.band = float(self._skull(0.0))  # how much the skull's growth scales the level of the eyes
        # a scaled eye grows up and back into the head from here, not out of the face
        self.hold = self._head((self.eye + (0, -8, 8.0))[None])[0]
        self.eye_scale = self.band * f["eyeScale"]

    def _skull(self, y):
        """The skull's growth by height: all of it above, half of it level with the eyes, none at the mouth."""
        return 1 + (self.f["cranium"] - 1) * (0.5 * smoothstep(-62, -18, y) + 0.5 * smoothstep(18, 62, y))

    def _head(self, p):
        """The proportions of the head, for points on its left half."""
        f = self.f
        p = _swell(p, np.array([0, -37, 16.0]), np.array([25, 19, 32.0]), f["noseScale"], 1.65)
        p = _swell(p, np.array([0, -71, 14.0]), np.array([32, 15, 30.0]), f["mouthScale"], 2.0)
        x, y, z = p[..., 0], p[..., 1], p[..., 2]
        level = smoothstep(-60, -18, y) * smoothstep(70, 20, y) * smoothstep(-90, -14, z)
        x = x + f["eyeSpacing"] * level * smoothstep(0, 14, x) * smoothstep(100, 50, x)
        skull = self._skull(y)
        low = smoothstep(-20, -95, y) * smoothstep(-170, -120, y)
        neck = smoothstep(0, -48, y + 118 - 0.45 * np.clip(-(z + 20), 0, 110))
        slim = 1 + (f["neckWidth"] - 1) * neck
        back = FRONT + (np.interp(z, self.zs, self.zt) - FRONT) * skull
        axis = FRONT + (NECK_AXIS - FRONT) * f["headDepth"]
        return np.stack([x * skull * (1 + (f["jawTaper"] - 1) * low) * slim, np.interp(y, self.ys, self.yt), axis + (back - axis) * slim], axis=-1)

    @staticmethod
    def _flip(p):
        return np.where(p[..., :1] < 0, -1.0, 1.0) * np.array([1.0, 0, 0]) + np.array([0, 1.0, 1.0])

    def eyeball(self, p):
        """The eyes themselves: moved and scaled evenly, never bent. Where the skin meets them it does exactly the same."""
        p = np.asarray(p, float)
        flip = self._flip(p)
        return (self.hold + (p * flip - self.eye - (0, -8, 8.0)) * self.eye_scale) * flip

    def __call__(self, p):
        p = np.asarray(p, float)
        if p.ndim == 1:
            return self(p[None])[0]
        flip = self._flip(p)
        d = self._head(p * flip) - self.hold
        r = np.maximum(np.linalg.norm(d, axis=-1), 1e-9)
        # room to grow: far outwards, but only up to the middle of the face on the inside
        size = 20.0 * self.band
        inner = self.hold[0] / np.maximum(-d[..., 0] / r, 1e-3)
        reach = ((3.4 * size) ** -6.0 + inner**-6.0) ** (-1 / 6)
        return (self.hold + d * (_ease(r / size, self.f["eyeScale"], reach / size) * size / r)[..., None]) * flip

    def moved(self, p, offsets, after=None):
        """What an offset becomes in the styled head. `after`: the offsets it is laid over, for a shape that corrects another."""
        base = p if after is None else p + after
        still = np.abs(offsets).max(axis=1) < 1e-6
        out = self(base + offsets) - self(base)
        out[still] = 0
        return out

    def ears(self, pos, tags, region):
        """The ears are scaled and drawn to a point on their own: they stand clear of the head, so nothing else is touched."""
        scale, point = self.f["earScale"], self.f["earPoint"]
        if scale == 1 and not point:
            return pos
        out = pos.copy()
        who = np.nonzero(region == "ear")[0]
        side = np.array([tags[i]["side"] for i in who], float)
        free = np.interp([tags[i]["ring"] for i in who], [0, 1, 2], [0.35, 0.75, 1.0])
        y0, z0, _ = Clay.PLACE
        root = np.array([70.0, y0, z0 + 8])
        q = out[who] * np.stack([side, side * 0 + 1, side * 0 + 1], axis=1)
        high = np.clip((q[:, 1] - y0) / 32, 0, 1.05)
        # a pointed ear is long at the top, not at the lobe
        grow = 1 + (scale - 1) * free * (1 - 0.5 * min(1, point / 15) * smoothstep(12, -22, q[:, 1] - y0))
        q = root + (q - root) * grow[:, None]
        t = high**2.4 * free
        q[:, 2] += (z0 - 14 - q[:, 2]) * 0.94 * high**2 * free * min(1, point / 15)
        q += np.outer(t * point, (0.22, 0.86, -0.5))
        q[:, 0] *= side
        out[who] = q
        return out
