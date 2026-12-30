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

# creature protected regions stay >=95% smooth and unchanged even under max muscularity + scaly/tattooed/scarred prompt
import asked  # noqa: E402
import paint as pt  # noqa: E402
import skinmarks  # noqa: E402
from wear import arms  # noqa: E402

turn, high = np.meshgrid(np.linspace(-np.pi, np.pi, 73), np.arange(-1080, -219, 15.0))
cv = np.stack([165 * np.sin(turn), high, -110 + 110 * np.cos(turn)], -1).reshape(-1, 3)
cat = np.arange(len(cv)).reshape(turn.shape)
cq = np.stack([cat[:-1, :-1], cat[:-1, 1:], cat[1:, 1:], cat[1:, :-1]], -1).reshape(-1, 4)
ctris = np.concatenate([cq[:, :3], cq[:, [0, 2, 3]]])
cuv = np.stack([0.04 + 0.92 * (turn / 2 / np.pi + 0.5), 0.04 + 0.92 * (high + 1080) / 860], -1).reshape(-1, 2)
cbones = {
    "hips": (0, -860, -110), "spine": (0, -720, -110), "chest": (0, -540, -110),
    "leftUpperArm": (180, -280, -110), "leftLowerArm": (420, -480, -110), "leftHand": (600, -680, -110),
    "leftUpperLeg": (90, -900, -110), "leftLowerLeg": (90, -1300, -110), "leftFoot": (90, -1700, -110),
}
cbones |= {k.replace("left", "right"): (-x, y, z) for k, (x, y, z) in cbones.items() if k.startswith("left")}
cbones = {k: np.array(q, float) for k, q in cbones.items()}
init_nrm = np.float32([0.25, 0.75, 0.85])
flat_nrm = np.float32([0.5, 0.5, 1.0])
wish = asked.read("a very muscular, chiseled, heavily scaly, tattooed, heavily scarred orc with a scar on the chest and back", "orc")
assert wish["build"] == 1.0 and wish["marks"]["scaly"]["much"] == 1.0

for csize, work_size in ((256, 256), (256, 64), (512, 128)):
    cbody = Part("body", cv.copy(), ctris, [cuv[t] for t in ctris], "body")
    # build a ground-truth map of protected vs unprotected pixels on the full-res output atlas
    catlas = pt.Atlas(cbody.verts, cbody.faces, cbody.tex, csize)
    cys, cxs = np.nonzero(catlas.mask)
    cprot = np.zeros((csize, csize), np.float32)
    cprot[cys, cxs] = neck.blank(catlas.pos[cys, cxs].astype(float), arms(catlas.pos[cys, cxs].astype(float), catlas.nrm[cys, cxs], cbones), cbones)
    prot_px = catlas.mask & (cprot >= 1.0 - 1e-6)
    open_px = catlas.mask & (cprot == 0.0) & (catlas.pos[..., 2] < -140) & (catlas.pos[..., 1] > -800) & (catlas.pos[..., 1] < -350)
    assert prot_px.sum() > 200 and open_px.sum() > 200, (csize, work_size, prot_px.sum(), open_px.sum())

    cpics = {
        "colour": np.full((csize, csize, 3), (0.35, 0.55, 0.30), np.float32),
        "normal": np.broadcast_to(init_nrm, (csize, csize, 3)).copy(),
        "surface": np.full((csize, csize, 3), (0.3, 0.8, 0.0), np.float32),
    }
    # put dark tattoo-like patches on both protected chest and unprotected back
    cpics["colour"][prot_px] = np.float32([0.08, 0.12, 0.07])
    cpics["colour"][open_px] = np.float32([0.08, 0.12, 0.07])
    naked = neck.evened(cpics, cbody, [0.35, 0.55, 0.30], cloth=None, bones=cbones, top=-200.0, size=work_size, wish=wish)
    # protected regions are excluded from bare skin, keep >=95% normal smoothing, smooth AO, and no tattoo recovery
    assert naked[prot_px].max() == 0.0 and naked[open_px].min() == 1.0, (csize, work_size, naked[prot_px].max(), naked[open_px].min())
    init_dev = np.linalg.norm(init_nrm - flat_nrm)
    prot_dev = np.linalg.norm(cpics["normal"][prot_px] - flat_nrm, axis=1)
    open_dev = np.linalg.norm(cpics["normal"][open_px] - flat_nrm, axis=1)
    assert prot_dev.max() <= 0.05001 * init_dev, (csize, work_size, prot_dev.max(), 0.05001 * init_dev)  # >=95% flattened
    assert open_dev.mean() > 5.0 * prot_dev.mean(), (csize, work_size, open_dev.mean(), prot_dev.mean())
    assert cpics["surface"][..., 0][prot_px].min() > 0.95, (csize, work_size, cpics["surface"][..., 0][prot_px].min())  # smooth AO
    assert cpics["surface"][..., 0][prot_px].mean() > cpics["surface"][..., 0][open_px].mean() + 0.2
    assert cpics["colour"][prot_px, 1].min() > 0.45  # plain even creature skin, no dark tattoo recovered on protected chest

    # procedural scales + positioned scars must leave 0 protected pixels changed while painting unprotected regions
    prot_col_before = cpics["colour"][prot_px].copy()
    prot_nrm_before = cpics["normal"][prot_px].copy()
    open_col_before = cpics["colour"][open_px].copy()
    cskin = skinmarks.Skin(cbody.verts, ctris, wish["marks"], cbones)
    assert cskin.any()
    skinmarks.painted(cpics, cbody.verts, cbody.faces, cbody.tex, cskin, naked)
    cuv_arr = np.array(cbody.tex, float)
    croom = (np.clip(cuv_arr, 0, 1 - 1e-6) * len(naked)).astype(int)
    cseen = np.zeros(len(cbody.verts), bool)
    cseen[ctris.ravel()] = True
    cfree = np.where(cseen, 1.0, 0.0)
    np.minimum.at(cfree, ctris.ravel(), naked[croom[..., 1], croom[..., 0]].ravel())
    skinmarks.placed(cpics, cbody, wish["marks"], cbones, naked, cfree)
    assert int((cpics["colour"][prot_px] != prot_col_before).any(axis=-1).sum()) == 0, (csize, work_size)
    assert int((cpics["normal"][prot_px] != prot_nrm_before).any(axis=-1).sum()) == 0, (csize, work_size)
    assert np.abs(cpics["colour"][open_px] - open_col_before).max() > 0.05, (csize, work_size)  # unprotected skin did receive scales/scars
print("neck: ok")
