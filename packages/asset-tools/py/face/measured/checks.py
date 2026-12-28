# SPDX-License-Identifier: GPL-3.0-or-later
"""What must be true of every head the recipe makes, measured on the finished one. A head that breaks one says so in its report."""

import numpy as np

from ..maths import triangles, vertex_normals
from ..contract import ARKIT


def _gap(p, who, s, top, groups):
    """The widest distance between two facing edges, read at the same places along them."""
    widest = 0.0
    for g in groups:
        up, low = np.nonzero(who & g & top)[0], np.nonzero(who & g & ~top)[0]
        up, low = up[np.argsort(s[up])], low[np.argsort(s[low])]
        at = np.linspace(max(s[up[0]], s[low[0]]) + 0.02, min(s[up[-1]], s[low[-1]]) - 0.02, 60)
        a, b = (np.stack([np.interp(at, s[i], p[i][:, k]) for k in range(3)], axis=1) for i in (up, low))
        widest = max(widest, float(np.linalg.norm(a - b, axis=1).max()))
    return widest


def measure(head, eyes, parts, tags, region):
    """`head`: the styled skin. `eyes`: {side: (centre, scale)}. Distances in mm."""
    tris, p, shapes = triangles(head.faces), head.verts, head.shapes
    get = lambda key, d=0.0: np.array([float(t.get(key, d)) for t in tags])  # noqa: E731
    s, ring, side, t, top = get("s"), get("ring"), get("side"), get("t"), np.array([bool(t.get("top")) for t in tags])
    lid = region == "lid"
    flat = np.isin(region[tris], ("skin", "muzzle", "lid")).all(1) & ~(lid & (ring > 9))[tris].any(1)  # not the ears and the rims, which do turn over

    def folded(q):
        a, b, c = q[tris[:, 0]], q[tris[:, 1]], q[tris[:, 2]]
        n = np.cross(b - a, c - a)
        return int((((n * vertex_normals(q, tris)[tris].sum(1)).sum(1) < 0) & flat).sum())

    def clear(q):
        """The nearest any lid edge or lid skin comes to the middle of its eye, against the eyeball's radius."""
        out = []
        for k, (centre, scale) in eyes.items():
            who = lid & (side == k) & ((ring == 9) | (ring == 10) | (ring == 11)) & (s > 0.15) & (s < 0.85)
            out.append(float(np.linalg.norm(q[who] - centre, axis=1).min() / (12.0 * scale)))
        return min(out)

    blink = p + shapes["eyeBlinkLeft"] + shapes["eyeBlinkRight"]
    opened = p + shapes["jawOpen"]
    line = (region == "lip") & (ring == 6)
    found = {n for q in parts for n, d in q.shapes.items() if np.abs(d).max() > 0.05}
    worst = {n: folded(p + d) for n, d in shapes.items()}
    out = {
        "shapes": len(found), "missingShapes": sorted(set(ARKIT) - found), "finite": bool(all(np.isfinite(q.verts).all() and all(np.isfinite(d).all() for d in q.shapes.values()) for q in parts)),
        "lipGapAtRest": _gap(p, line, s, top, [np.ones(len(p), bool)]), "lipGapClosedOverOpenJaw": _gap(opened + shapes["mouthClose"], line, s, top, [np.ones(len(p), bool)]),
        "mouthOpening": _gap(opened, line, s, top, [np.ones(len(p), bool)]),
        "lidGapClosed": _gap(blink, lid & (ring == 10), s, top, [side == 1, side == -1]), "lidGapOpen": _gap(p, lid & (ring == 10), s, top, [side == 1, side == -1]),
        "lidOnEyeAtRest": clear(p), "lidOnEyeClosed": clear(blink), "foldedAtRest": folded(p), "foldedWorst": max(worst.items(), key=lambda kv: kv[1]),
    }
    wrong = []
    if out["missingShapes"]:
        wrong.append("face shapes are missing: " + ", ".join(out["missingShapes"]))
    if not out["finite"]:
        wrong.append("some positions are not numbers")
    if out["lipGapAtRest"] > 0.3 or out["lipGapClosedOverOpenJaw"] > 1.2:
        wrong.append("the lips do not seal")
    if out["lidGapClosed"] > 0.6 * max(scale for _, scale in eyes.values()):
        wrong.append("the lids do not close")
    if min(out["lidOnEyeAtRest"], out["lidOnEyeClosed"]) < 0.995:
        wrong.append("a lid goes into its eye")
    if out["foldedAtRest"] > 0.002 * len(tris):
        wrong.append("the skin folds over itself")
    out["wrong"] = wrong
    return {k: round(v, 3) if isinstance(v, float) else v for k, v in out.items()}
