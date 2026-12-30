"""A generated body under a finished head, in steps kept on disk.

    python body.py folder place  body-solid.glb headfolder front.png   sized and seated by the face in its picture, its own head and hands cut off inside the clothes, joints found, new hands sculpted
    (then Blender: tw_person.py, "thin")                       fewer, even faces; texture layout; weights
    python body.py folder paint  look.json front=… left=… …    colours from the pictures, small forms from the scan
    python body.py folder join   headfolder out pixels [hair]  one character, ready for tw_person.py, "finish"
"""

import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

import fit
import gl
import hands
import joints
import marks
import neck as necks
import raw
import skin

enc = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.clip(c, 1e-9, 1) ** (1 / 2.4) - 0.055)  # noqa: E731
lin = hands.lin


def edges_of(t):
    return np.unique(np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1), axis=0)


def spread(x, e, n, rounds):
    count = np.maximum(np.bincount(e.ravel(), minlength=n), 1)
    for _ in range(rounds):
        x = 0.5 * x + 0.5 * (np.bincount(e[:, 0], x[e[:, 1]], n) + np.bincount(e[:, 1], x[e[:, 0]], n)) / count
    return x


def sized(front, ours, trust):
    """How tall the figure in the picture is in our head's millimetres, and how high its eyes are, as a share of that. The small face of a
    generated body is too rough to be measured; the one in the picture it was made from is not."""
    im = Image.open(front).convert("RGBA")
    ys, xs = np.nonzero(np.asarray(im)[..., 3] > 128)
    top, tall = ys.min(), np.ptp(ys) + 1
    half, mid = 0.08 * tall, np.median(xs[ys < top + 0.1 * tall])
    grey = Image.new("RGBA", im.size, (150, 150, 150, 255))
    grey.alpha_composite(im)
    left, up = int(mid - half), int(top - 0.01 * tall)
    face = grey.convert("RGB").crop((left, up, left + int(2 * half), up + int(2 * half)))
    more = 1024 / face.width
    p = marks.find(np.asarray(face.resize((1024, 1024), Image.LANCZOS)))
    if p is None:
        return None
    p = p / more + (left, up)
    s, w = marks.FACE, trust[marks.FACE] / trust[marks.FACE].sum()
    a, b = p[s] - w @ p[s], ours[s][:, :2] - w @ ours[s][:, :2]
    eyes = p[marks.LEFT_EYE + marks.RIGHT_EYE][:, 1].mean()
    return tall * np.sqrt((w @ b**2).sum() / (w @ a**2).sum()), (top + tall - eyes) / tall


def bumps(v, e, gone):
    """What still stands over the collar behind and beside the neck after the cut: its own nape or an ear in the collar's shade. Nothing there
    is narrower than a sixth of the way round and yet part of the collar."""
    from scipy.ndimage import gaussian_filter1d, maximum_filter1d, minimum_filter1d

    cut = np.unique(e[gone[e[:, 0]] != gone[e[:, 1]]])
    cut = cut[~gone[cut] & (v[cut, 1] > -260)]
    if len(cut) < 50:
        return np.zeros(len(v), bool)
    x, z = (np.percentile(v[cut, j], 5) / 2 + np.percentile(v[cut, j], 95) / 2 for j in (0, 2))
    turn = lambda q: np.degrees(np.arctan2(q[:, 0] - x, q[:, 2] - z)) % 360  # noqa: E731
    bins = 72
    top = np.full(bins, -np.inf)
    np.maximum.at(top, (turn(v[cut]) / 360 * bins).astype(int) % bins, v[cut, 1])
    have, all_ = np.nonzero(np.isfinite(top))[0], np.arange(bins)
    top = np.interp(all_, have, top[have], period=bins)
    calm = maximum_filter1d(minimum_filter1d(top, 13, mode="wrap"), 13, mode="wrap")
    calm = gaussian_filter1d(calm, 2.0, mode="wrap")
    a = turn(v)
    high = np.interp(a / 360 * bins - 0.5, all_, calm, period=bins)
    side = np.clip((np.cos(np.radians(a)) + 0.45) / 0.45, 0, 1)  # beside the neck it fades out, or the cut would end in a tear
    high, behind = high + 60 * side**2, side < 1
    out = behind & (v[:, 1] > high) & (np.hypot(v[:, 0] - x, v[:, 2] - z) < 130) & ~gone
    print(f"body: the collar's edge stood up to {(top - calm)[np.cos(np.radians((all_ + 0.5) * 360 / bins)) < -0.1].max():.0f} mm over its line, {out.sum()} corners cut")
    return out


