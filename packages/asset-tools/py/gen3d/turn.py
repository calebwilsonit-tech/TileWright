"""Side views that agree with the front: the rough 3D form itself is turned, and its picture is what the painter paints over.

    python turn.py rough.glb outfolder        left-rough.png and right-rough.png

Free-hand side views never quite agree with the front one (a foot steps forward), and the 3D model then builds both: two pairs of legs."""

import sys
from pathlib import Path

import numpy as np
from PIL import Image

import gl
import raw

TURN = {"front": 0, "left": 90, "back": 180, "right": 270}


def lit(b, cam):
    """Its own colours under soft light."""
    if np.ptp(b["col"][b["mask"]]) < 0.02:
        return gl.clay(b, cam, back=(1, 1, 1))
    n = b["nrm"] * np.where((b["nrm"] * (cam["eye"] - b["pos"])).sum(-1, keepdims=True) < 0, -1, 1)
    r = cam["view"][:3, :3].T
    k = 0.55 + 0.45 * np.clip(n @ (r @ np.array([-0.25, 0.45, 0.86])), 0, 1)
    c = np.where(b["mask"][..., None], np.clip(b["col"] * k[..., None], 0, 1) ** (1 / 2.2), 1)
    return (c * 255).astype(np.uint8)


def views(path, sides, size, fill=0.94):
    v, t, c = raw.load(path, True)
    lo, hi = v.min(0), v.max(0)
    m = gl.Mesh(v, t, colour=c)
    out = {}
    for s in sides:
        distance = (hi[1] - lo[1]) / 2 / fill / np.tan(np.radians(10))
        cam = gl.camera(TURN[s], 0, (lo + hi) / 2, distance, 20.0, size[0] / size[1])
        b = m.draw(cam, (size[0] * 2, size[1] * 2))
        out[s] = Image.fromarray(lit(b, cam)).resize(size, Image.LANCZOS)
    m.free()
    return out


if __name__ == "__main__":
    for side, im in views(sys.argv[1], ("left", "right"), (1024, 1536)).items():
        im.save(Path(sys.argv[2]) / f"{side}-rough.png")
