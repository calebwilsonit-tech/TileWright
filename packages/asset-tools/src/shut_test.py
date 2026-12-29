"""slim_blender.py, in Blender: a body's open neck that thinning moved off the head's lies on it again, and nothing else moves; the head's
neck stays under it all the way to its edge; and what lay hidden is painted like the skin round it."""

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

# a collar that runs a hair outside the neck for 5 cm; thinned, the neck cuts through it here and there
collar = [(0.2, 0.0), (0.2, 1.4), *((0.0605, z) for z in np.linspace(1.44, 1.49, 20)), (0.06, 1.5)]
body, thin_body = tube("body", *zip(*collar)), tube("body", *zip(*collar))
thin_head = tube("face", np.full(16, 0.06), np.linspace(1.4, 1.7, 16))
rough = slim.coords(thin_head.data)
rough[:, :2] *= 1 + 0.05 * np.sin(np.arange(len(rough)) * 2.4)[:, None]
thin_head.data.vertices.foreach_set("co", rough.astype(np.float32).ravel())
thin_head.shape_key_add(name="Basis")
thin_head.shape_key_add(name="jawOpen").data.foreach_set("co", (rough + [0, 0, 0.01]).astype(np.float32).ravel())
slim.tucked([(head, thin_head), (body, thin_body)])
now = np.array([k.co for k in thin_head.data.shape_keys.key_blocks[0].data])
hidden, seen = (now[:, 2] > 1.45) & (now[:, 2] < 1.49), rough[:, 2] > 1.53
assert np.hypot(*rough[hidden, :2].T).max() > 0.062 and np.hypot(*now[hidden, :2].T).max() < 0.0605
assert np.array_equal(rough[seen], now[seen]), "what is seen above the edge keeps its shape"
assert np.allclose(np.array([k.co for k in thin_head.data.shape_keys.key_blocks[1].data]) - now, [0, 0, 0.01], atol=1e-5), "and it still opens its mouth"

# a strip whose two halves lie far apart in its picture, dark on both sides of the cut: each takes the colour next to it on the strip, not in the picture
me = bpy.data.meshes.new("strip")
me.from_pydata([(0, 0, 0), (1, 0, 0), (2, 0, 0), (0, 1, 0), (1, 1, 0), (2, 1, 0)], [], [(0, 1, 4, 3), (1, 2, 5, 4)])
at = {0: [(0.05, 0.05), (0.45, 0.05), (0.45, 0.95), (0.05, 0.95)], 1: [(0.95, 0.05), (0.55, 0.05), (0.55, 0.95), (0.95, 0.95)]}
me.uv_layers.new(name="UVMap").uv.foreach_set("vector", np.array([at[0], at[1]], np.float32).ravel())
paint, dark = np.zeros((128, 128, 1), np.float32), np.zeros((128, 128), bool)
paint[:, :64], paint[:, 64:], dark[:, 44:58] = 0.2, 0.8, True
paint[dark] = 0
paint[:, 71:] = 0.8  # right half: the cut is at its left, and it is not dark
out = slim.beside(me, dark, paint)[..., 0]
assert abs(out[64, 46] - 0.2) < 0.05, "deep in the left half: like the left half"
assert 0.3 < out[64, 56] < 0.7, "at the cut the right half, elsewhere in the picture, has its say"
print("shut: ok")