def place(at, model, headfolder, front):
    v, t, c = raw.load(model, True)
    c = np.clip(c, 0, 1)
    head = np.load(Path(headfolder) / "placed.npz")
    trust = np.load(Path(headfolder) / "scan.npz")["w"]
    lo, hi = v.min(0), v.max(0)
    tall = hi[1] - lo[1]
    m = gl.Mesh(v, t, colour=enc(c))
    # its face, looked for in the top of it, then close up
    top = v[v[:, 1] > hi[1] - 0.14 * tall]
    q = (top.min(0) + top.max(0)) / 2
    frame = {"centre": q, "distance": 0.10 * tall / np.tan(np.radians(8.5)), "fov": 17.0}
    p, w = marks.on_mesh(m, frame, angles=(0, -25, 25), colours=True)
    s = fit.STEADY
    go, k, turn = fit.similarity(p[s], head["p"][s], (w * trust)[s] + 1e-4)
    tilt = np.degrees(np.arccos(np.clip((np.trace(turn) - 1) / 2, -1, 1)))
    # only sized and shifted, never tilted: the body stands as it stood
    a, b, x = p[s], head["p"][s], (w * trust)[s] + 1e-4
    known = sized(front, head["p"], trust + 1e-4)
    if known:
        k = known[0] / tall
    shift = (x @ b - k * (x @ a)) / x.sum()
    if known:
        eyes = head["p"][marks.LEFT_EYE + marks.RIGHT_EYE][:, 1].mean()
        print(f"body: its eyes are {(lo[1] + known[1] * tall) * k + shift[1] - eyes:.0f} mm higher in the picture than in the form")
        shift[1] = eyes - (lo[1] + known[1] * tall) * k
    V = v * k + shift
    print(f"body: {tall * k / 10:.0f} cm tall with this head, its own face was turned {tilt:.1f} degrees against ours")
    floor = V[:, 1].min()
    # --- its own head goes: from the crown down, as long as it is skin or hair and not cloth
    e = edges_of(t)
    y = V[:, 1]
    neck = (y < -118) & (y > -140) & (np.abs(V[:, 0]) < 25) & (V[:, 2] > V[(y < -118) & (y > -140) & (np.abs(V[:, 0]) < 40), 2].max() - 25)
    hair = y > y.max() - 12
    x = np.abs(V[:, 0])
    cheek = (y < -15) & (y > -55) & (x > 22) & (x < 48) & (V[:, 2] > -60)  # the neck's upper part may lie in the beard's or the jaw's shade
    own = np.stack([np.median(enc(c[q]), 0) for q in (neck, hair, cheek)])
    from scipy.cluster.vq import kmeans2

    low = np.nonzero((y < -230) & (y > -420) & (np.abs(V[:, 0]) < 200))[0]
    cloth = kmeans2(enc(c[low[:: max(1, len(low) // 20000)]]), 5, seed=1, minit="++")[0]
    soft = np.stack([spread(enc(c[:, j]), e, len(v), 4) for j in range(3)], 1)
    like = np.linalg.norm(soft[:, None] - own[None], axis=2).min(1) < np.linalg.norm(soft[:, None] - cloth[None], axis=2).min(1)
    # what the skin of neck and cheeks is nearer to than any cloth; all of it, when there is no cloth
    skin_ = own[[0, 2]]
    other = cloth[np.linalg.norm(cloth[:, None] - skin_[None], axis=2).min(1) > 0.12]
    skinny = np.linalg.norm(soft[:, None] - skin_[None], axis=2).min(1)
    skinny = skinny < (np.linalg.norm(soft[:, None] - np.concatenate([other, own[1:2]])[None], axis=2).min(1) if len(other) else 1.0)
    import scanhead

    our_head = scanhead.parts_of(Path(headfolder))[0]
    if json.loads((Path(headfolder) / "subject.json").read_text()).get("base"):
        skinny[:] = True  # there is no cloth at a base body's neck, whatever shade a side of it has
    bare = necks.line(V, skinny, our_head.verts, our_head.faces)
    may = (y > -75) | (like & (y > -260))
    if bare:
        over = y - necks.around(bare[1])(necks.turn(V + (0, 0, bare[2]), bare[0]))
        may = (over > 14) & (np.hypot(V[:, 0] - bare[0][0], V[:, 2] + bare[2] - bare[0][1]) < 170)
    import scipy.sparse as sp
    from scipy.sparse.csgraph import connected_components

    ok = may[e].all(1)
    _, lab = connected_components(sp.csr_matrix((np.ones(ok.sum()), (e[ok, 0], e[ok, 1])), (len(v),) * 2), directed=False)
    gone = (lab == lab[np.argmax(y)]).astype(float)
    gone = may if bare else spread(gone, e, len(v), 40) > 0.5  # a calm edge, whatever the colours did
    if not bare:
        gone |= bumps(V, e, gone)
    stay = ~gone[t].all(1)
    used = np.unique(t[stay])
    back = np.full(len(v), -1)
    back[used] = np.arange(len(used))
    V2, T2, C2 = V[used], back[t[stay]], c[used]
    _, lab = connected_components(sp.csr_matrix((np.ones(len(T2) * 2), (np.r_[T2[:, 0], T2[:, 1]], np.r_[T2[:, 1], T2[:, 2]])), (len(V2),) * 2), directed=False)
    big = np.bincount(lab).argmax()
    keep = lab[T2[:, 0]] == big
    T2 = T2[keep]
    edge = np.sort(np.concatenate([T2[:, [0, 1]], T2[:, [1, 2]], T2[:, [2, 0]]]), 1)
    _, first, n = np.unique(edge, axis=0, return_index=True, return_counts=True)
    rim = V2[np.unique(edge[first[n == 1]])]
    # the opening goes round our neck: the body moves, not the neck
    ours = our_head.verts
    ends = []
    for y, side in ((rim[:, 1].max() - 6, -1), (rim[:, 1].min() + 6, 1)):
        a_, b_ = (q[(np.abs(q[:, 0]) < 30) & (np.abs(q[:, 1] - y) < 9), 2] * side for q in (ours, rim))
        if len(a_) and len(b_):
            ends.append((a_.max() - np.percentile(b_, 90)) * side)
    back_ = np.array([0, 0, bare[2] if bare else np.clip(np.mean(ends), -25, 25) if ends else 0.0])
    V, V2, rim, shift = V + back_, V2 + back_, rim + back_, shift + back_
    print(f"body: moved {back_[2]:.0f} mm forward, so that its opening goes round our neck")
    print(f"body: head cut off, the opening runs from {rim[:, 1].min():.0f} to {rim[:, 1].max():.0f} mm (0 is between the eyes), {len(T2)} triangles left")
    # --- joints
    F = V - (0, floor, 0)
    mm = gl.Mesh(F, t, colour=enc(c))
    from marks import shaded

    found = joints.find(mm, F, shaded)
    bones = scanhead.bones(Path(headfolder))
    hb = {n: (np.array(a, float) - (0, floor, 0), np.array(b_, float) - (0, floor, 0), p_) for n, (a, b_, p_) in bones.items()}
    sk = joints.skeleton(found, hb)
    # --- its own hands go too, and ours are sculpted
    who = json.loads((Path(headfolder) / "subject.json").read_text())
    style = hands.style_of(who)
    off, about = hands.cut(F, enc(c), e, sk, spread, own[[0, 2]], bool(who.get("base")))
    face = np.linalg.norm(head["p"][10] - head["p"][152])  # a hand is as long as the face it can cover
    long = float(np.clip(1.03 * face, 0.085 * np.ptp(F[:, 1]), 0.15 * np.ptp(F[:, 1]))) * style["long"]
    print(f"hands: {long:.0f} mm long on a body of {np.ptp(F[:, 1]):.0f}")
    T2 = T2[~off[used][T2].all(1)]
    _, lab = connected_components(sp.csr_matrix((np.ones(len(T2) * 2), (np.r_[T2[:, 0], T2[:, 1]], np.r_[T2[:, 1], T2[:, 2]])), (len(V2),) * 2), directed=False)
    T2 = T2[lab[T2[:, 0]] == np.bincount(lab[T2[:, 0]]).argmax()]
    edge = np.sort(np.concatenate([T2[:, [0, 1]], T2[:, [1, 2]], T2[:, [2, 0]]]), 1)
    ends, n = np.unique(edge, axis=0, return_counts=True)
    ends = np.unique(ends[n == 1])
    cuffs = {}
    for side in ("left", "right"):
        a_, b_ = sk[f"{side}LowerArm"][:2]
        p = V2[ends] - (0, floor, 0)
        cuffs[side] = p[(np.linalg.norm(p - b_, axis=1) < 130) & (np.abs((p - b_) @ hands.unit(b_ - a_)) < 75)]
        if len(cuffs[side]) < 20:
            raise SystemExit(f"The {side} arm of the generated body has no clean end. Try another seed.")
    sk = hands.seat(sk, cuffs, about, long, style)
    hv, ht = hands.build(style)
    np.savez(at / "hand.npz", v=hv.astype("f4"), t=ht.astype("i4"))
    own = np.median(enc(c[off]), 0)
    (at / "hands.json").write_text(json.dumps({"style": style, "colour": "#" + "".join(f"{int(np.clip(x * 255, 0, 255)):02x}" for x in own), **about}, indent=1))
    write_ply(at / "hand.ply", hv, ht)
    cam = gl.camera(0, 0, **gl.frame(F, 12.0, 1.03))
    b_ = mm.draw(cam, (1400, 1400))
    Image.fromarray(joints.draw_bones(shaded(b_, cam), sk, cam)).crop((350, 0, 1050, 1400)).save(at / "joints.png")
    np.savez(at / "whole.npz", v=(V - (0, floor, 0)).astype("f4"), t=t.astype("i4"), c=c.astype("f4"), head=np.nonzero(gone[t].any(1) | off[t].any(1))[0])
    np.savez(at / "scan.npz", v=V2.astype("f4"), t=T2.astype("i4"), c=C2.astype("f4"), rim=rim, neck=np.r_[bare[0], bare[1]] if bare else [], floor=floor, k=k, shift=shift, cuffLeft=cuffs["left"], cuffRight=cuffs["right"])
    outer(at, V2 - (0, floor, 0), T2)
    (at / "job.json").write_text(json.dumps({"scan": str((at / "scan.ply").resolve()), "bones": {n: [list(map(float, a)), list(map(float, b_)), p_] for n, (a, b_, p_) in sk.items()}, "out": str((at / "low.npz").resolve()), "triangles": 38500, "hand": {"scan": str((at / "hand.ply").resolve()), "out": str((at / "hand-low.npz").resolve()), "triangles": 4600}}, indent=1))


def bared_neck(d):
    """The middle and the line at which body and head are joined, when the neck is bare (neck.py)."""
    return (d["neck"][:2], d["neck"][2:]) if "neck" in d.files and len(d["neck"]) else None


TURN = {"front": 0, "left": 90, "back": 180, "right": 270}


def mend(atlas, colour, deep=5, reach=6.0):
    """The rims of the layout's pieces, where no picture was sure, take the colour of the surface next to them in space, across the seam."""
    import cv2
    from scipy.spatial import cKDTree

    core = cv2.erode(atlas.mask.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * deep + 1,) * 2)) > 0
    rim = atlas.mask & ~core
    here = np.zeros_like(core)
    here[::2, ::2] = core[::2, ::2]
    dist, i = cKDTree(atlas.pos[here]).query(atlas.pos[rim], k=3, distance_upper_bound=reach, workers=-1)
    ok = np.isfinite(dist).all(1)
    w = 1 / (dist[ok] + 0.2) ** 2
    out, new = colour.copy(), colour[rim]
    new[ok] = (colour[here][i[ok]] * (w / w.sum(1, keepdims=True))[..., None]).sum(1)
    out[rim] = new
    print(f"paint: {rim.sum() / atlas.mask.sum() * 100:.0f}% of the picture is rim, {ok.mean() * 100:.0f}% of that mended")
    return out


def low_mesh(at):
    a = np.load(at / "low.npz")
    cut = np.cumsum(a["count"])[:-1]
    return a["verts"], np.split(a["faces"], cut), np.split(a["tex"], cut), {k[7:]: a[k].astype(float) for k in a.files if k.startswith("weight:")}


def paint(at, look, *pictures):
    import cv2
    from scipy.spatial import cKDTree

    import paint as pt

    look = json.loads(Path(look).read_text())
    size = 4096
    d = np.load(at / "scan.npz")
    floor, k, shift = float(d["floor"]), float(d["k"]), d["shift"] - (0, float(d["floor"]), 0)
    v, faces, tex, _ = low_mesh(at)
    atlas = pt.Atlas(v, faces, tex, size)
    print(f"paint: {atlas.mask.mean() * 100:.0f}% of the picture is used, {len(faces)} faces")
    V, t, C = d["v"].astype(float) - (0, floor, 0), d["t"], d["c"].astype(float)
    C = specks(V, C)
    ys, xs = np.nonzero(atlas.mask)
    tree = cKDTree(V)
    dist, i = tree.query(atlas.pos[ys, xs], k=4, workers=-1)
    w = 1 / (dist + 0.3) ** 2
    base = np.zeros((size, size, 3), np.float32)
    base[ys, xs] = (C[i] * (w / w.sum(1, keepdims=True))[..., None]).sum(1)
    base = np.clip(base, 0.002, 1)
    del C, tree, dist, i, w
    a = np.load(at / "whole.npz")
    whole = gl.Mesh(a["v"].astype(float), a["t"], colour=pt.enc(a["c"].astype(float)))
    hat = gl.Mesh(a["v"].astype(float), a["t"][a["head"]], colour=pt.enc(a["c"].astype(float)))
    base_seen = pt.enc(base)
    seen, proof = [], []
    for spec in pictures:
        side, path = spec.split("=")
        n = 2048
        if side in SIDES:  # painted over a picture of this very mesh: nothing to line up
            cam = side_camera(side, atlas.verts)
            pic = np.asarray(Image.open(path).convert("RGB").resize((n, int(n * 1.5)), Image.LANCZOS))
            seen.append(agree(pt.sample(atlas, pic, cam, [hat], ~paper(pic), edge=8, power=3.0), base_seen, atlas))
            continue
        cam = gl.camera(TURN[side], 0, shift, 1.1 * 0.5 / np.tan(np.radians(10)) * k, 20.0, 1.0)
        pic = np.asarray(Image.open(path).convert("RGBA").resize((n, n), Image.LANCZOS))
        b = whole.draw(cam, (n, n))
        light = marks.shaded(b, cam)
        # sized and shifted so that both stand in the same box, then
        box = lambda m: np.array([np.nonzero(m.any(0))[0][[0, -1]], np.nonzero(m.any(1))[0][[0, -1]]], float)  # noqa: E731
        q, r = box(pic[..., 3] > 128), box(b["mask"])
        if q[1, 1] > q[1, 0]:
            grow_ = (r[:, 1] - r[:, 0]) / (q[:, 1] - q[:, 0])
            fit_ = np.array([[grow_[0], 0, r[0, 0] - grow_[0] * q[0, 0]], [0, grow_[1], r[1, 0] - grow_[1] * q[1, 0]]])
            pic = cv2.warpAffine(pic, fit_, (n, n), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_CONSTANT)
        # the picture is bent the last few pixels onto the form, by what both show
        grey = lambda im, m: np.where(m, cv2.cvtColor(im, cv2.COLOR_RGB2GRAY), 255).astype(np.uint8)  # noqa: E731
        have, want = pic[..., 3] > 128, b["mask"]
        clahe = cv2.createCLAHE(3.0, (16, 16))
        flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(clahe.apply(grey(light, want)), clahe.apply(grey(pic[..., :3], have)), None)
        flow = cv2.GaussianBlur(cv2.medianBlur(np.clip(flow, -24, 24), 5), (0, 0), 14)
        yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
        bent = cv2.remap(pic, xx + flow[..., 0], yy + flow[..., 1], cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE)
        print(f"paint: {side}: outlines agree {(have & want).sum() / (have | want).sum():.3f} before, {((bent[..., 3] > 128) & want).sum() / ((bent[..., 3] > 128) | want).sum():.3f} after bending by {np.percentile(np.linalg.norm(flow[want], axis=1), 90):.1f} of {n} pixels")
        seen.append(agree(pt.sample(atlas, bent[..., :3], cam, [hat], bent[..., 3] > 250, edge=10, power=3.0), base_seen, atlas))
        proof.append(np.concatenate([light, bent[..., :3]], 0)[::4, ::4])
    if proof:
        Image.fromarray(np.concatenate(proof, 1)).save(at / "match.png")
    whole.free()
    del a, whole
    colour = pt.unlight(pt.blend(atlas, seen, base)[0], base, atlas, 0.35) if seen else base
    del seen, base, base_seen
    colour = mend(atlas, colour)
    if len(d["rim"]) and not bared_neck(d):
        colour = hem(atlas, colour, d["rim"] - (0, floor, 0), ys, xs)
    bare = json.loads((at / "hands.json").read_text())
    for side in ("left", "right"):
        if not bare[side]["bare"]:
            colour = hem(atlas, colour, d["cuff" + side.title()], ys, xs, 48)
    near = pt.scan_normals(atlas, V, None, gl.normals(V, t), 9.0)
    n = pt.tangent_normals(atlas, near)
    n = n * np.array([look.get("relief", 1.0)] * 2 + [1.0])
    n /= np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-6)
    # thread, stitching and creases too fine for the scan come from the picture
    h = pt.detail_height(colour, atlas, 0.8, 6.0, 0.12)
    gy, gx = np.gradient(cv2.GaussianBlur(h.astype(np.float32), (0, 0), 0.8))
    m = cv2.erode(atlas.mask.astype(np.uint8), np.ones((5, 5), np.uint8))[..., None]
    n = pt.add_normals(n, np.stack([-gx * 2.2, -gy * 2.2, np.ones_like(gx)], 2) * np.array([1, 1, 1]) * m + np.array([0, 0, 1.0]) * (1 - m))
    # how shiny: by the colour each thing has, as asked for in the look
    soft = pt.enc(cv2.GaussianBlur(colour.astype(np.float32), (0, 0), 6))
    pal = look.get("materials", [])
    rough = np.full((size, size), 0.85, np.float32)
    if pal:
        ref = np.array([[int(h_[j : j + 2], 16) / 255 for j in (1, 3, 5)] for h_, _ in pal])
        kind = lambda x: np.concatenate([x / (x.sum(1, keepdims=True) + 0.05) * 2.0, x.mean(1, keepdims=True) * 0.5], 1)  # noqa: E731  what colour it is, more than how bright
        for a in range(0, len(ys), 1 << 19):  # a piece at a time: all at once is five gigabytes
            some = ys[a : a + (1 << 19)], xs[a : a + (1 << 19)]
            rough[some] = np.array([r for _, r in pal])[np.linalg.norm(kind(soft[some])[:, None] - kind(ref)[None], axis=2).argmin(1)]
        rough = cv2.GaussianBlur(rough, (0, 0), 5)
    y = colour @ np.array([0.2126, 0.7152, 0.0722])
    rough = np.clip(rough - 0.10 * np.clip(h / 0.12, -1, 1), 0.25, 1)
    tris = atlas.tris
    ao = gl.sky(v, tris, v, gl.normals(v, tris), 160.0)
    aom = gl.Mesh(v, tris, None, atlas.uv, np.repeat(ao[:, None], 3, 1)).draw(None, (size, size))["col"][..., 0]
    orm = np.stack([0.2 + 0.8 * aom, rough, np.zeros_like(rough)], 2)
    del y
    out = {"colour": pt.grow(pt.enc(colour).astype(np.float32), atlas.mask), "normal": np.where(atlas.mask[..., None], n * 0.5 + 0.5, (0.5, 0.5, 1)).astype(np.float32), "surface": pt.grow(orm.astype(np.float32), atlas.mask)}
    np.savez(at / "pictures.npz", **{a: b_.astype(np.float16) for a, b_ in out.items()})
    Image.fromarray((np.clip(np.concatenate([out[a][::-4, ::4] for a in out], 1), 0, 1) * 255).astype(np.uint8)).save(at / "atlas.png")
    show(at / "painted.png", atlas, out["colour"])
    if not any(p.split("=")[0] in SIDES for p in pictures):
        what = look.get("what", "the same clothed figure")
        jobs = []
        for name, (_, _, says) in SIDES.items():
            cam = side_camera(name, atlas.verts)
            b, q = atlas.mesh.draw(cam, (2048, 3072)), hat.draw(cam, (2048, 3072))
            uv = b["uv"] * size - 0.5
            b["col"] = cv2.remap(out["colour"], uv[..., 0].astype(np.float32), uv[..., 1].astype(np.float32), cv2.INTER_LINEAR)
            far = lambda x: np.where(x["mask"], np.linalg.norm(x["pos"] - cam["eye"], axis=2), 1e9)  # noqa: B023, E731
            use = far(q) < far(b)
            b = {k_: np.where(use[..., None] if b[k_].ndim == 3 else use, q[k_], b[k_]) for k_ in ("pos", "nrm", "mask", "col")}
            im = np.where(b["mask"][..., None], np.clip(b["col"] * (0.5 + 0.5 * gl.clay(b, cam, colour=(0.8,) * 3) / 255.0), 0, 1), 1.0)
            Image.fromarray((im * 255).astype(np.uint8)).resize((1024, 1536), Image.LANCZOS).save(at / f"{name}-render.png")
            jobs.append({"out": str(at / f"{name}.png"), "like": [str(at / f"{name}-render.png")], "size": [1024, 1536], "seed": 1,
                         "prompt": look["ask"].replace("VIEW", says) if "ask" in look else f"Turn this 3D render into a sharp high-resolution photograph of {what}, {says}. Keep the exact outline, pose, size and position of everything. Repair smears and patches into clean cloth with real weave, seams, stitching and folds, in the same colours. Flat even studio light, no shadows, plain white background."})
        (at / "jobs.json").write_text(json.dumps(jobs, indent=1))


SIDES = {"half-left": (50, 5, "three-quarter view from the front left"), "half-right": (-50, 5, "three-quarter view from the front right"), "side-left": (92, 5, "side view, facing the left edge of the picture"), "side-right": (-92, 5, "side view, facing the right edge of the picture"),
         "back-left": (140, 5, "three-quarter view from behind"), "back-right": (-140, 5, "three-quarter view from behind")}


def paper(pic, wide=5):
    """The white round the figure, as far as it reaches in from the edge of the picture."""
    import cv2

    im = cv2.copyMakeBorder((pic.min(2) > 232).astype(np.uint8), 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=1)
    cv2.floodFill(im, None, (0, 0), 2)
    return cv2.dilate((im[1:-1, 1:-1] == 2).astype(np.uint8), np.ones((wide, wide), np.uint8)) > 0


def specks(v, c, reach=20.0):
    """Bright scraps on the scan's thin edges (its white ground, or what lay behind) take the colour round them. Dark ones may be buttons."""
    from scipy.spatial import cKDTree

    e = enc(np.clip(c, 0, 1))
    key = np.unique(np.floor(v / 3.0).astype(np.int64), axis=0, return_index=True)[1]
    k, i = cKDTree(v[key]).query(v[key], k=140, distance_upper_bound=reach, workers=-1)
    i = np.where(np.isfinite(k), i, np.arange(len(key))[:, None])
    mid = np.median(e[key][i], axis=1)
    _, j = cKDTree(v[key]).query(v, workers=-1)
    over = e.mean(1) - mid[j].mean(1)
    w = np.clip((over - 0.10) / 0.10, 0, 1)[:, None]
    print(f"paint: {(w > 0.5).mean() * 100:.1f}% of the scan were bright scraps")
    e = e * (1 - w) + mid[j] * w
    return np.where(e <= 0.04045, e / 12.92, ((e + 0.055) / 1.055) ** 2.4)


def hem(atlas, colour, rim, ys, xs, wide=27):
    """Where the head was cut off, skin colour is left on the edge of the cloth: it takes the colour of the cloth next to it."""
    from scipy.spatial import cKDTree

    import paint as pt

    p = atlas.pos[ys, xs]
    d, _ = cKDTree(rim).query(p, workers=-1, distance_upper_bound=wide + 18)
    near, by = d < wide, (d >= wide) & (d < wide + 17)
    if not near.any() or not by.any():
        return colour
    c = colour[ys, xs]
    pick = np.nonzero(by)[0][::7]
    _, i = cKDTree(p[pick]).query(p[near], k=60, workers=-1)
    cloth = np.median(c[pick][i], axis=1)
    e, ec = pt.enc(np.clip(c[near], 0, 1)), pt.enc(np.clip(cloth, 0, 1))
    off = np.linalg.norm(e / (e.sum(1, keepdims=True) + 0.1) - ec / (ec.sum(1, keepdims=True) + 0.1), axis=1) * 2 + np.clip(e.mean(1) - ec.mean(1) - 0.05, 0, 1)
    w = pt.smooth(0.03, 0.08, off)[:, None]
    c[near] = c[near] * (1 - w) + cloth * w
    out = colour.copy()
    out[ys, xs] = c
    print(f"paint: {near.sum()} dots at the cut edge, {(w > 0.5).mean() * 100:.0f}% of them took the colour of the cloth beside them")
    return out


def side_camera(name, v):
    turn, up, _ = SIDES[name]
    lo, hi = v.min(0), v.max(0)
    tall = (hi[1] - lo[1]) * 1.17  # with the head
    return gl.camera(turn, up, np.array([0, lo[1] + tall / 2, (lo[2] + hi[2]) / 2]), tall / 2 / 0.94 / np.tan(np.radians(9)), 18.0, 2 / 3)


def agree(got, base, atlas):
    """A picture has no say where it shows something else than the form has there (a shirt where the form has the jacket's edge)."""
    import paint as pt

    c, w = got
    m = w > 0.2
    if m.sum() > 500:
        e = pt.enc(np.clip(pt.gaussian_filter(c * w[..., None], 5) / np.maximum(pt.gaussian_filter(w, 5), 1e-4)[..., None], 0, 1))
        shift = np.median((base - e)[m][:: max(1, m.sum() // 200000)], 0)
        off = np.linalg.norm(e + shift - base, axis=2)
        w = w * pt.smooth(0.42, 0.24, off)
    return c, w


def show(path, atlas, colour, angles=(0, 45, 90, 180)):
    import cv2

    row, size = [], atlas.size
    for a in angles:
        cam = gl.camera(a, 4, **gl.frame(atlas.verts, 20.0, 0.98))
        b = atlas.mesh.draw(cam, (1800, 1800))
        uv = b["uv"] * size - 0.5
        c = cv2.remap(colour.astype(np.float32), uv[..., 0].astype(np.float32), uv[..., 1].astype(np.float32), cv2.INTER_LINEAR)
        b["col"] = c
        row.append(np.asarray(Image.fromarray(marks.shaded(b, cam)).resize((900, 900), Image.LANCZOS))[:, 180:-180])
    Image.fromarray(np.concatenate(row, 1)).save(path)


def neck_to(part, neck_weight, rim):
    """Our neck keeps its own shape and only its last five centimetres ease towards the edge of the cloth, all round, and go down inside it.
    The edge is read as smooth curves around the neck's middle line, so a ragged cut never shows in the skin."""
    from scipy.ndimage import gaussian_filter1d

    from face.maths import edges, relax, smoothstep

    v = part.verts.copy()
    N = 72
    turn = (np.arange(N) + 0.5) / N * 2 * np.pi - np.pi
    low = v[:, 1].min()
    # the middle line: of our own neck, slice by slice, down to the middle of the opening
    hole = np.array([(rim[:, 0].min() + rim[:, 0].max()) / 2, (rim[:, 2].min() + rim[:, 2].max()) / 2])
    high = np.arange(low + 8, -128, 8.0)
    slices = [v[(neck_weight > 0.5) & (np.abs(v[:, 1] - y) < 8)][:, [0, 2]] for y in high]
    line = np.array([(q.min(0) + q.max(0)) / 2 if len(q) > 8 else hole for q in slices])
    line = gaussian_filter1d(line, 1.5, axis=0, mode="nearest")
    mid = lambda y: np.stack([np.interp(y, high, line[:, j]) for j in (0, 1)], 1)  # noqa: E731

    def polar(p):
        q = p[:, [0, 2]] - mid(p[:, 1])
        return np.arctan2(q[:, 0], q[:, 1]), np.hypot(q[:, 0], q[:, 1])

    def curve(a, x, smooth, pick=np.median):
        """Values at angles to one smooth closed curve."""
        d = np.abs((turn[:, None] - a[None] + np.pi) % (2 * np.pi) - np.pi)
        wide = np.maximum(np.sort(d, 1)[:, min(6, len(a) - 1)], np.radians(6))[:, None]
        got = gaussian_filter1d(np.array([pick(x[row <= w]) for row, w in zip(d, wide)]), smooth, mode="wrap")
        return lambda q: np.interp(q, np.r_[turn - 2 * np.pi, turn, turn + 2 * np.pi], np.tile(got, 3))

    ra, rr = polar(rim)
    ok = rr > 25  # crumbs of the cut inside the opening are not its edge
    print(f"join: the opening is seen on {len(np.unique((ra[ok] // 0.1745)))} of 36 sides")
    edge, wide = curve(ra[ok], rim[ok, 1], 2.5), curve(ra[ok], rr[ok], 2.5)
    # long enough to end inside the cloth everywhere
    a, _ = polar(v)
    t = np.clip((-125.0 - v[:, 1]) / (-125.0 - low), 0, 1)
    v[:, 1] += t**1.5 * np.minimum(edge(a) - 26 - low, 0)
    v[:, 1] = np.minimum(v[:, 1], np.where(t >= 0.999, edge(a) - 20, 1e9))
    # how far the skin is from the cloth where the cloth begins, all round
    a, r = polar(v)
    under = edge(a) - v[:, 1]
    mine = np.maximum(neck_weight, smoothstep(-95, -130, v[:, 2]) * smoothstep(20, -10, v[:, 1]))
    there = (np.abs(under) < 9) & (mine > 0.6)
    reach = curve(a[there], r[there], 2.5)
    off = np.clip(wide(a) - 2.0 - reach(a), -30, 6)  # a gap up to the collar is the collar's to fill
    new = r + off * smoothstep(-50, -2, under) * mine
    # inside the cloth it stays inside
    new = np.where(under > 0, np.minimum(new, np.maximum(wide(a) - 2.0 - 0.06 * under, 20)), new)
    m = mid(v[:, 1])
    move = np.stack([m[:, 0] + np.sin(a) * new, v[:, 1], m[:, 1] + np.cos(a) * new], 1) - v
    v += relax(move, edges(part.faces), 25, 0.5)  # neighbours move alike: no crease where the cloth begins
    print(f"join: between neck and cloth there were {off[there].min():.0f} .. {off[there].max():.0f} mm to go")
    return v


def calm(v, edge, uv, colour):
    """The edge of a cut smoothed along itself, and a place in the picture that shows plain cloth from beside it. `uv`: {corner: its place}."""
    from scipy.spatial import cKDTree

    v, rim = v.copy(), np.unique(edge)
    n = len(v)
    count = np.maximum(np.bincount(edge.ravel(), minlength=n), 1)[:, None]
    before = v[rim].copy()
    for turn in range(24):  # smoothed along itself without shrinking
        mean = np.stack([np.bincount(edge[:, 0], v[edge[:, 1], j], n) + np.bincount(edge[:, 1], v[edge[:, 0], j], n) for j in range(3)], 1) / count
        v[rim] += (mean[rim] - v[rim]) * (0.5 if turn % 2 == 0 else -0.52)
    move = np.clip(v[rim] - before, -6, 6)
    v[rim] = before
    d, i = cKDTree(before).query(v, k=4)
    w = np.exp(-((d / 4.0) ** 2))
    v += (move[i] * (w / np.maximum(w.sum(1, keepdims=True), 1e-9))[..., None]).sum(1) * np.exp(-((d[:, :1] / 9.0) ** 2))
    # a place in the picture that shows plain cloth from beside the cut
    beside = np.array([j for j in np.nonzero((d[:, 0] > 8) & (d[:, 0] < 25))[0] if int(j) in uv])
    spots = np.array([uv[int(j)] for j in beside]) if len(beside) else np.array([uv[int(rim[0])]])
    size = len(colour)
    seen = colour[np.clip((spots[:, 1] * size).astype(int), 0, size - 1), np.clip((spots[:, 0] * size).astype(int), 0, size - 1)].astype(float)
    spot = spots[np.linalg.norm(seen - np.median(seen, 0), axis=1).argmin()]
    return v, rim, move, spot


def lining(v, faces, tex, weights, neck, colour):
    """The edge of the cut becomes a calm line, and from it a strip in the cloth's own colour goes down to the neck, so that nobody looks into
    the hollow body."""
    ends, uv = {}, {}
    for f, q in zip(faces, tex):
        for i in range(len(f)):
            ends[(int(f[i]), int(f[(i + 1) % len(f)]))] = True
            uv.setdefault(int(f[i]), q[i])
    open_ = [(a, b) for a, b in ends if (b, a) not in ends]
    if not open_:
        return v, faces, tex, weights
    middle = np.mean([v[a] for a, _ in open_ if v[a][1] > -260] or [np.zeros(3)], 0)
    edge = np.array([(a, b) for a, b in open_ if min(v[a][1], v[b][1]) > -260 and np.hypot(*(v[a] - middle)[[0, 2]]) < 130])
    if len(edge) < 8:
        return v, faces, tex, weights
    v, rim, move, spot = calm(v, edge, uv, colour)
    n, size = len(v), len(colour)
    skin_ = neck.verts[neck.verts[:, 1] < -60]
    new, place = [], {}
    for a in rim.tolist():
        place[a] = n + len(new)
        for down, part in ((7.0, 0.5), (18.0, 1.0)):
            at = v[a] - (0, down, 0)
            close = skin_[np.abs(skin_[:, 1] - at[1]) < 7]
            if len(close):
                way = (at - (close.min(0) + close.max(0)) / 2)[[0, 2]]
                goal = close[np.argmin(np.linalg.norm(close[:, [0, 2]] - at[[0, 2]], axis=1))][[0, 2]] - 5 * way / max(np.hypot(*way), 1e-6)
                at[[0, 2]] = at[[0, 2]] * (1 - part) + goal * part
            new.append(at)
    new, ring = np.array(new), (np.searchsorted(rim, edge)[:, None] * 2 + np.array([0, 1])[None, :, None]).reshape(-1, 2)
    many = np.maximum(np.bincount(ring.ravel(), minlength=len(new)), 1)[:, None]
    for _ in range(12):
        new = 0.5 * new + 0.5 * np.stack([np.bincount(ring[:, 0], new[ring[:, 1], j], len(new)) + np.bincount(ring[:, 1], new[ring[:, 0], j], len(new)) for j in range(3)], 1) / many
    faces, tex = list(faces), list(tex)
    tiny = spot + np.array([[0, 0], [1, 0], [1, 1], [0, 1]]) * 2 / size
    for a, b in edge.tolist():
        A, B = place[a], place[b]
        faces += [np.array([b, a, A, B]), np.array([B, A, A + 1, B + 1])]
        tex += [tiny, tiny]
    own = np.repeat(rim, 2)
    print(f"join: the collar's edge moved by up to {np.linalg.norm(move, axis=1).max():.1f} mm and is lined all round, {len(edge)} edges")
    return np.concatenate([v, new]), faces, tex, {k_: np.concatenate([w_, w_[own]]) for k_, w_ in weights.items()}


def cuffed(v, faces, tex, weights, colour, about):
    """Sleeves are cut open where the old hands were: their edge becomes a calm line, and their own cloth goes on inside, up round the wrist."""
    for side in ("left", "right"):
        a = about[side]
        if a["bare"]:
            continue
        wrist, along = np.array(a["wrist"]), np.array(a["frame"])[0]
        ends, uv = set(), {}
        for f, q in zip(faces, tex):
            if np.linalg.norm(v[f[0]] - wrist) < 200:
                for i in range(len(f)):
                    ends.add((int(f[i]), int(f[(i + 1) % len(f)])))
                    uv.setdefault(int(f[i]), q[i])
        near = lambda i: np.linalg.norm(v[i] - wrist) < 120 and abs((v[i] - wrist) @ along) < 75  # noqa: B023, E731
        edge = np.array([(i, j) for i, j in ends if (j, i) not in ends and near(i) and near(j)])
        if len(edge) < 8:
            continue
        v, rim, move, spot = calm(v, edge, uv, colour)
        n, new, place = len(v), [], {}
        for i in rim.tolist():
            place[i] = n + len(new)
            s = (v[i] - wrist) @ along
            out = v[i] - wrist - s * along
            r = np.linalg.norm(out)
            for up, thin in ((-1.0, 2.0), (6.0, 3.5), (40.0, 5.0)):  # rolled in, then up the sleeve
                new.append(wrist + (s - up) * along + out * max(r - thin, 8) / max(r, 1e-6))
        tiny = spot + np.array([[0, 0], [1, 0], [1, 1], [0, 1]]) * 2 / len(colour)
        faces, tex = list(faces), list(tex)
        for i, j in edge.tolist():
            A, B = place[i], place[j]
            for q in ([j, i, A, B], [B, A, A + 1, B + 1], [B + 1, A + 1, A + 2, B + 2]):
                faces.append(np.array(q))
                tex.append(tiny)
        own = np.repeat(rim, 3)
        print(f"join: the {side} cuff's edge moved by up to {np.linalg.norm(move, axis=1).max():.1f} mm and is lined, {len(edge)} edges")
        v, weights = np.concatenate([v, new]), {k_: np.concatenate([w_, w_[own]]) for k_, w_ in weights.items()}
    return v, faces, tex, weights


def toned(colour, hexa, where=None, much=0.85, most=1.8):
    """A skin picture brought to the skin colour asked for: broad tone only, every freckle and vein stays. `where`: 0..1, what is skin."""
    e = colour.astype(np.float32)
    asked = np.array([int(hexa[j : j + 2], 16) / 255 for j in (1, 3, 5)])
    warm = asked[0] - asked[2]
    is_skin = e.mean(2) > 0.455 * asked.mean()
    if warm > 0.1:
        is_skin &= e[..., 0] > e[..., 2] + 0.19 * warm
    pick = is_skin if where is None else is_skin & (where > 0.5)
    lin = lambda x: np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)  # noqa: E731
    if pick.sum() < 99:
        return colour
    want = lin(asked)
    have = np.median(lin(e[pick][::17]), 0)
    gain = np.clip((want / have) ** much, 0.6, most)
    print(f"tone: skin {enc(have).round(2)} -> {hexa}, by {gain.round(2)}")
    new = enc(np.clip(lin(e) * gain, 0, 1)).astype(np.float32)
    return new if where is None else e + (new - e) * (where * is_skin)[..., None]


def bare_skin(body, pics, their, at, about, rims, floor, tone, plain=False, wish=None):
    """Bare arms evened out and brought to the colour of the hands on them, and the hands' wrists to that of the arm just above. What is skin and
    what a sleeve is told by the colour of the forearm. `their`: the hands' pictures, changed in place; returns the body's. `plain`: the arms are
    even already (a base body's): only the wrists change. `wish`: what was asked for of build and skin (asked.py): it is not evened out."""
    import cv2
    from scipy.spatial import cKDTree

    import paint as pt

    size, marks, build = 1024, (wish or {}).get("marks", {}), (wish or {}).get("build", 0)
    drawn = any(k in marks for k in ("tattoos", "spotted", "striped", "mottled", "birthmark"))  # colours of the skin's own, as broad as a stain of the picture
    carved = 0.6 * (1 - 0.6 * max(build, 0)) * (1 - 0.7 * max([marks[k]["much"] for k in ("leathery", "rough", "scaly", "warty", "wrinkles", "scars") if k in marks], default=0))
    kind = lambda x: np.concatenate([x / (x.sum(-1, keepdims=True) + 0.05) * 2.0, x.mean(-1, keepdims=True) * 0.25], -1)  # noqa: E731
    pics = {k: np.asarray(pics[k], np.float32) for k in ("colour", "normal", "surface")}
    whole = pics["colour"].shape[0]
    up = lambda x: cv2.resize(x, (whole, whole), interpolation=cv2.INTER_LINEAR)  # noqa: E731
    v = body.verts - (0, floor, 0)
    A = pt.Atlas(v, body.faces, body.tex, size)
    naked = [side for side in ("left", "right") if about[side]["bare"]]
    arm = sum(body.weights.get(side + n, 0) for side in naked for n in ("UpperArm", "LowerArm", "Hand"))
    ys, xs = np.nonzero(A.mask)
    on = arm[cKDTree(v).query(A.pos[ys, xs])[1]]
    ys, xs, on = ys[on > 0.15], xs[on > 0.15], on[on > 0.15]
    p = A.pos[ys, xs].astype(float)
    c = lin(cv2.resize(pics["colour"], (size, size), interpolation=cv2.INTER_AREA)[ys, xs])
    # broad colour round every place, from 9000 of them
    few = np.random.default_rng(0).permutation(len(p))[:9000]

    def broad(x, pick, reach, k=48):
        d, i = cKDTree(p[few][pick]).query(p, k=k)
        w = np.exp(-((d / reach) ** 2)) + 1e-6
        return (x[few][pick][i] * w[..., None]).sum(1) / w.sum(1)[:, None]

    ring = np.concatenate([rims[side] for side in naked])
    fore = cKDTree(ring).query(p)[0] < 70
    own = np.median(kind(enc(c[fore])), 0)
    is_skin = 1 - np.clip((np.linalg.norm(kind(enc(broad(c, np.ones(len(few), bool), 8))) - own, axis=1) - 0.10) / 0.06, 0, 1)
    # up the arm from the wrist it is skin all round until the sleeve begins: a dark elbow is no sleeve
    bones = json.loads((at / "job.json").read_text())["bones"]
    for side in naked:
        a, b, z = (np.array(bones[side + n][0], float) for n in ("UpperArm", "LowerArm", "Hand"))
        (d1, t1), (d2, t2) = hands.segments(p, a, b), hands.segments(p, b, z)
        l1, l2 = np.linalg.norm(b - a), np.linalg.norm(z - b)
        up_ = np.where(d2 < d1, (1 - t2) * l2, l2 + (1 - t1) * l1)  # millimetres from the wrist up
        mine = np.minimum(d1, d2) < 90
        steps = np.arange(0, l1 + l2, 8.0)
        much_ = np.array([is_skin[q].mean() if (q := mine & (np.abs(up_ - s) < 6)).sum() > 20 else 1 for s in steps])
        low = np.nonzero((much_ < 0.5) & (steps > 60))[0]
        end_ = steps[low[0]] - 12 if len(low) else l1 + l2
        is_skin = np.where(mine & (up_ < end_), 1, is_skin)
        print(f"join: the {side} arm is bare for {end_:.0f} of {l1 + l2:.0f} mm")
    sure = (is_skin[few] > 0.8) & (np.linalg.norm(kind(enc(c[few])) - own, axis=1) < 0.12)
    # what the hand's own back and palm look like, past the wrist
    hv, hf, ht, _, _, _ = hands.load(at)
    H = pt.Atlas(hv, hf, ht, size)
    hy, hx = np.nonzero(H.mask)
    q = H.pos[hy, hx].astype(float)
    hc = lin(cv2.resize(their["colour"], (size, size), interpolation=cv2.INTER_AREA)[hy, hx])
    k = about[naked[0]]["size"]
    edge = float(np.mean([about[side]["edge"] for side in naked])) / k
    goal = np.median(hc[(q[:, 0] > edge + 15) & (q[:, 0] < edge + 75)], 0)
    # an odd spot (cloth or a deep shadow that shone onto the arm) takes the colour round it, the rest only its broad tone
    round_ = broad(c, sure, 25)
    odd = np.maximum(np.linalg.norm(kind(enc(c)) - kind(enc(round_)), axis=1) - 0.10, 0.62 - c.mean(1) / round_.mean(1))
    odd = np.clip(odd / 0.08, 0, 1)[:, None] * (not drawn)
    base = c * (1 - odd) + round_ * odd
    close = broad(base, is_skin[few] > 0.8, 7)
    new = base * np.clip((goal / np.maximum(round_, 1e-4)) ** 0.9 * (round_ / np.maximum(close, 1e-4)) ** (0 if drawn else 0.7), 0.3, 4.0)
    much = (is_skin * np.clip(on * 3 - 0.45, 0, 1)).astype(np.float32)
    if plain:
        new, much = c, (on > 0.5).astype(np.float32)
    else:
        full = lambda x: pt.grow(hands._onto(A, ys, xs, x.astype(np.float32)), hands._onto(A, ys, xs, np.ones(len(ys), np.float32)) > 0, 8)  # noqa: E731
        near = cv2.dilate(hands._onto(A, ys, xs, np.ones(len(ys), np.float32)), np.ones((7, 7)))
        m = up(full(much) * near)[..., None]
        gain, spot, there = up(full(new / np.maximum(c, 1e-4))), up(full(odd[:, 0]))[..., None], up(full(new))
        was = lin(pics["colour"])
        pics["colour"] = enc(np.clip(was * (1 - m) + m * (was * np.clip(gain, 0, 4) * (1 - spot) + there * spot), 0, 1)).astype(np.float32)
        flat = pics["normal"] * (1 - carved * m) + np.float32([0.5, 0.5, 1]) * carved * m
        pics["normal"] = flat
        half = cv2.resize(m[..., 0], pics["surface"].shape[:2])
        pics["surface"][..., 1] = pics["surface"][..., 1] * (1 - 0.7 * half) + 0.56 * 0.7 * half
    # the wrist: all round it, by how much the arm's end differs from it
    turn = lambda a: np.arctan2(a[:, 1], a[:, 2])  # noqa: E731
    spots = []
    for side in naked:
        a = about[side]
        z = (p - np.array(a["wrist"])) @ np.array(a["frame"]).T
        pick = (np.abs(z[:, 0] - a["edge"]) < 12) & (np.hypot(z[:, 1], z[:, 2]) < 60) & (much > 0.5)
        spots.append((turn(z[pick]), new[pick]))
    t_arm, c_arm = np.concatenate([s[0] for s in spots]), np.concatenate([s[1] for s in spots])
    end = (q[:, 0] > edge) & (q[:, 0] < edge + 14)
    mid = np.linspace(-np.pi, np.pi, 24, endpoint=False)
    about_ = lambda t, x: np.stack([(x * (w := np.exp(-((((t - g + np.pi) % (2 * np.pi) - np.pi) / 0.45) ** 2)))[:, None]).sum(0) / max(w.sum(), 1e-6) for g in mid])  # noqa: E731
    ratio = np.clip(about_(t_arm, c_arm) / np.maximum(about_(turn(q[end]), hc[end]), 1e-4), 0.4, 2.5)
    at_ = turn(q)
    ratio = np.stack([np.interp(at_, np.r_[mid, np.pi], np.r_[ratio[:, j], ratio[0, j]]) for j in range(3)], 1)
    fade = np.clip(1 - (q[:, 0] - edge) / 60, 0, 1)
    fade = (fade * fade * (3 - 2 * fade))[:, None]
    g = pt.grow(hands._onto(H, hy, hx, (ratio**fade).astype(np.float32)), H.mask, 8)
    side_ = their["colour"].shape[0]
    their["colour"] = enc(np.clip(lin(their["colour"]) * cv2.resize(g, (side_, side_)), 0, 1)).astype(np.float32)
    if plain:  # the arm has no veins and lines painted on it: the hand's begin little by little
        c_ = lin(cv2.resize(their["colour"], (size, size), interpolation=cv2.INTER_AREA)[hy, hx])
        way = np.clip((q[:, 0] - edge) / 55, 0, 1)
        necks.plainer(their, H, hy, hx, q, c_, 0.9 * (1 - way * way * (3 - 2 * way)))
    print(f"join: bare arms {enc(np.median(c[much > 0.5], 0)).round(2)} brought to the hands' {enc(goal).round(2)}, {(much > 0.5).mean() * 100:.0f}% of the arm is skin; wrists by {ratio[end].min(0).round(2)} to {ratio[end].max(0).round(2)}")
    return pics


def join(at, headfolder, out, pixels="4096", hairfolder=None):
    from face import store
    from face.contract import Look, Part

    tall, pixels = 1800.0, int(pixels)
    parts, looks, about = store.load(Path(headfolder) / "stored")
    d = np.load(at / "scan.npz")
    floor = float(d["floor"])
    face = parts[0]
    whole_face = Part("face", face.verts.copy(), face.faces, face.tex, "skin")
    nw = face.weights.get("neck", np.zeros(len(face.verts)))
    bare = bared_neck(d)
    if not bare:
        face.verts = neck_to(face, nw, d["rim"])
    v, faces, tex, weights = low_mesh(at)
    pics = np.load(at / "pictures.npz")
    rims = {"left": d["cuffLeft"], "right": d["cuffRight"]}
    about_hands = json.loads((at / "hands.json").read_text())
    v, faces, tex, weights = hands.bared(v, faces, tex, weights, rims, about_hands)
    gloves, looks_of_hands, seams = hands.parts(at, rims)
    hands.met(v, rims, seams)
    motion = {**hang(v, weights, json.loads((at / "job.json").read_text())["bones"]), "plumb": 1.0, "gather": 1.0}
    v, faces, tex, weights = cuffed(v, faces, tex, weights, pics["colour"], about_hands)
    # nothing of the old hands is left for the hands' bones to hold: a sleeve goes with the arm, a bare wrist also with the hand
    for side in ("left", "right"):
        old = sum(weights.pop(n) for n in [n for n in weights if n.startswith(side) and any(q in n for q in ("Hand", "Thumb", "Index", "Middle", "Ring", "Little"))])
        a = about_hands[side]
        share = hands.held((v - a["wrist"]) @ np.array(a["frame"])[0] / a["size"]) if a["bare"] else 0
        both = old + weights[f"{side}LowerArm"]
        weights[f"{side}LowerArm"], weights[f"{side}Hand"] = both * (1 - share), both * share
    subject = json.loads((Path(headfolder) / "subject.json").read_text())
    base, wish = subject.get("base"), subject.get("asked")
    if bare:
        v, faces, tex, weights, ring = necks.joined(face, v + (0, floor, 0), faces, tex, weights, *bare, naked=bool(base))
    else:
        v, faces, tex, weights = lining(v + (0, floor, 0), faces, tex, weights, face, pics["colour"])
    body = Part("body", v, faces, tex, "body")
    # four bones a corner at most, as games hold them
    names = list(weights)
    w = np.stack([weights[n] for n in names], 1)
    w[w < np.sort(w, 1)[:, -4:-3]] = 0
    w /= np.maximum(w.sum(1, keepdims=True), 1e-9)
    body.weights = {n: w[:, j] for j, n in enumerate(names)}
    tone = json.loads((Path(headfolder) / "look.json").read_text()).get("tone")
    if tone:  # face, arms and hands to one skin colour
        looks["skin"].pictures["colour"] = toned(looks["skin"].pictures["colour"], tone, **({"much": 1.0, "most": 2.4} if base else {}))  # a bare body has that very tone
    naked = None
    if tone and base:
        rgb = lambda h: [int(h[j : j + 2], 16) / 255 for j in (1, 3, 5)]  # noqa: E731
        pics = {k_: pics[k_].astype(np.float32) for k_ in ("colour", "normal", "surface")}
        starts = {n: np.array(q[0]) + (0, floor, 0) for n, q in json.loads((at / "job.json").read_text())["bones"].items()}
        naked = necks.evened(pics, body, rgb(tone), rgb(base) if isinstance(base, str) else None, starts, v[ring][:, 1].min() if bare else 0.0, chest=" bra " in subject["worn"], wish=wish)
    if tone and any(about_hands[side]["bare"] for side in ("left", "right")):  # bare arms and the hands on them
        was = pics["colour"], pics["surface"]
        pics = bare_skin(body, pics, looks_of_hands, at, about_hands, rims, floor, tone, plain=bool(base), wish=wish)
        if naked is not None:  # underwear close to an arm is none of it
            pics = dict(pics)
            for k_, x in zip(("colour", "surface"), was):
                m = naked if len(x) == len(naked) else naked[:: len(naked) // len(x), :: len(naked) // len(x)]
                pics[k_] = np.asarray(pics[k_], np.float32) * m[..., None] + x * (1 - m[..., None])
    if bare:
        pics = {k_: pics[k_].astype(np.float32) for k_ in ("colour", "normal", "surface")}
        wiped = necks.tones(pics, body, v[ring], whole_face, looks["skin"].pictures, *bare, bare=naked)
    if naked is not None and wish and wish["marks"]:
        marked(wish["marks"], pics, body, looks["skin"].pictures, whole_face, wiped if bare else None, looks_of_hands, at, about_hands, starts, naked)
    if hairfolder:
        import strands

        more, their = strands.parts(Path(hairfolder))
        strands.follow(more[0], whole_face.verts, face.verts)
        strands.clear(more[0], body, face.verts)
        looks["skin"].pictures["colour"] = strands.roots(Path(hairfolder), looks["skin"].pictures["colour"].astype(np.float32), whole_face)
        parts += more
        looks.update(their)
    parts += [body, gloves]
    gloves.verts = gloves.verts + (0, floor, 0)
    skin_like = {} if about_hands["style"]["gloved"] else {"subsurface": looks["skin"].subsurface, "ior": looks["skin"].ior}
    looks["hands"] = Look(pictures=looks_of_hands, name="hands", **skin_like)
    looks["body"] = Look(two_sided=True, ior=looks["skin"].ior if base else 1.45, pictures={k_: pics[k_].astype(np.float32) for k_ in ("colour", "normal", "surface")}, name="body")
    half = lambda x: (x[::2, ::2] + x[1::2, ::2] + x[::2, 1::2] + x[1::2, 1::2]) / 4  # noqa: E731
    for name, k_ in [(n, k_) for n, q in looks.items() if q.pictures for k_ in q.pictures]:  # shine and shade need no more than 2048
        x = looks[name].pictures[k_]
        most = min(pixels, 2048) if k_ == "surface" else pixels
        while x is not None and len(x) > most:
            x = looks[name].pictures[k_] = half(np.asarray(x, np.float32))
    job = json.loads((at / "job.json").read_text())
    size = tall / (max(p.verts[:, 1].max() for p in parts) - floor)
    bones = {n: (np.array(a) * size, np.array(b) * size, p) for n, (a, b, p) in job["bones"].items()}
    for p in parts:
        p.verts = (p.verts - (0, floor, 0)) * size
        p.shapes = {k_: s * size for k_, s in p.shapes.items()}
    marks_ = {k_: (np.array(m, float) - (0, floor, 0)) * size for k_, m in about["marks"].items()}
    store.save(out, parts, looks, bones, marks_, about["checks"], {**about["made_from"], "size": size, "floor": floor}, bottom=0.0, stand=-0.08, motion=motion, ring=[int(i) for i in ring] if bare else [])
    print(f"join: {sum(p.triangles() for p in parts)} triangles, {len(bones)} bones, {tall / 10:.0f} cm")


def marked(marks, pics, body, head, face, wiped, their, at, about, bones, naked):
    """Freckles, scars, scales, the lines of age and all the rest that was asked for: over the body where it is bare, over the last of the neck where the head's
    own was wiped off, and over the hands."""
    import skinmarks

    from face.maths import triangles

    tris = triangles(body.faces)
    skin = skinmarks.Skin(np.concatenate([body.verts, face.verts]), np.concatenate([tris, triangles(face.faces) + len(body.verts)]), marks, bones)
    if skin.any():
        skinmarks.painted(pics, body.verts, body.faces, body.tex, skin, naked)
        if wiped is not None:
            skinmarks.painted(head, face.verts, face.faces, face.tex, skin, wiped)
    print("skin: asked for: " + ", ".join(f"{k} {m['much']}" for k, m in marks.items()))
    if not about["style"]["gloved"]:
        hv, hf, ht, _, _, _ = hands.load(at)
        hv = np.asarray(hv, float) * float(np.mean([about[side]["size"] for side in ("left", "right")]))
        skin = skinmarks.Skin(hv, triangles(hf), marks)
        if skin.any():
            skinmarks.painted(their, hv, hf, ht, skin, 0.6)
    uv = np.array(body.tex, float)
    room = (np.clip(uv, 0, 1 - 1e-6) * len(naked)).astype(int)
    seen = np.zeros(len(body.verts), bool)
    seen[tris.ravel()] = True
    free = np.where(seen, 1.0, 0.0)
    np.minimum.at(free, tris.ravel(), naked[room[..., 1], room[..., 0]].ravel())
    skinmarks.placed(pics, body, marks, bones, naked, free)


def hang(v, weights, bones):
    """How this body's arms hang at rest: as near to it as the clothes let them (cloth gives way a little), the forearm straight down again. Degrees, for face/motion.py."""
    trunk = sum(weights[n] for n in ("hips", "spine", "chest", "upperChest", "leftUpperLeg", "rightUpperLeg")) > 0.6
    out = []
    for side, s in (("left", 1), ("right", -1)):
        a, b, c = (np.array(bones[side + n][0]) for n in ("UpperArm", "LowerArm", "Hand"))
        near = trunk & (v[:, 0] * s > 0) & (np.abs(v[:, 2] - a[2]) < 90)
        level = np.arange(0, a[1] + 100, 20.0)
        edge = np.array([np.percentile(q, 80) if len(q := v[near & (np.abs(v[:, 1] - y) < 15), 0] * s) > 4 else 0 for y in level])
        beside = lambda y: np.interp(y, level, edge)  # noqa: B023, E731
        thick = []
        for name, p, q in (("UpperArm", a, b), ("LowerArm", b, c)):
            far, t = hands.segments(v[weights[side + name] > 0.6], p, q)
            thick.append([np.percentile(far[np.abs(t - f) < 0.12], 75) if (np.abs(t - f) < 0.12).any() else 40 for f in (0.6, 0.8, 1.0)])
        l1, l2, x = np.linalg.norm(b - a), np.linalg.norm(c - b), a[0] * s
        way = lambda d: np.array([np.sin(np.radians(d)), -np.cos(np.radians(d))])  # noqa: E731
        top = np.array([x, a[1]])
        upper = next((d for d in np.arange(4, 26, 0.5) if all(((p := top + way(d) * l1 * f)[0] - 0.62 * r) >= beside(p[1]) for f, r in zip((0.6, 0.8, 1.0), thick[0]))), 26)
        elbow = top + way(upper) * l1
        lower = next((d for d in np.arange(-4, upper, 0.5) if all(((p := elbow + way(d) * l2 * f)[0] - 0.75 * r) >= beside(p[1]) for f, r in zip((0.6, 0.8, 1.0, 1.35), (*thick[1], 32)))), upper)
        out.append((float(upper), float(lower)))
    upper, lower = np.max(out, 0)
    print(f"join: the arms hang {upper:.0f} degrees out, the forearms {lower:.0f}")
    return {"flare": upper - 7, "hang": upper - lower, "elbow": 6.0, "pronate": 16.0}


def outer(at, v, t):
    """What the thinning gets: the outside only."""
    stay = skin.seen_only(v, t)
    used = np.unique(t[stay])
    new = np.full(len(v), -1)
    new[used] = np.arange(len(used))
    write_ply(at / "scan.ply", v[used], new[t[stay]])
    print(f"scan: {(~stay).mean() * 100:.0f}% of its triangles lie hidden inside and are left out")


def write_ply(path, v, t):
    with open(path, "wb") as f:
        f.write(f"ply\nformat binary_little_endian 1.0\nelement vertex {len(v)}\nproperty float x\nproperty float y\nproperty float z\nelement face {len(t)}\nproperty list uchar int vertex_indices\nend_header\n".encode())
        f.write(np.asarray(v, "<f4").tobytes())
        a = np.empty(len(t), [("n", "u1"), ("i", "<i4", 3)])
        a["n"], a["i"] = 3, t
        f.write(a.tobytes())


if __name__ == "__main__":
    start, at = time.time(), Path(sys.argv[1])
    at.mkdir(parents=True, exist_ok=True)
    globals()[sys.argv[2]](at, *sys.argv[3:])
    print(f"{sys.argv[2]}: {time.time() - start:.0f} s")
