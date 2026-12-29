"""slim_blender.py, in Blender: a body's open neck that thinning moved off the head's lies on it again, and nothing else moves."""

import sys
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).parents[1] / "py"))
import slim_blender as slim


def tube(name, radius, heights, n=32):
    """An open pipe; `radius` goes with `heights`."""
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    v = [(r * np.cos(x), r * np.sin(x), z) for r, z in zip(radius, heights) for x in a]
    f = [(k * n + j, k * n + (j + 1) % n, (k + 1) * n + (j + 1) % n, (k + 1) * n + j) for k in range(len(heights) - 1) for j in range(n)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(v, [], f)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


up = np.linspace(1.4, 1.7, 30)
low = np.linspace(0, 1.5, 60)
head = tube("face", np.full(30, 0.06), up)
body = tube("body", np.where(low < 1.4, 0.2, 0.2 - (low - 1.4) * 1.4), low)  # comes in to the head's neck at its upper edge
thin_head, thin_body = tube("face", np.full(6, 0.055), np.linspace(1.4, 1.7, 6)), tube("body", [0.2, 0.2, 0.2, 0.062], [0, 0.7, 1.4, 1.5])
thin_body["slim_way"] = "collapse"
assert len(slim.rim(body.data)) == 64, "two open ends"
was = slim.coords(thin_body.data)
slim.shut([(head, thin_head), (body, thin_body)])
now = slim.coords(thin_body.data)
away = np.hypot(now[-32:, 0], now[-32:, 1])
assert away.max() < 0.0551 and away.min() > 0.05, (away.min(), away.max())
assert np.array_equal(was[:-32], now[:-32]), "only the edge that touched moves"
print("shut: ok")
