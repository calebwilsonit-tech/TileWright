# SPDX-License-Identifier: GPL-3.0-or-later
"""The 52 face shapes, read as what a face is doing. A style asks simple questions (how far is this lid shut? where are the lips?) and
answers them in its own way; it never needs to deal with the 52 names. Asked with one shape at a time, it gives that shape's geometry."""

import numpy as np


class Pose:
    def __init__(self, weights=None):
        self.w = weights or {}

    def __call__(self, name, side=None):
        """The weight of a shape; `side` 1 is the character's left, -1 the right."""
        return self.w.get(name if side is None else f"{name}{'Left' if side > 0 else 'Right'}", 0.0)

    # --- eyes
    def lids(self, side):
        """(upper, lower): 0 at rest, 1 shut (both lids then meet on one line), below 0 open wider than at rest."""
        g = lambda n: self(n, side)  # noqa: E731
        upper = g("eyeBlink") + 0.25 * g("eyeSquint") - 0.35 * g("eyeWide") + 0.35 * g("eyeLookDown") - 0.18 * g("eyeLookUp") + 0.10 * g("browDown")
        lower = g("eyeBlink") + 0.55 * g("eyeSquint") - 0.25 * g("eyeWide") - 0.15 * g("eyeLookDown") + 0.15 * g("eyeLookUp") + 0.35 * g("cheekSquint") + 0.12 * g("mouthSmile")
        return min(upper, 1.0), min(lower, 1.0)

    def gaze(self, side):
        """(towards the character's left, up), each -1..1."""
        out = self("eyeLookOut", side) - self("eyeLookIn", side)
        return out * side, self("eyeLookUp", side) - self("eyeLookDown", side)

    def brow(self, side):
        """(inner end, outer end, drawn together): heights -1..1, and 0..1."""
        g = lambda n: self(n, side)  # noqa: E731
        return self("browInnerUp") - g("browDown") - 0.3 * g("noseSneer"), g("browOuterUp") - 0.55 * g("browDown") + 0.25 * self("browInnerUp"), g("browDown") + 0.3 * g("noseSneer")

    # --- jaw, cheeks, nose, tongue
    @property
    def jaw(self):
        """How far the jaw is open, 0..1."""
        return self("jawOpen")

    @property
    def jaw_shift(self):
        """(sideways, forwards), each -1..1."""
        return self("jawLeft") - self("jawRight"), self("jawForward")

    def cheek(self, side):
        """(raised, blown up), each 0..1."""
        return self("cheekSquint", side) + 0.7 * self("mouthSmile", side), self("cheekPuff")

    def sneer(self, side):
        return self("noseSneer", side)

    @property
    def tongue(self):
        return self("tongueOut")

    # --- mouth
    def lips(self, s, opening=1.0):
        """The mouth's line at places `s` (-1 its right corner, 1 its left), as offsets in half mouth widths from the closed mouth at rest:
        (sideways, upper lip up, lower lip up, forwards). `opening`: how far the open jaw parts the lips. Where the upper and lower
        offsets are equal the lips touch: that is so at rest, and with mouthClose laid over jawOpen."""
        s = np.asarray(s, float)
        a = np.abs(s)
        arch = np.sqrt(np.clip(1 - a**2.6, 0, 1))  # 1 in the middle of an opening, 0 at its corners
        left = np.clip(0.5 + 0.9 * s, 0, 1)  # how much each place belongs to the left side
        half = {1: left, -1: 1 - left}
        g = self
        x = s * (-0.42 * g("mouthPucker") - 0.30 * g("mouthFunnel") - 0.07 * g("jawOpen"))
        x = x + 0.30 * (g("mouthLeft") - g("mouthRight")) + 0.24 * g.jaw_shift[0] * (0.4 + 0.6 * arch)
        z = 0.34 * g("mouthPucker") + 0.28 * g("mouthFunnel") + 0.10 * g("mouthShrugLower") + 0.18 * g.jaw_shift[1] - 0.10 * (g("mouthRollLower") + g("mouthRollUpper")) + 0.05 * g("cheekPuff")
        z = z * np.ones_like(s)
        both = 0.07 * g("mouthShrugUpper") * arch + 0.12 * g("mouthShrugLower") * arch  # moves both lips
        up, low = 0.13 * g("mouthFunnel") * arch, -0.17 * g("mouthFunnel") * arch
        up = up - 0.05 * g("mouthRollUpper") * arch
        low = low - 0.05 * g("mouthRollUpper") * arch + 0.05 * g("mouthRollLower") * arch
        up = up + 0.05 * g("mouthRollLower") * arch
        for side, name in ((1, "Left"), (-1, "Right")):
            at = np.clip(side * s, 0, 1)
            corner = at**1.8
            q = half[side]
            x = x + side * corner * (0.15 * g("mouthSmile" + name) + 0.20 * g("mouthStretch" + name) + 0.10 * g("mouthDimple" + name) - 0.03 * g("mouthFrown" + name) + 0.03 * g("mouthPress" + name))
            both = both + corner * (0.30 * g("mouthSmile" + name) - 0.32 * g("mouthFrown" + name) - 0.07 * g("mouthStretch" + name) + 0.05 * g("mouthDimple" + name) + 0.04 * g("mouthPress" + name))
            both = both + (0.05 * g("mouthLeft" if side > 0 else "mouthRight")) * corner
            hump = q * arch
            up = up + hump * (0.20 * g("mouthUpperUp" + name) + 0.09 * g("noseSneer" + name))
            low = low - hump * 0.24 * g("mouthLowerDown" + name)
        gap = opening * g("jawOpen")
        drop = 0.42 * gap  # the corners go down with the jaw, half way
        up = up + 0.06 * gap * arch - drop * (1 - arch)
        low = low - gap * arch - drop * (1 - arch)
        # mouthClose brings both lips to one line between them, by as much as the jaw has parted them
        shut = opening * g("mouthClose")
        up = up - shut * 0.48 * arch
        low = low + shut * 0.58 * arch
        return x, up + both, low + both, z

    def lip_bulk(self):
        """(upper, lower): how thick the lips look, 1 at rest: rolled in and pressed they are thin, puckered they are full."""
        press = 0.5 * (self("mouthPressLeft") + self("mouthPressRight"))
        more = 0.25 * self("mouthPucker") + 0.1 * self("mouthFunnel")
        return max(0.05, 1 - 0.85 * self("mouthRollUpper") - 0.45 * press + more), max(0.05, 1 - 0.85 * self("mouthRollLower") - 0.45 * press + more)
