"""gen3d/wear.py on a plain figure of tubes: the underwear painted on it is ragged and different left and right, the lines found are neither."""

import sys
from pathlib import Path

import numpy as np

PY = Path(__file__).parents[1] / "py"
sys.path[:0] = [str(PY), str(PY / "gen3d")]
from wear import Wear, arms

rng = np.random.default_rng(4)
bones = {"hips": (0, 900, 0), "spine": (0, 1000, 0), "chest": (0, 1130, 0)}
for side, s in (("left", 1), ("right", -1)):
    bones |= {side + "UpperArm": (s * 180, 1340, 0), side + "LowerArm": (s * 230, 1070, 0), side + "Hand": (s * 280, 820, 0)}
bones = {k: np.array(v, float) for k, v in bones.items()}


def tube(a, b, wide, deep, n):
    """Places all over a tube from `a` to `b`, and which way each faces."""
    t, w = rng.uniform(0, 1, n), rng.uniform(-np.pi, np.pi, n)
    out = np.stack([wide * np.sin(w), np.zeros(n), deep * np.cos(w)], 1)
    normal = np.stack([np.sin(w) / wide, np.zeros(n), np.cos(w) / deep], 1)
    return np.array(a, float) + t[:, None] * np.subtract(b, a) + out, normal / np.linalg.norm(normal, axis=1, keepdims=True)


torso = tube((0, 800, 0), (0, 1420, 0), 150, 100, 60000)
legs = [tube((s * 85, 800, 0), (s * 85, 100, 0), 75, 75, 30000) for s in (1, -1)]
limbs = [tube(bones[side + "UpperArm"], bones[side + "LowerArm"], 42, 42, 12000) for side in ("left", "right")]
p, n = (np.concatenate(x) for x in zip(torso, *legs, *limbs))
is_limb = np.arange(len(p)) >= len(p) - 24000

arm = arms(p, n, bones)
assert arm[is_limb].mean() > 0.97, arm[is_limb].mean()
assert arm[~is_limb].mean() < 0.02, arm[~is_limb].mean()  # the chest beside an arm is no arm

ragged = 9 * np.sin(p[:, 2] / 9) + np.where(p[:, 0] > 0, 8, -8)
y = p[:, 1]
shorts = (y < 1010 + ragged) & (y > 640 + ragged) & ~is_limb
wear = Wear(p, shorts.astype(float), arm, bones, 1420)
assert wear.upper is None and wear.lower["shorts"]
at = lambda *q: wear.inside(np.array([q], float), np.zeros(1))[0]  # noqa: E731
for x, z in ((0, 100), (140, 30), (-140, 30), (0, -100)):
    assert abs(at(x, 1010, z)) < 12, (x, z, at(x, 1010, z))
assert at(85, 700, 75) > 20 and at(85, 600, 75) < -20 and at(20, 610, 0) < 0
q = p[rng.permutation(len(p))[:500]]
assert np.allclose(wear.inside(q, np.zeros(500)), wear.inside(q * (-1, 1, 1), np.zeros(500)))  # the same left and right

bra = (y > 1150 + ragged) & (y < 1270 + ragged) & ~is_limb
strap = (np.abs(np.abs(p[:, 0]) - 100) < 12) & (y >= 1270) & ~is_limb
briefs = (y < 1000 + ragged) & (y > 800 + 0.6 * (np.abs(p[:, 0]) - 85) + ragged) & ~is_limb
wear = Wear(p, (bra | strap | briefs).astype(float), arm, bones, 1420)
assert not wear.lower["shorts"] and abs(wear.upper["strap"] - 100) < 6, wear
assert at(0, 1210, 100) > 25 and at(0, 1330, 100) < -25 and at(0, 1080, 100) < -25
assert at(100, 1360, 70) > 5 and at(60, 1360, 90) < -10  # a strap, and bare beside it
assert at(0, 790, 0) > 0, "covered between the legs"
assert wear.inside(np.array([[0, 1210, 100.0]]), np.ones(1))[0] < 0  # never on an arm

bare = Wear(p, np.zeros(len(p)), arm, bones, 1420)
assert bare.lower is None and bare.upper is None  # which gen3d/neck.py refuses
print("wear: ok")
