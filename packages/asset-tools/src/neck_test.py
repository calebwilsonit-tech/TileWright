"""gen3d/neck.py on shapes with known measures: a round neck of our head over a body whose own neck is wider and stands further back."""

import sys
from pathlib import Path

import numpy as np

PY = Path(__file__).parents[1] / "py"
sys.path[:0] = [str(PY), str(PY / "gen3d")]
import neck
from face.contract import Part


def tube(radius, heights, centre, n=48):
    """Rings of quads round a middle line: `radius` and `centre` may change with the height."""
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    v = np.concatenate([np.stack([radius(y) * np.sin(a), np.full(n, y), radius(y) * np.cos(a) + centre], 1) for y in heights])
    at = np.arange(len(heights) * n).reshape(-1, n)
    f = np.stack([at[:-1], np.roll(at, -1, 1)[:-1], np.roll(at, -1, 1)[1:], at[1:]], -1).reshape(-1, 4)
    return v, [q for q in f]


hv, hf = tube(lambda y: 60.0, np.arange(-60, -221, -20.0), -90.0, 40)
bv, bf = tube(lambda y: 66.0 + max(0, -150 - y) * 1.2, np.arange(-100, -300, -5.0), -98.0)
fine = np.concatenate([bv + (0, d, 0) for d in np.arange(0, 5, 0.5)])  # as dense as a scan

# bare all round: joined low down, and the body comes forward by what it stood behind
mid, high, forward = neck.line(fine, np.ones(len(fine), bool), hv, hf)
assert np.allclose(mid, (0, -90), atol=1.5), mid
assert abs(forward - 8) < 2, forward
assert np.allclose(high, neck.LOW, atol=1), high
# a shirt that comes up higher behind: joined above it there
shirt = (fine[:, 1] < -138) & (fine[:, 2] < -100)
_, over, _ = neck.line(fine, ~shirt, hv, hf)
assert over[np.abs(neck.ROUND) > 2.6].min() > -138 and over[np.abs(neck.ROUND) < 0.6].max() < -150, over
# a collar: nothing to join
assert neck.line(fine, fine[:, 1] > -112, hv, hf) is None

face = Part("face", hv.copy(), hf, [np.zeros((4, 2))] * len(hf), "skin")
face.weights = {"neck": np.ones(len(hv)), "head": np.zeros(len(hv))}
face.shapes = {"jawOpen": np.tile([0.0, -3.0, 0.0], (len(hv), 1))}
body = bv + (0, 0, forward)
held = {"neck": np.zeros(len(body)), "chest": np.ones(len(body))}
v, f, tex, w, ring = neck.joined(face, body, bf, [np.zeros((4, 2))] * len(bf), held, mid, high)
assert len(face.verts) == len(hv)  # the 52 shapes and the sliders count on it
edges = {(int(q[i]), int(q[(i + 1) % len(q)])) for q in f for i in range(len(q))}
rim = {i for a, b in edges if (b, a) not in edges for i in (a, b) if v[a][1] > -200}
assert rim == set(ring.tolist()), "the opening is one clean ring"
away = np.linalg.norm(neck.on_surface(v[ring], hv, neck.dense(hv, hf)[1])[0] - v[ring], axis=1)
assert away.max() < 0.2, away.max()
near = (v[:, 1] < -158) & (v[:, 1] > -190)
assert (np.hypot(v[near, 0], v[near, 2] + 90) > 59.8).all()  # the head's neck never shows through the body
assert np.allclose(w["neck"][ring], 1, atol=1e-3) and w["neck"][v[:, 1] < -260].max() < 1e-6
assert np.abs(face.shapes["jawOpen"][hv[:, 1] < -158]).max() < 1e-9 and np.abs(face.shapes["jawOpen"][hv[:, 1] > -130]).min(0)[1] == 3

# a creature's chest: a small steep bump, with triangles far finer than those round it, goes; the broad curve under it stays
g = np.unique(np.concatenate([np.arange(-100, 101, 5.0), np.arange(-8, 9, 1.0)]))
x, y = [q.ravel() for q in np.meshgrid(g, g)]
curve = -(x**2 + y**2) / 800
skin = np.stack([x, y, curve + 6 * np.exp(-(x**2 + y**2) / 20)], 1)
at, n = np.arange(len(g) ** 2).reshape(len(g), -1), len(g)
quads = np.stack([at[:-1, :-1], at[:-1, 1:], at[1:, 1:], at[1:, :-1]], -1).reshape(-1, 4)
was = skin.copy()
neck.levelled(skin, np.concatenate([quads[:, :3], quads[:, [0, 2, 3]]]), (np.hypot(x, y) < 60).astype(float))
assert np.ptp((skin[:, 2] - curve)[np.hypot(x, y) < 20]) < 1, np.ptp((skin[:, 2] - curve)[np.hypot(x, y) < 20])
assert np.abs(skin[:, 2] - curve).max() < 3 and np.array_equal(skin[np.hypot(x, y) >= 60], was[np.hypot(x, y) >= 60])

# a man's chest with a lump as wide as a thumb on each side, each painted dark, over a fold that stands out more: the lumps go, small flat ones are painted there
g, h = np.arange(-200, 201, 4.0), np.arange(-700, -199, 4.0)
x, y = [q.ravel() for q in np.meshgrid(g, h)]
sheet = -(x**2) / 900
lumps = [np.hypot(x - s * 130, y + 370) for s in (1, -1)]
chest = np.stack([x, y, sheet + 12 * np.exp(-(((y + 440) / 9) ** 2)) + sum(9 * np.exp(-((d / 9) ** 2)) for d in lumps)], 1)
at, n = np.arange(len(x)).reshape(len(h), -1), len(g)
quads = np.stack([at[:-1, :-1], at[:-1, 1:], at[1:, 1:], at[1:, :-1]], -1).reshape(-1, 4)
flat = np.concatenate([quads[:, :3], quads[:, [0, 2, 3]]])
uv = np.stack([(x + 210) / 520, (y + 710) / 520], 1)
bones = {"hips": (0, -760, -160), "chest": (0, -500, -140), "leftUpperArm": (200, -260, -160), "rightUpperArm": (-200, -260, -160)}
paint = np.full((len(x), 3), 0.5)
paint[np.minimum(*lumps) < 12] = 0.15
spots = neck.nipples(chest, flat, np.zeros(len(x)), {k: np.array(q, float) for k, q in bones.items()}, chest.copy(), paint)
assert len(spots) == 2
for (place, _), side, d in zip(spots, (1, -1), lumps):
    assert np.hypot(place[0] - side * 130, place[1] + 370) < 6, place
    assert np.abs(chest[d < 12, 2] - sheet[d < 12]).max() < 1.5, np.abs(chest[d < 12, 2] - sheet[d < 12]).max()
one = Part("body", chest, flat, [uv[t] for t in flat], "body")
pics = {"colour": np.full((1024, 1024, 3), 0.7, np.float32), "normal": np.full((1024, 1024, 3), (0.5, 0.5, 1), np.float32)}
neck.marked(pics, one, spots, np.ones((1024, 1024), bool))
dark = (pics["colour"][..., 1] < 0.66).sum() * (520 / 1024) ** 2 / 2  # square millimetres, each
assert 150 < dark < 550, dark
print("neck: ok")
