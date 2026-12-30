"""gen3d/torso.py on a man's front as a sheet: a chest that hangs over, a wart on the ribs and a slit for a navel. All three go, what may not be touched stays."""

import sys
from pathlib import Path

import numpy as np

PY = Path(__file__).parents[1] / "py"
sys.path[:0] = [str(PY), str(PY / "gen3d")]
import torso
from neck import smooth

g, h = np.arange(-200, 201, 5.0), np.arange(-860, -199, 5.0)
x, y = [q.ravel() for q in np.meshgrid(g, h)]
curve = -(x**2) / 900
pec = 34 * smooth(-430, -416, y) * (1 - smooth(-400, -240, y)) * (1 - smooth(110, 170, np.abs(x)))
wart = 7 * np.exp(-((np.hypot(x + 60, y + 470) / 8) ** 2))
slit = 9 * np.exp(-((x / 14) ** 2) - ((y + 652) / 4) ** 2)
v = np.stack([x, y - 0.5 * pec, curve + pec + wart - slit], 1)
at = np.arange(len(x)).reshape(len(h), -1)
quads = np.stack([at[:-1, :-1], at[:-1, 1:], at[1:, 1:], at[1:, :-1]], -1).reshape(-1, 4)
tris = np.concatenate([quads[:, :3], quads[:, [0, 2, 3]]])
bones = {
    "hips": (0, -760, -160), "spine": (0, -670, -150), "chest": (0, -500, -140),
    "leftUpperArm": (200, -260, -160), "rightUpperArm": (-200, -260, -160),
    "leftHand": (560, -680, -160), "rightHand": (-560, -680, -160),
    "leftFoot": (90, -1700, -160), "rightFoot": (-90, -1700, -160),
}
bones = {k: np.array(q, float) for k, q in bones.items()}
free, limb = (y > -730).astype(float), np.zeros(len(x))


def under(v):
    """How steeply the front falls back below the chest, a hand's width from the middle: mm back for each mm down."""
    f = torso.Front(v, tris, -720, -250, 200, -140)
    line = f.soft(4)[:, int((70 + 200) / torso.STEP)]
    return (np.diff(line) / torso.STEP)[int(80 / torso.STEP) :].max()


was, steep = v.copy(), under(v)
place, frame = torso.settled(v, tris, limb, bones, free)
assert steep > 1.4 and under(v) < 0.8, (steep, under(v))  # it goes over into the ribs
assert v[:, 2][np.abs(y + 400) < 10].max() > 15  # and is a chest still
near = np.hypot(x + 60, y + 470)
stands = lambda q: (q[:, 2] - curve)[near < 6].mean() - (q[:, 2] - curve)[(near > 18) & (near < 26)].mean()  # noqa: E731
assert stands(was) > 4 and stands(v) < 1, (stands(was), stands(v))
assert np.hypot(place[0], place[1] + 652) < 6, place  # the new navel is where the old one was
assert frame[2, 2] > 0.95 and np.allclose(frame @ frame.T, np.eye(3))
assert np.array_equal(v[free == 0], was[free == 0])
row = (np.abs(y + 652) < 3) & (np.abs(x) < 60)
assert np.ptp((v[:, 2] - curve)[row]) < 6  # a shallow dish: the pit itself is painted
# where the hole was, its layout was in scraps: they go back to where the skin round them is, unless something else lies there
uv = np.stack([0.1 + (x + 200) / 1000, 0.1 + (y + 860) / 1000], 1)
scrap = np.hypot(x + 1, y + 652)[tris].max(1) < 16
tex = [uv[t].copy() for t in tris]
for i, k in enumerate(np.flatnonzero(scrap)):
    tex[k] = 0.02 * (tex[k] - tex[k][0]) + (0.8, 0.05 + 0.01 * i)
taken = [t.copy() for t in tex]
taken[0] = np.array([[0.28, 0.29], [0.32, 0.29], [0.30, 0.33]])
assert torso.unfolded(tex, v, tris, place, frame) and scrap.sum() > 20
assert np.abs(np.array(tex) - uv[tris]).max() < 0.004, np.abs(np.array(tex) - uv[tris]).max()
kept = [t.copy() for t in taken]
assert not torso.unfolded(taken, v, tris, place, frame) and np.array_equal(taken, kept)
# cloth over it: nothing to paint
assert torso.settled(was.copy(), tris, limb, bones, (y > -600).astype(float)) is None

# muscular torso with wrist bones passed: stronger muscle relief and wrist fade-out verified directly
musc = was.copy()
mplace, _ = torso.settled(musc, tris, limb, bones, free, build=1.0)
assert mplace is not None and np.array_equal(musc[free == 0], was[free == 0])
# direct wrist fade-out test on a forearm tube ending at leftHand
a_ang, a_len = np.meshgrid(np.linspace(-np.pi, np.pi, 37), np.arange(0.0, 261.0, 6.0))
a_r = 45.0 + 4.0 * np.sin(a_len / 11.0)  # muscle-scale ripples along the forearm
arm_v = np.stack([a_len, a_r * np.sin(a_ang), a_r * np.cos(a_ang)], -1).reshape(-1, 3)
arm_at = np.arange(len(arm_v)).reshape(a_ang.shape)
arm_q = np.stack([arm_at[:-1, :-1], arm_at[:-1, 1:], arm_at[1:, 1:], arm_at[1:, :-1]], -1).reshape(-1, 4)
arm_tris = np.concatenate([arm_q[:, :3], arm_q[:, [0, 2, 3]]])
arm_bones = {"leftHand": np.array([0.0, 0.0, 0.0]), "rightHand": np.array([-900.0, 0.0, 0.0])}
arm_was = arm_v.copy()
torso.shaped(arm_v, arm_tris, np.ones(len(arm_v)), 1.0, arm_bones)
d_wrist = np.linalg.norm(arm_was - arm_bones["leftHand"], axis=1)
moved = np.linalg.norm(arm_v - arm_was, axis=1)
near_wrist = d_wrist <= 50.0
mid_arm = (d_wrist > 75.0) & (d_wrist < 125.0)
far_arm = (d_wrist > 165.0) & (arm_was[:, 0] < 235.0)
assert near_wrist.any() and mid_arm.any() and far_arm.any()
assert np.array_equal(arm_v[near_wrist], arm_was[near_wrist])  # exact 0 displacement within 50 mm of wrist
assert moved[far_arm].mean() > 0.4 and moved[mid_arm].mean() < moved[far_arm].mean(), (moved[mid_arm].mean(), moved[far_arm].mean())

# the skin's own pattern is one through all of space, and a small thing
p = np.random.default_rng(0).uniform(-900, 900, (20000, 3)).astype(np.float32)
height, light, red = torso.skin(p)
assert max(np.abs(light).max(), np.abs(red).max()) < 0.04 and np.abs(height).max() < 0.1
assert np.abs(torso.noise(p, 9) - torso.noise(p + (0.01, 0, 0), 9)).max() < 0.02 and torso.noise(p, 9).std() > 0.2
c, slope = torso.sunk(np.array([[0.0, 0.0], [40.0, 0.0], [5.0, 0.0]]), np.ones((3, 3)))
assert c[0, 1] < 0.5 and np.allclose(c[1], 1) and np.allclose(slope[:2], 0, atol=1e-6) and slope[2, 0] > 0.2
print("torso: ok")
