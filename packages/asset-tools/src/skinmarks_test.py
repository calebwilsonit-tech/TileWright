"""gen3d/skinmarks.py and the strength of the muscles in torso.py on a man-high pole with shoulders: what is asked for is there, where it was asked for, and nothing else is."""

import sys
import types
from pathlib import Path

import numpy as np

PY = Path(__file__).parents[1] / "py"
sys.path[:0] = [str(PY), str(PY / "gen3d")]
import asked
import skinmarks
import torso

# a trunk as a pole, laid out as one sheet
turn, high = np.meshgrid(np.linspace(-np.pi, np.pi, 97), np.arange(-900, -199, 10.0))
v = np.stack([170 * np.sin(turn), high, -110 + 110 * np.cos(turn)], -1).reshape(-1, 3)
at = np.arange(len(v)).reshape(turn.shape)
q = np.stack([at[:-1, :-1], at[:-1, 1:], at[1:, 1:], at[1:, :-1]], -1).reshape(-1, 4)
tris = np.concatenate([q[:, :3], q[:, [0, 2, 3]]])
uv = np.stack([0.02 + 0.96 * (turn / 2 / np.pi + 0.5), 0.02 + 0.6 * (high + 900) / 700], -1).reshape(-1, 2)
bones = {"hips": (0, -860, -110), "spine": (0, -720, -110), "chest": (0, -540, -110), "leftUpperArm": (180, -280, -110), "leftLowerArm": (420, -480, -110), "leftHand": (600, -680, -110), "leftUpperLeg": (90, -900, -110), "leftLowerLeg": (90, -1300, -110), "leftFoot": (90, -1700, -110)}
bones |= {k.replace("left", "right"): (-x, y, z) for k, (x, y, z) in bones.items() if k.startswith("left")}
bones = {k: np.array(p, float) for k, p in bones.items()}
marks = lambda text, kind="realistic": asked.read(text, kind)["marks"]  # noqa: E731

p = skinmarks.scattered(v, tris, 20.0, 1)
from scipy.spatial import cKDTree  # noqa: E402

near = cKDTree(p).query(p, k=2)[0][:, 1]
assert near.min() >= 17 and cKDTree(p).query(v)[0].max() < 45, (near.min(), cKDTree(p).query(v)[0].max())  # even, and no bald patch

skin = lambda text, kind="realistic": skinmarks.Skin(v, tris, marks(text, kind), bones)  # noqa: E731
few = v[tris].mean(1)
for text, kind, high_, dark in (("a man with freckles", "realistic", 0, 0.1), ("a man with moles", "realistic", 0, 0), ("an 80 year old man", "realistic", 0.05, 0.02), ("a leathery orc", "orc", 0.2, 0.1), ("a scaly orc", "orc", 0.4, 0.2), ("a warty goblin", "goblin", 0.5, 0.05), ("a spotted alien", "alien", 0, 0.5), ("a mottled alien", "alien", 0, 0.2), ("a striped alien", "alien", 0, 0.5)):
    s = skin(text, kind)
    assert s.any(), text
    h, t = s.at(np.concatenate([few, few + 2.3]))
    assert np.isfinite(h).all() and np.isfinite(t).all() and np.ptp(h) >= high_ and -t.min() >= dark, (text, np.ptp(h), t.min())
for text in ("a man", "a man with short hair", "a man with a scar on his cheek", "a man with no freckles or moles", "a man with freckles on his nose"):
    assert not skin(text).any(), text  # what is on the face is the portrait's

# where it was said to be, and there only
s = skin("a man with freckles on his chest")
assert s.points["freckles"][1][:, 2].min() > -130 and s.points["freckles"][1][:, 1].min() > -600
assert len(skin("a man with freckles").points["freckles"][1]) > 2 * len(s.points["freckles"][1])
n = v * (1, 0, 1) - (0, 0, -110)
n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
free = np.ones(len(v))
for place, side, test in (("chest", "left", lambda x: x[0] > 30 and x[2] > -60), ("back", "right", lambda x: x[0] < -30 and x[2] < -150), ("belly", "left", lambda x: x[1] < -600 and x[2] > -60), ("side", "right", lambda x: x[0] < -140)):
    where, frame = skinmarks.spot(v, n, free, bones, place, side)
    assert test(where), (place, side, where)
    assert np.allclose(frame @ frame.T, np.eye(3), atol=1e-6)
assert skinmarks.spot(v, n, 0 * free, bones, "chest", "left") is None  # never onto cloth

# painted: the scar in one place, and the rest as it was
size = 512
pics = {"colour": np.full((size, size, 3), 0.7, np.float32), "normal": np.full((size, size, 3), (0.5, 0.5, 1), np.float32)}
body = types.SimpleNamespace(verts=v, faces=tris, tex=uv[tris])
skinmarks.placed(pics, body, marks("a man with a scar across his chest"), bones, None, free)
changed = np.abs(pics["colour"] - 0.7).max(2) > 0.02
assert 10 < changed.sum() < 0.01 * size * size, changed.sum()
rows, cols = np.nonzero(changed)
assert (cols / size).mean() > 0.5 and 0.25 < (rows / size).mean() < 0.62, ((cols / size).mean(), (rows / size).mean())
was = pics["colour"].copy()
skinmarks.painted(pics, v, tris, uv[tris], skin("a scaly orc", "orc"), 0.0)
assert np.abs(pics["colour"] - was).max() < 1e-3  # nothing under the cloth

# muscles: more, less, or untouched to the last bit
lump = 6 * np.sin(v[:, 1] / 12) * (np.abs(v[:, 1] + 550) < 200)
form = v + n * lump[:, None]
stands = lambda x: np.std((np.linalg.norm((x - (0, 0, -110))[:, [0, 2]], axis=1) - np.linalg.norm((v - (0, 0, -110))[:, [0, 2]], axis=1))[np.abs(v[:, 1] + 550) < 150])  # noqa: E731
got = []
for build in (-1.0, 0.0, 0.35, 1.0):
    x = form.copy()
    torso.shaped(x, tris, np.ones(len(x)), build)
    got.append(stands(x))
    assert build or np.array_equal(x, form)
assert got[0] < 0.8 * got[1] and got[1] < got[2] < got[3] and got[3] > 1.15 * got[1], got
print("skinmarks: ok")
