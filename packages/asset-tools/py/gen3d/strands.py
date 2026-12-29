"""Hair out of a generated head, as cards of single strands laid the way the pictures show them.

    strands.py folder see   head-with-hair.glb            its pictures from all sides are asked for (jobs.json), each also with the hair in flat green
    strands.py folder grow  headfolder front.png green.png  the cards: where hair is, which way it lies and its colours all come from the pictures

The generated form only says where the outside of the hair is. The strands follow what the pictures show: in each of them the direction of
the strands is read, put onto the form and made one field with all the others; cards are led along that field, in layers, and end hair by hair."""

import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

import fit
import gl
import marks
import raw

GREEN = "Edit the picture: paint all of the scalp hair as one flat, solid, pure green area (#00ff00), without strands, shine or shading, with exactly the outline the hair has. Eyebrows, eyelashes, beard, skin, ears, clothes and background stay exactly as they are. Same camera, same position and size."
VIEWS = {"half-left": (50, 5, "three-quarter view from the front left"), "half-right": (-50, 5, "three-quarter view from the front right"), "side-left": (92, 5, "side view, facing the left edge of the picture"),
         "side-right": (-92, 5, "side view, facing the right edge of the picture"), "back-left": (140, 5, "three-quarter view from behind"), "back-right": (-140, 5, "three-quarter view from behind"), "back": (180, 5, "seen exactly from behind"),
         "over-back": (180, 58, "seen from behind and high above, looking down on the crown"), "over-front": (0, 52, "seen from the front and high above, looking down on the top of the hair")}
LIFT = (1.3, 10.0)  # of L, times and plus: a picture of hair is dark with its own shade; in the engine the strands cast that themselves
ACROSS, ALONG = 9.0, 3.0  # dots of the picture for each millimetre of a card


def step(a, b, x):
    x = np.clip((x - a) / (b - a), 0, 1)
    return x * x * (3 - 2 * x)


def unit(x):
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-9)


def dot(a, b):
    return (a * b).sum(-1)


# --- the pictures -----------------------------------------------------------------------------------------------------

def camera(name, about):
    turn, up, _ = VIEWS[name]
    return gl.camera(turn, up, np.array(about["centre"]), about["tall"] / 2 / np.tan(np.radians(9)), 18.0, 2 / 3)


def see(at, model):
    v, t, c = raw.load(model, True)
    c = np.clip(np.nan_to_num(c), 0, 1)
    keep = v[:, 1] > v[:, 1].min() + 0.15 * np.ptp(v[:, 1])  # the block that closed the bust (raw.plug)
    t = t[keep[t].all(1)]
    used = np.unique(t)
    new = np.full(len(v), -1)
    new[used] = np.arange(len(used))
    v, t, c = v[used], new[t], c[used]
    enc = np.clip(c, 0, 1) ** (1 / 2.2)
    m = gl.Mesh(v, t, colour=enc)
    lo, hi = v.min(0), v.max(0)
    p, w = marks.on_mesh(m, {"centre": (lo + hi) / 2, "distance": (hi[1] - lo[1]) / 2 / 0.92 / np.tan(np.radians(10)), "fov": 20.0}, angles=(0,), colours=True)
    eyes = p[marks.LEFT_EYE].mean(0), p[marks.RIGHT_EYE].mean(0)
    k = np.linalg.norm(eyes[0] - eyes[1]) / 64
    p, w = marks.on_mesh(m, {"centre": (eyes[0] + eyes[1]) / 2 + np.array([0, -28, -40]) * k, "distance": 1000 * k, "fov": 17.0}, colours=True)
    top, chin = v[:, 1].max(), p[152][1]
    head = v[v[:, 1] > chin]
    low = max(chin - 95 * k, v[:, 1].min())
    tall = max(top - low, 1.5 * np.ptp(head[:, 2]), 1.5 * np.ptp(head[:, 0])) * 1.06
    about = {"centre": [float((eyes[0] + eyes[1])[0] / 2), float(top + 0.03 * tall - tall / 2), float((head[:, 2].min() + head[:, 2].max()) / 2)], "tall": float(tall), "k": float(k)}
    np.savez(at / "raw.npz", v=v.astype("f4"), t=t.astype("i4"), c=c.astype("f4"), p=p, w=w)
    (at / "views.json").write_text(json.dumps(about))
    ask, jobs = json.loads((at / "look.json").read_text())["ask"], []
    for name, (_, _, says) in VIEWS.items():
        cam = camera(name, about)
        b = m.draw(cam, (2048, 3072))
        im = np.where(b["mask"][..., None], np.clip(b["col"] * (0.5 + 0.5 * gl.clay(b, cam, colour=(0.8,) * 3) / 255.0), 0, 1), 1.0)
        Image.fromarray((im * 255).astype(np.uint8)).resize((1024, 1536), Image.LANCZOS).save(at / f"{name}-render.png")
        jobs.append({"out": str(at / f"{name}.png"), "like": [str(at / f"{name}-render.png")], "size": [1024, 1536], "seed": 1, "prompt": ask.replace("VIEW", says)})
    jobs += [{"out": str(at / f"{name}-green.png"), "like": [str(at / f"{name}.png")], "size": [640, 960], "seed": 1, "prompt": GREEN} for name in VIEWS]
    (at / "jobs.json").write_text(json.dumps(jobs, indent=1))
    print(f"strands: {len(v)} corners, {len(VIEWS)} sides to be drawn")


def green(picture, plain):
    """0..1: what the painter filled with green. `plain`: the picture before, which may hold green of its own."""
    much = lambda im: im[..., 1].astype(np.float32) - np.maximum(im[..., 0], im[..., 2])  # noqa: E731
    return np.clip((much(picture) - np.maximum(much(plain), 0) - 40) / 70, 0, 1)


def lie(grey, fine=1.0, wide=3.5):
    """Which way the strands lie at each dot of a picture, as (cos 2a, sin 2a) (a from the right, anticlockwise), and how clearly, 0..1."""
    g = cv2.GaussianBlur(grey.astype(np.float32), (0, 0), fine)
    gx, gy = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3), -cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3)
    xx, yy, xy = (cv2.GaussianBlur(q, (0, 0), wide) for q in (gx * gx, gy * gy, gx * gy))
    c, s = yy - xx, -2 * xy  # across the slope, not up it
    much = np.sqrt(c * c + s * s)
    clear = much / np.maximum(xx + yy, 1e-6) * step(4, 60, np.sqrt(xx + yy))
    return np.dstack([c / np.maximum(much, 1e-6), s / np.maximum(much, 1e-6), clear]).astype(np.float32)


class View:
    """One picture of the head with hair, and its camera in the space of the raw form."""

    def __init__(self, name, cam, picture, mask, mesh):
        self.name, self.cam = name, cam
        self.h, self.w = picture.shape[:2]
        self.lab = cv2.cvtColor(picture.astype(np.float32) / 255, cv2.COLOR_RGB2LAB)
        self.mask = mask.astype(np.float32)
        self.lie = lie(cv2.cvtColor(picture, cv2.COLOR_RGB2GRAY))
        self.lie[..., 2] *= cv2.erode(self.mask, np.ones((9, 9), np.uint8))  # not along its outline
        b = mesh.draw(cam, (self.w, self.h))
        far = gl.project(b["pos"].reshape(-1, 3), cam, (self.w, self.h))[1].reshape(self.h, self.w)
        self.depth = np.where(b["mask"], far, 1e9).astype(np.float32)

    def read(self, image, xy):
        x = xy.astype(np.float32) - 0.5
        n = -(-len(x) // 8192) * 8192
        x = np.pad(x, ((0, n - len(x)), (0, 0))).reshape(-1, 8192, 2)
        out = cv2.remap(image, x[..., 0], x[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        return out.reshape(n, *image.shape[2:])[: len(xy)]

    def on(self, p, n, slack):
        """Where the points are in the picture and how well it sees them."""
        xy, far = gl.project(p, self.cam, (self.w, self.h))
        ok = (xy[:, 0] > 2) & (xy[:, 0] < self.w - 3) & (xy[:, 1] > 2) & (xy[:, 1] < self.h - 3)
        look = unit(self.cam["eye"] - p)
        face = np.clip(dot(n, look), 0, 1)
        near = cv2.dilate(np.where(self.depth < 1e8, self.depth, 0), np.ones((3, 3), np.uint8))
        return xy, face**2 * step(0.1, 0.35, face) * ok * (self.read(near, xy) + slack > far)


# --- the form ---------------------------------------------------------------------------------------------------------

def points(v, t, c, size):
    """The form as evenly spread points with calm normals."""
    n = gl.normals(v, t)
    key = np.floor((v - v.min(0)) / size).astype(np.int64)
    dims = key.max(0) + 1
    _, back = np.unique((key[:, 0] * dims[1] + key[:, 1]) * dims[2] + key[:, 2], return_inverse=True)
    count = np.bincount(back)
    mean = lambda a: np.stack([np.bincount(back, a[:, j]) for j in range(3)], 1) / count[:, None]  # noqa: E731
    p, n = mean(v), unit(mean(n))
    near = cKDTree(p).query(p, k=24, workers=-1)[1]
    return p, unit(n[near].mean(1))


def seat(p, n, hair, face, fn, at, head):
    """From the raw hair head to ours: by the marks of the face, then surface on surface (both show the same face), and as deep as the ears say
    and as leaves the hair room over the scalp. Returns a function."""
    d = np.load(at / "raw.npz")
    placed, scan = np.load(head / "placed.npz"), np.load(head / "scan.npz")
    trust = (d["w"] * scan["w"])[marks.FACE] + 1e-4
    go, k, _ = fit.similarity(d["p"][marks.FACE], placed["p"][marks.FACE], trust)
    start, by = scan["deepen"]
    start = float((placed["middle"] + (placed["x"] - placed["middle"])[2] * start)[2])
    bare = np.nonzero(hair < 0.1)[0][::3]
    front = np.nonzero((face[:, 2] > -75) & (face[:, 1] < 40) & (face[:, 1] > -140))[0]
    front = front[np.random.default_rng(1).permutation(len(front))[:5000]]
    side = np.nonzero((face[:, 2] < start - 15) & (face[:, 2] > start - 110) & (face[:, 1] < 25) & (face[:, 1] > -110) & (np.abs(fn[:, 0]) > 0.3))[0]
    back = np.nonzero(hair > 0.8)[0][::25]
    scalp = cKDTree(face)

    def worth(b, q):
        """How far our skin beside the face is from theirs, and how much of the hair would lie under the scalp."""
        near = np.minimum(cKDTree(fit.deepen(q[bare], start, b)).query(face[side])[0], 10).mean()
        h = fit.deepen(q[back], start, b)
        _, j = scalp.query(h)
        return near + 0.5 * np.clip(5 - dot(h - face[j], fn[j]), 0, 15).mean() + 6 * abs(b - by)

    b = by
    for turn in range(4):
        for _ in range(12):
            q = fit.deepen(go(p[bare]), start, b)
            far, j = cKDTree(q).query(face[front])
            ok = far < max(np.percentile(far, 75), 0.5)
            # wanted: where the bare head has this place, before it is made deeper
            want = face[front][ok].copy()
            want[:, 2] += go(p[bare][j[ok]])[:, 2] - q[j[ok], 2]
            go, k, _ = fit.similarity(p[bare][j[ok]], want)
        q = go(p)
        b = min(np.arange(0.7, 1.31, 0.03), key=lambda x: worth(x, q))
    print(f"strands: the head with hair is {k:.1f} mm a unit, made {b:.2f} times as deep (the bare one {by:.2f}); its face then lies {np.median(far):.1f} mm from ours")
    return lambda x: fit.deepen(go(x), start, b)


def settle(p, skinny, face, fn):
    """The last millimetres: where the head with hair shows skin, that skin comes to lie on ours, and the hair beside it goes along."""
    some = np.nonzero(skinny)[0]
    some = some[np.random.default_rng(2).permutation(len(some))[:6000]]
    d, i = cKDTree(face).query(p[some], k=1)
    ok = d < 16
    some, i = some[ok], i[ok]
    move = dot(face[i] - p[some], fn[i])[:, None] * fn[i]
    tree = cKDTree(p[some])

    def go(x):
        d, j = tree.query(x, k=60, workers=-1)
        w = np.exp(-((d / 14) ** 2) / 2) + 1e-12
        return (move[j] * w[..., None]).sum(1) / (w.sum(1, keepdims=True) + 0.4)

    return go


def one_way(p, o, sure, prior):
    """The field's lines get an arrow, from the root to the tip: neighbours agree, and all together point away from the crown."""
    import scipy.sparse as sp
    from scipy.sparse.csgraph import breadth_first_order, minimum_spanning_tree

    d, j = cKDTree(p).query(p, k=9, workers=-1)
    i = np.repeat(np.arange(len(p)), 8)
    j, d = j[:, 1:].ravel(), d[:, 1:].ravel()
    alike = dot(o[i], o[j])
    cost = 1.0001 - np.abs(alike) * np.sqrt(sure[i] * sure[j]) + 0.02 * d
    tree = minimum_spanning_tree(sp.csr_matrix((cost, (i, j)), (len(p),) * 2))
    tree = tree + tree.T
    sign = np.zeros(len(p))
    while (sign == 0).any():
        root = int(np.nonzero(sign == 0)[0][0])
        order, before = breadth_first_order(tree, root, directed=False)
        sign[root] = 1
        for a in order[1:]:  # each takes the arrow of the one it hangs on
            sign[a] = sign[before[a]] * (1 if o[a] @ o[before[a]] >= 0 else -1)
        if (sign[order] * dot(o[order], prior[order]) * sure[order]).sum() < 0:
            sign[order] *= -1
    A = sp.csr_matrix((alike * np.sqrt(sure[i] * sure[j]), (i, j)), (len(p),) * 2)
    A = A + A.T
    lead = dot(o, prior)
    for _ in range(60):
        new = np.sign(A @ sign + 0.5 * lead + 0.3 * sign)
        new[new == 0] = 1
        if (new == sign).all():
            break
        sign = new
    return o * sign[:, None]


# --- the cards --------------------------------------------------------------------------------------------------------

class Field:
    """What is known at every place on the hair's outside."""

    def __init__(self, p, n, o, hair, high, raw_):
        self.p, self.n, self.o, self.hair, self.high, self.raw = p, n, o, hair, high, raw_
        self.tree = cKDTree(p)

    def at(self, x, k=14, wide=1.8):
        d, j = self.tree.query(x, k=k, workers=-1)
        w = np.exp(-((d / wide) ** 2) / 2) + 1e-9
        w /= w.sum(1, keepdims=True)
        return j, w, d[:, 0]

    def mean(self, a, j, w):
        return (a[j] * (w if a.ndim == 1 else w[..., None])).sum(1)


def trace(f, start, length, pace=2.0):
    """Lines of points led along the field from `start`, `length` mm long, both ways. They end where the hair ends. Returns places (n, steps, 3)
    and which of them are there."""
    half = [length * 0.5, length * 0.5]
    parts = []
    for way, far in zip((-1, 1), half):
        steps = int(np.ceil(far.max() / pace))
        j, w, _ = f.at(start)
        pos, go = start.copy(), unit(f.mean(f.o, j, w)) * way
        alive, out, ok = np.ones(len(start), bool), [], []
        last = f.mean(f.n, j, w)
        for s in range(steps):
            x = pos + go * pace
            j, w, near = f.at(x)
            o = f.o[j] * np.sign(dot(f.o[j], go[:, None]))[..., None]
            n = unit(f.mean(f.n, j, w))
            x = x - dot(x - f.mean(f.p, j, w), n)[:, None] * n
            new = unit(0.4 * go + 0.6 * (o * w[..., None]).sum(1))
            new = unit(new - dot(new, n)[:, None] * n)
            alive &= (near < 3.5) & (dot(new, go) > 0.72) & (dot(n, last) > 0.72) & (f.mean(f.hair, j, w) > 0.42) & ((s + 1) * pace <= far)
            pos, go, last = np.where(alive[:, None], x, pos), np.where(alive[:, None], new, go), np.where(alive[:, None], n, last)
            out.append(pos.copy()), ok.append(alive.copy())
        parts.append((np.stack(out, 1), np.stack(ok, 1)))
    (a, oa), (b, ob) = parts
    return np.concatenate([a[:, ::-1], start[:, None], b], 1), np.concatenate([oa[:, ::-1], np.ones((len(start), 1), bool), ob], 1)


def even(line, count):
    """`count` places at even distances along one line."""
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    return np.stack([np.interp(np.linspace(0, s[-1], count), s, line[:, k]) for k in range(3)], 1), s[-1]


LAYERS = (  # name, how deep in the hair (of its height, and mm), width, cover, how full of strands, how bright, share of the length
    ("under", 0.42, 0.9, 8.5, 1.5, 1.35, 0.50, 0.9),
    ("middle", 0.20, 0.5, 6.5, 1.7, 0.95, 0.74, 1.0),
    ("top", 0.03, 0.0, 5.5, 2.1, 0.62, 1.0, 1.0),
    ("wisps", -0.03, -0.7, 5.0, 0.30, 0.13, 1.05, 0.9),
)


def lay(f, rng):
    """All cards: for each its middle line, normals, how much hair grows along it, layer and width."""
    out = []
    area = np.pi * np.median(cKDTree(f.p).query(f.p[::50], k=2)[0][:, 1]) ** 2  # only its sum matters, and that is measured below
    grid = 4.0
    key = np.unique(np.floor(f.p / grid).astype(int), axis=0, return_index=True)[1]
    area = len(key) * grid * grid * 0.72  # cells a surface goes through, for each square millimetre of it
    grown = f.hair > 0.5
    share = grown.mean() * area
    long_ = np.clip(9 + 2.6 * f.high, 11, 75)
    if (f.high > 45).mean() > 0.08:  # hanging hair
        long_ = np.where(f.high > 30, 110.0, long_)
    f.long = long_
    for number, (name, deep, plus, wide, cover, full, bright, part) in enumerate(LAYERS):
        w = grown / long_
        mean_long = grown.sum() / w.sum()
        count = int(cover * share / (wide * mean_long * part * 0.8))
        picked = rng.choice(len(f.p), count, p=w / w.sum())
        # spread out: of many tries those are kept that are far from the others
        lines, ok = trace(f, f.p[picked], long_[picked] * part * rng.uniform(0.75, 1.25, count))
        for i, (line, there) in enumerate(zip(lines, ok)):
            line = line[there]
            size = np.linalg.norm(np.diff(line, axis=0), axis=1).sum()
            if size < (5 if f.high[picked[i]] < 6 else 9):
                continue
            out.append((number, line, size, picked[i]))
        print(f"strands: {name}: {count} cards of {wide} mm, {mean_long * part:.0f} mm long on average")
    return out


def comb(rng, wide, size, full, hair, tip, root):
    """One card's strands. `hair`: how much hair grows along both its sides (rows, 2). Returns how much covers each dot, and how each strand is turned to the light.
    `tip`, `root`: whether it ends there because the hair ends."""
    rows, cols = max(int(size * ALONG), 4), int(wide * ACROSS)
    count = max(int(wide * full * 6.5), 2)
    y = np.linspace(0, 1, rows)
    x0 = (rng.beta(1.6, 1.6, count) if full < 1.2 else rng.uniform(0, 1, count)) * (wide - 0.3) + 0.15
    locks = np.sort(rng.uniform(0.1, 0.9, max(int(wide / 1.6), 1))) * wide
    lock = locks[np.abs(x0[:, None] - locks[None]).argmin(1)]
    pull = rng.uniform(0.1, 0.65, count)[:, None] * y[None] ** 1.6
    sway = rng.normal(0, 0.16, (count, 3))
    phase = rng.uniform(0, 6.28, (count, 1))
    x = x0[:, None] * (1 - pull) + lock[:, None] * pull + sway[:, :1] * np.sin(y[None] * 3.0 + phase) + sway[:, 1:2] * 0.5 * np.sin(y[None] * 7.0 + phase * 2)
    # it starts and ends by itself, each strand where it likes; near the hair's end where the hair grows thin
    first = rng.uniform(0, 0.16, count) ** 1.0 * (0.6 if root else 1.4)
    last = 1 - rng.uniform(0, 1, count) ** (0.9 if tip else 1.5) * (0.6 if tip else 0.34)
    thin = rng.uniform(0.02, 0.9, count)
    grows = hair[None, :, 0] * (1 - x / wide) + hair[None, :, 1] * (x / wide) > thin[:, None]
    half = rng.uniform(0.075, 0.13, count)[:, None] * (1.25 if full > 1.2 else 1)
    left, right = (y[None] - first[:, None]) * size, (last[:, None] - y[None]) * size
    half = half * np.clip(left / 1.5, 0, 1) * np.clip(right / 7.0, 0, 1) ** 0.6 * (left > 0) * (right > 0)
    grows = cv2.blur(grows.astype(np.float32), (7, 1))
    half = half * np.clip(grows * 1.5 - 0.25, 0, 1)
    at = (np.arange(cols) + 0.5) / ACROSS
    alpha, turn, tone = np.zeros((rows, cols), np.float32), np.zeros((rows, cols), np.float32), np.ones((rows, cols), np.float32)
    light = rng.normal(1, 0.15, count)
    for i in rng.permutation(count):
        off = at[None] - x[i][:, None]
        cover = np.clip((half[i][:, None] - np.abs(off)) * ACROSS + 0.5, 0, 1) * (half[i][:, None] > 0.02)
        use = cover > 0.35
        turn = np.where(use, np.clip(off / np.maximum(half[i][:, None], 0.05), -1, 1), turn)
        tone = np.where(use, light[i], tone)
        alpha = np.maximum(alpha, cover)
    return alpha, turn, tone


def grow(at, headfolder, front, front_green):
    from face import store
    from face.maths import triangles as tri

    rng, clock = np.random.default_rng(7), time.time()
    say = lambda x: print(f"strands: {time.time() - clock:4.0f} s  {x}")  # noqa: E731
    headfolder, about = Path(headfolder), json.loads((at / "views.json").read_text())
    d = np.load(at / "raw.npz")
    v, t = d["v"].astype(float), d["t"]
    k = about["k"]
    mesh = gl.Mesh(v, t)
    views = []
    load = lambda p, size=None: np.asarray(Image.open(p).convert("RGB") if size is None else Image.open(p).convert("RGB").resize(size, Image.LANCZOS))  # noqa: E731
    cam = gl.camera(0, 0, (0, 0, 0), 1.1 * 0.5 / np.tan(np.radians(10)), 20.0, 1.0)  # the one the 3D model was shown
    pic = load(front, (1536, 1536))
    views.append(View("front", cam, pic, green(load(front_green, (1536, 1536)), pic), mesh))
    for name in VIEWS:
        pic = load(at / f"{name}.png")
        views.append(View(name, camera(name, about), pic, green(load(at / f"{name}-green.png", pic.shape[1::-1]), pic), mesh))
    say(f"{len(views)} pictures, hair covers {', '.join(f'{x.name} {x.mask.mean() * 100:.0f}%' for x in views)}")
    p, n = points(v, t, None, 0.8 * k)
    # what every picture says of every point
    W, M, T = np.zeros(len(p)), np.zeros(len(p)), np.zeros((len(p), 3, 3))
    spots = [x.on(p, n, 3 * k) for x in views]
    most = np.max([w for _, w in spots], 0)
    for x, (xy, w) in zip(views, spots):
        w = w * (w / np.maximum(most, 1e-6)) ** 3 * (0.1 if x.name == "over-back" else 1)  # no two pictures part the hair alike: the one that sees a place best is followed there
        W += w
        M += w * x.read(x.mask, xy)
        c2, s2, clear = x.read(x.lie, xy).T
        a = np.arctan2(s2, c2) / 2
        r = x.cam["view"][:3, :3]
        flat = np.cos(a)[:, None] * r[0] + np.sin(a)[:, None] * r[1]
        along = unit(np.cross(np.cross(unit(p - x.cam["eye"]), flat), n))
        T += (w * clear)[:, None, None] * along[:, :, None] * along[:, None, :]
    seen = W > 0.03
    hair = np.where(seen, M / np.maximum(W, 1e-6), 0)
    # the form was made from the front picture: the skin that one sees is bare, whatever a picture drawn later puts over it
    xy, w = spots[0]
    plain = w > 0.35
    hair[plain] = np.minimum(hair[plain], step(0.05, 0.6, views[0].read(views[0].mask, xy[plain])))
    # what no picture shows (under locks, behind ears) is as its neighbours are, if they are near
    near, i = cKDTree(p[seen]).query(p, k=8, workers=-1)
    gone = near[:, 0] > 5 * k
    hair = np.where(seen, hair, hair[seen][i].mean(1))
    p, n, hair, T = p[~gone], n[~gone], hair[~gone], T[~gone]
    if (hair > 0.5).mean() < 0.02:
        print("strands: next to none grows on this head")
        return
    tree = cKDTree(p)
    near, i = tree.query(p, k=48, workers=-1)
    soft = np.exp(-((near / (2.4 * k)) ** 2) / 2)
    hair = (hair[i] * soft).sum(1) / soft.sum(1)
    for _ in range(4):
        T = np.einsum("ijkl,ij->ikl", T[i], soft / soft.sum(1, keepdims=True))
        T = 0.5 * T + 0.5 * T / np.maximum(np.trace(T, axis1=1, axis2=2), 1e-4)[:, None, None] * 0.1
    val, vec = np.linalg.eigh(T)
    o, sure = vec[:, :, 2], np.clip((val[:, 2] - val[:, 1]) / np.maximum(val[:, 2], 1e-9), 0.02, 1)
    say(f"{len(p)} points, {(hair > 0.5).mean() * 100:.0f}% of them hair, the strands' way is {np.median(sure[hair > 0.5]):.2f} sure")
    # --- into the finished head's space
    parts, _, _ = store.load(headfolder / "stored")
    skin = parts[0]
    st = tri(skin.faces)
    what = skin.names()
    fn = gl.normals(skin.verts, st)
    outside = np.isin(what, ("skin", "ear", "muzzle"))
    face, fn = skin.verts[outside], fn[outside]
    ear = what[outside] == "ear"
    go = seat(p, n, hair, face, fn, at, headfolder)
    q = go(p)
    shift = settle(q, (hair < 0.1) & (q[:, 1] > -190), face, fn)
    whole = lambda x: (lambda y: y + shift(y))(go(x))  # noqa: E731
    q = whole(p)
    e = 0.6 * k
    way = unit(whole(p + o * e) - whole(p - o * e))
    other = np.cross(n, o)
    nn = unit(np.cross(way, whole(p + other * e) - whole(p - other * e)))
    nn *= np.sign(dot(nn, unit(go(p + n * e) - go(p))))[:, None]
    # how high over the scalp
    bald = cKDTree(face[~ear])
    j = bald.query(q, k=6, workers=-1)[1]
    fm = unit(fn[~ear][j].mean(1))
    high = dot(q[:, None] - face[~ear][j], fm[:, None]).mean(1)
    # a gap no wider than a thumb on top of the head is a lock's shade or a parting: hair, not a bald spot
    full = hair > 0.5
    if full.any():
        wide = cKDTree(q[full]).query(q)[0] > 8
        inner = cKDTree(q[wide]).query(q)[0] > 8 if wide.any() else np.ones(len(q), bool)
        hair = np.where(inner & (fm[:, 1] > 0.55), np.maximum(hair, 0.75), hair)
    # beside and behind an ear the form knows no gap: what lies nearer to the ear than to the scalp is no hair
    if ear.any():
        by = cKDTree(face[ear]).query(q)[0]
        hair = hair * step(1.5, 4.5, by) * ~((by < 14) & (by < 0.6 * high))
    # a fringe that stands off the forehead has an underside, which grows nothing
    under = dot(nn, fm) < -0.05
    sunk = under & (high < 2) & (q[:, 1] > 20)  # but a dent of the form that goes under the scalp is only a dent
    under &= ~sunk
    nn = np.where(sunk[:, None], fm, nn)
    near, i = cKDTree(q).query(q, k=9, workers=-1)
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import connected_components

    # patches no wider than a finger and not grown together with the rest are scraps: a picture's fringe seen on the forehead below it
    grown = (hair > 0.7) & ~under
    deep = grown & (cKDTree(q[~grown]).query(q)[0] > 3.5) if (~grown).any() else grown
    a, b = np.nonzero(deep[:, None] & deep[i] & (near < 3))
    _, lump = connected_components(csr_matrix((np.ones(len(a)), (a, i[a, b])), (len(q),) * 2), directed=False)
    much = np.bincount(lump[deep], minlength=lump.max() + 1)
    true = deep & (much[lump] > 0.04 * deep.sum())
    far, j = cKDTree(q[deep]).query(q)
    loose = (high > 5) & (cKDTree(face[ear]).query(q)[0] > 15 if ear.any() else True)  # the thin tips of a fringe are none
    hair = np.where(loose, hair, hair * step(9, 6, far) * true[deep][j])
    # and what hangs in the air by itself
    grown = (hair > 0.45) & ~under
    a, b = np.nonzero(grown[:, None] & grown[i] & (near < 2.5))
    _, lump = connected_components(csr_matrix((np.ones(len(a)), (a, i[a, b])), (len(q),) * 2), directed=False)
    hair[grown & (np.bincount(lump)[lump] < 0.02 * grown.sum())] = 0
    # a bare spot of a few centimetres with hair all round it is one the pictures disagree about
    open_ = (hair < 0.5) & ~under & (cKDTree(face[ear]).query(q)[0] > 14 if ear.any() else True)
    a, b = np.nonzero(open_[:, None] & open_[i] & (near < 2.5))
    _, lump = connected_components(csr_matrix((np.ones(len(a)), (a, i[a, b])), (len(q),) * 2), directed=False)
    size = np.bincount(lump)[lump]
    spot = open_ & (size < 0.008 * len(q)) & (q[:, 1] > 20)
    if spot.any() and (hair > 0.6).any():
        rest = ~spot & (~under | (fm[:, 1] < 0.6))
        about_ = cKDTree(q[rest]).query(q[spot], k=24, workers=-1)[1]
        closed = np.bincount(lump[spot], ((hair > 0.5) & ~under)[rest][about_].mean(1), lump.max() + 1) / np.maximum(np.bincount(lump[spot], minlength=lump.max() + 1), 1)
        spot &= closed[lump] > np.where(size < 150, 0.6, 0.8)  # the underside of a fringe is no hair: the forehead just below it stays bare
        hair = np.where(spot, 0.9, hair)
        say(f"{len(np.unique(lump[spot]))} bare spots inside the hair closed")
    # how thick it grows: thin at the edge, and at the nape it takes a finger's breadth to get full
    inside = cKDTree(q[(hair < 0.35) & ~under]).query(q)[0] if (hair < 0.35).any() else np.full(len(q), 99.0)
    if ear.any():
        lobe, top_, at_ = np.percentile(face[ear][:, 1], 10), np.percentile(face[ear][:, 1], 90), np.median(face[ear][:, 2])
    else:
        lobe, top_, at_ = -70.0, 0.0, -90.0
    nape = step((lobe + top_) / 2 + 10, lobe, q[:, 1]) * step(at_, at_ - 30, q[:, 2]) * (np.percentile(q[(hair > 0.6) & (q[:, 2] < at_)][:, 1], 1) > 1.6 * lobe - 0.6 * top_)  # not where long hair hangs
    off = 2.0 * np.maximum(high - 7, 0) * (1 - nape)  # locks that stand off end in their own tips, not at a hairline
    dense = step(0, 1, (inside + off - 5 * nape) / (9 + 15 * nape)) * step(0.3, 0.6, hair)
    hair = np.where(dense < 0.02, np.minimum(hair, 0.3), hair)
    # what stands off has its roots further back than the skin it hangs over
    skinny = (hair < 0.35) & (high < 4) & ~under & (fm[:, 1] < 0.75)
    back = cKDTree((q - fm * high[:, None])[skinny]).query(q - fm * high[:, None])[0] if skinny.any() else np.full(len(q), 99.0)
    root = dense * (1 - step(3, 8, high) * (1 - step(5, 15, back)))
    use = (hair > 0.12) & ~under
    say(f"the hair stands {np.percentile(high[hair > 0.6], 5):.1f} .. {np.median(high[hair > 0.6]):.1f} .. {np.percentile(high[hair > 0.6], 95):.1f} mm off the scalp")
    q, nn, way, hair, high, sure, fm, home, inside, dense, nape, root = (a[use] for a in (q, nn, way, hair, high, sure, fm, p, inside, dense, nape, root))
    # thin at its edge, and never under the scalp
    low = (np.minimum(high, 0.8 + 0.9 * inside) - high) * np.maximum(step(13, 7, high), nape)
    raise_ = np.maximum(0.9 * step(0.3, 0.8, hair) + 3.5 * step(4, 30, inside) - high, 0)
    j = cKDTree(q).query(q, k=40, workers=-1)[1]
    raise_ = np.maximum(raise_, raise_[j].mean(1)) + low[j].mean(1)
    q, high = q + fm * raise_[:, None], high + raise_
    foot = q - fm * high[:, None]
    crown = np.array([0, face[:, 1].max(), np.percentile(face[:, 2], 25)])
    away = q - (crown - (0, 40, 0))
    prior = unit(away - dot(away, nn)[:, None] * nn) * 0.5 + unit(np.array([0, -1.0, 0]) + nn * nn[:, 1:2])
    prior = unit(q - crown - dot(q - crown, nn)[:, None] * nn) + 0.5 * prior
    way = one_way(q, way, sure, prior)
    dense = -np.log(1 - 0.985 * dense) / 4.2  # cards lie five deep, so a tenth of the strands already covers half
    f = Field(q, nn, way, hair, np.maximum(high, 0), home)
    f.dense = dense
    say("the strands have a root and a tip")
    cards = lay(f, rng)
    say(f"{len(cards)} cards laid")
    np.savez(at / "field.npz", p=q.astype("f4"), n=nn.astype("f4"), o=way.astype("f4"), hair=hair.astype("f4"), high=high.astype("f4"), foot=foot.astype("f4"), root=root.astype("f4"))
    build(at, f, cards, views, (face[~ear], fn[~ear], face[ear]), k, rng, say)


def build(at, f, cards, views, bald, k, rng, say):
    face, fn, ear = bald
    scalp, lobes = cKDTree(face), cKDTree(ear if len(ear) else face)
    # one tone for all pictures: the front one's, which is the person's own
    middle = []
    for x in views:
        sure = cv2.erode(x.mask, np.ones((15, 15), np.uint8)) > 0.9
        middle.append(np.median(x.lab[sure], 0) if sure.sum() > 500 else None)
    own = next(m for m in middle if m is not None)
    say(f"its colour is L {own[0]:.0f} a {own[1]:.0f} b {own[2]:.0f}")
    lift = min(own[0] * LIFT[0] + LIFT[1], 88) / max(own[0], 1)
    own = own * (1, 1, 1 if own[2] > 0 else 0.4)  # no hair is blue by itself: that was the studio's light
    fair = float(np.clip((own[0] - 20) / 35, 0, 1)) * 0.5  # light hair glows through: less dark between its locks
    verts, faces, boxes, made = [], [], [], []
    total = 0
    for number, line, size, seed in cards:
        name, deep, plus, wide, _, full, bright, _ = LAYERS[number]
        count = int(np.clip(round(size / 8), 2, 9)) + 1
        mid, size = even(line, count)
        j, w, _ = f.at(mid)
        nn = unit(f.mean(f.n, j, w))
        nn = unit(nn + 0.5 * np.vstack([nn[:1], nn[:-1]]) + 0.5 * np.vstack([nn[1:], nn[-1:]]))
        way = unit(np.gradient(mid, axis=0))
        side = unit(np.cross(way, nn))
        turn = np.radians(rng.normal(0, 7))
        side = unit(side * np.cos(turn) + nn * np.sin(turn))
        hair, high = f.mean(f.hair, j, w), f.mean(f.high, j, w)
        if (name == "wisps" and high.mean() < 2) or (len(ear) and np.median(lobes.query(mid)[0]) < 7 and high.mean() > 3):
            continue
        if f.mean(f.dense, j, w).mean() < 0.03:  # nothing to be seen of it
            continue
        wide = wide * float(np.interp(high.mean(), [1, 8], [0.62, 1.0])) * rng.uniform(0.85, 1.15)
        t = np.linspace(0, 1, count)
        # it rises out of the hair at its root and comes to lie on top at its tip
        down = (deep * high + plus) + (0.25 * high + 0.6) * (1 - t) ** 2 * (name != "wisps") + rng.normal(0, 0.25) * (high > 2)
        c = mid - nn * down[:, None]
        # the end hangs a little free
        c[-1] += way[-1] * rng.uniform(0.5, 3.0)
        both = np.stack([c - side * wide / 2, c + side * wide / 2], 1)
        flat = np.stack([mid - side * wide / 2, mid + side * wide / 2], 1)
        verts.append(both.reshape(-1, 3))
        j, w, _ = f.at(flat.reshape(-1, 3), k=6)
        made.append((number, size, wide, hair, count, flat, nn, high, f.mean(f.dense, j, w).reshape(count, 2)))
        faces += [[total + 2 * i, total + 2 * i + 1, total + 2 * i + 3, total + 2 * i + 2] for i in range(count - 1)]
        total += 2 * count
    v = np.concatenate(verts)
    # never into the skin
    for _ in range(2):
        d, j = scalp.query(v, k=4, workers=-1)
        n = unit(fn[j].mean(1))
        off = dot(v[:, None] - face[j], n[:, None]).mean(1)
        layer = np.repeat([m[0] for m in made], [2 * m[4] for m in made])
        least = np.array([0.35, 0.5, 0.7, 1.0])[layer]
        v += n * (np.clip(least - off, 0, 12) * (d[:, 0] < 14))[:, None]
    say(f"{len(v)} corners, {sum(len(q) - 2 for q in faces)} triangles")
    # --- where each card finds its colours: the picture that sees it best
    flat = np.concatenate([m[5].reshape(-1, 3) for m in made])
    j, w, _ = f.at(flat, k=10, wide=1.2)
    home = f.mean(f.raw, j, w)
    normal = np.repeat(np.concatenate([m[6] for m in made]), 2, 0)
    owner = np.repeat(np.arange(len(made)), [2 * m[4] for m in made])
    worth, spots = [], []
    for x, m in zip(views, middle):
        xy, w = x.on(home, normal, 4 * k)
        w = w * (0.15 + x.read(x.mask, xy)) if m is not None else w * 0
        worth.append(np.bincount(owner, w, len(made)) / np.bincount(owner, minlength=len(made)) + 0.15 * np.minimum.reduceat(w, np.r_[0, np.cumsum([2 * q[4] for q in made])[:-1]]))
        spots.append(xy)
    best = np.argmax(worth, 0)
    say("colours from " + ", ".join(f"{x.name} {(best == i).mean() * 100:.0f}%" for i, x in enumerate(views)))
    # --- the texture: every card has its own place
    size = 4096
    dims = np.array([(max(int(m[1] * ALONG), 4), int(m[2] * ACROSS)) for m in made])
    shrink = 1.0
    while True:
        place = shelves(np.maximum((dims * (shrink, 1)).astype(int), 4) + 4, size)
        if place is not None:
            break
        shrink *= 0.93
    say(f"the texture holds {ACROSS:.0f} dots a millimetre across and {ALONG * shrink:.1f} along")
    colour, alpha, bump = np.zeros((size, size, 3), np.float32), np.zeros((size, size), np.float32), np.zeros((size, size), np.float32)
    colour[:] = own
    tex, start = [], 0
    for i, m in enumerate(made):
        number, long_, wide, hair, count, _, _, high, dense = m
        name, _, _, _, _, full, bright, _ = LAYERS[number]
        rows, cols = dims[i]
        a, turn, tone = comb(rng, cols / ACROSS, long_, full, np.stack([np.interp(np.linspace(0, 1, rows), np.linspace(0, 1, count), dense[:, j] ** (1.6 if number < 2 else 1)) for j in (0, 1)], 1), hair[-1] < 0.75, hair[0] < 0.75)
        x = views[best[i]]
        xy = spots[best[i]][start : start + 2 * count].reshape(count, 2, 2)
        start += 2 * count
        s = np.linspace(0, count - 1, rows)
        lo = np.minimum(s.astype(int), count - 2)
        ends = xy[lo] * (1 - (s - lo))[:, None, None] + xy[lo + 1] * (s - lo)[:, None, None]
        u = ((np.arange(cols) + 0.5) / cols)[None, :, None]
        spot = (ends[:, :1] * (1 - u) + ends[:, 1:] * u).astype(np.float32) - 0.5
        c = cv2.remap(x.lab, spot[..., 0], spot[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        there = cv2.remap(x.mask, spot[..., 0], spot[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[..., None]
        c = own * (lift, 1, 1) + np.clip((c - middle[best[i]]) * (0.9, 0.6, 0.6), (-12 + 8 * fair, -3, -4), (13, 3, 4))  # skin that shone through is no hair either
        c = c * there + own * (0.92 * lift, 1, 1) * (1 - there)  # beside the hair the picture shows skin or paper
        c = cv2.GaussianBlur(c, (0, 0), sigmaX=0.6, sigmaY=ALONG * 1.6)
        # deep in the hair it is dark, and so are the roots
        t = np.linspace(0, 1, rows)[:, None]
        shade = 1 - (1 - bright) * (1 - fair) * step(1, 6, float(high.mean())) * float(step(0.3, 0.9, dense).mean())
        shade = shade * (1 - 0.22 * (1 - step(0, 0.35, t)) * step(1, 5, float(high.mean())))
        c = np.dstack([c[..., 0] * tone * shade, c[..., 1:] * (0.6 + 0.4 * shade)[..., None]])
        y0, x0, turned = place[i]
        a, turn, c = (cv2.resize(q.astype(np.float32), (cols, max(int(rows * shrink), 4)), interpolation=cv2.INTER_AREA) for q in (a, turn, c))
        c = np.pad(c, ((2, 2), (2, 2), (0, 0)), "edge")
        a, turn = np.pad(a, 2), np.pad(turn, 2)
        h, w_ = a.shape
        colour[y0 : y0 + h, x0 : x0 + w_], alpha[y0 : y0 + h, x0 : x0 + w_], bump[y0 : y0 + h, x0 : x0 + w_] = c, a, turn
        # the picture's first row is v = 0
        side = np.array([x0 + 2, x0 + w_ - 2]) / size
        up = (y0 + 2 + np.linspace(0, 1, count) * (h - 4)) / size
        for r in range(count - 1):
            tex.append(np.array([[side[0], up[r]], [side[1], up[r]], [side[1], up[r + 1]], [side[0], up[r + 1]]]))
    rgb = np.clip(cv2.cvtColor(colour, cv2.COLOR_LAB2RGB), 0, 1)
    nx = bump * 0.55
    normal = np.dstack([nx * 0.5 + 0.5, np.full_like(nx, 0.5), np.sqrt(1 - nx**2) * 0.5 + 0.5])
    ends = np.array([len(q) for q in faces])
    np.savez(at / "cards.npz", verts=v.astype("f4"), faces=np.concatenate([np.array(q) for q in faces]), count=ends, tex=np.concatenate(tex).astype("f4"))
    np.savez(at / "pictures.npz", colour=rgb.astype(np.float16), alpha=np.repeat(alpha[..., None], 3, 2).astype(np.float16), normal=normal.astype(np.float16))
    (at / "root.json").write_text(json.dumps(cv2.cvtColor(np.float32([[own * ((0.42 + 0.4 * fair) * lift, 0.8, 0.8)]]), cv2.COLOR_LAB2RGB)[0, 0].tolist()))
    Image.fromarray((np.dstack([rgb, alpha])[::-1] * 255).astype(np.uint8)).save(at / "atlas.png")
    say("done")


def shelves(dims, size):
    """Upright boxes (rows, cols) on shelves of one page: (first row, first column, turned) for each, or None if they do not fit."""
    out, x, y, tall = [None] * len(dims), 0, 0, 0
    for i in np.argsort(-dims[:, 0]):
        h, w = dims[i]
        if x + w > size:
            x, y, tall = 0, y + tall, 0
        tall = max(tall, h)
        if y + tall > size:
            return None
        out[i] = (y, x, False)
        x += w
    return out


def roots(at, colour, part):
    """The skin under the hair is dark with roots and shade; towards the hairline that thins out. `part`: our face part, before the neck was moved."""
    import paint as pt

    d = np.load(at / "field.npz")
    A = pt.Atlas(part.verts, part.faces, part.tex, 1024)
    ys, xs = np.nonzero(A.mask)
    tree = cKDTree(d["foot"])
    far, j = tree.query(A.pos[ys, xs], k=16, distance_upper_bound=6.0, workers=-1)
    there = np.isfinite(far)
    grown = np.where(there, d["root"][np.minimum(j, len(d["root"]) - 1)], 0).sum(1) / 16
    top = np.nonzero(A.nrm[ys, xs][:, 1] > 0.6)[0]  # up there a place the form has nothing over is a hollow between locks
    far, j = tree.query(A.pos[ys[top], xs[top]], k=12, distance_upper_bound=14.0, workers=-1)
    there = np.isfinite(far)
    grown[top] = np.maximum(grown[top], np.where(there, d["root"][np.minimum(j, len(d["root"]) - 1)], 0).sum(1) / np.maximum(there.sum(1), 1))
    w = np.zeros((1024, 1024), np.float32)
    w[ys, xs] = grown
    size = len(colour)
    w = cv2.resize(pt.grow(w[..., None], A.mask)[..., 0], (size, size), interpolation=cv2.INTER_LINEAR)
    # where it thins out each root is a dot of its own
    dots = cv2.GaussianBlur(np.random.default_rng(3).normal(0, 1, (size, size)).astype(np.float32), (0, 0), size / 3600)
    dots = np.clip(dots / dots.std() * 0.22 + 0.5, 0.05, 0.85)
    w = (np.clip((w - dots) / 0.25 + 0.5, 0, 1) * step(0.15, 0.9, w) * 0.85)[..., None]
    print(f"strands: roots painted on {(w > 0.4).mean() * 100:.0f}% of the skin's picture")
    return colour * (1 - w) + np.array(json.loads((at / "root.json").read_text()), np.float32) * w


def follow(part, before, after):
    """The hair goes where the skin under it went."""
    d, j = cKDTree(before).query(part.verts, k=6, workers=-1)
    w = 1 / (d + 1) ** 2
    part.verts = part.verts + ((after - before)[j] * (w / w.sum(1, keepdims=True))[..., None]).sum(1) * step(30, 12, d[:, 0])[:, None]


def clear(part, body, skin, room=3.0):
    """Hair that hangs over the clothes lies on them, not in them. Short hair keeps to the skin, whatever a collar does round it."""
    from face.maths import triangles as tri

    t = tri(body.faces)
    n, tree = gl.normals(body.verts, t), cKDTree(body.verts)
    free = step(12, 20, cKDTree(skin).query(part.verts)[0])
    for _ in range(2):
        d, j = tree.query(part.verts, k=5, workers=-1)
        m = unit(n[j].mean(1))
        off = dot(part.verts[:, None] - body.verts[j], m[:, None]).mean(1)
        part.verts += m * (np.clip(room - off, 0, 30) * (d[:, 0] < 30) * free)[:, None]


def parts(at):
    from face.contract import Look, Part

    a, pics = np.load(at / "cards.npz"), np.load(at / "pictures.npz")
    cut = np.cumsum(a["count"])[:-1]
    part = Part("hair volume", a["verts"], np.split(a["faces"], cut), np.split(a["tex"], cut), "hair volume")
    return [part], {"hair volume": Look(shading="hair", two_sided=True, ior=1.36, rough=0.62, pictures={k: pics[k].astype(np.float32) for k in pics.files}, name="hair volume")}


if __name__ == "__main__":
    start_, folder = time.time(), Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    globals()[sys.argv[2]](folder, *sys.argv[3:])
    print(f"{sys.argv[2]}: {time.time() - start_:.0f} s")
