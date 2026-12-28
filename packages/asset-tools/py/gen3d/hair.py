"""Hair out of a generated head: the volume is taken off it and set on ours.

    hair.py folder take  head-with-hair.glb headfolder [triangles]   then tw_person.py "thin", and body.py folder paint"""

import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

import fit
import gl
import marks
import raw
from body import edges_of, low_mesh, spread, write_ply


def enc(x):
    from paint import enc as e

    return e(np.asarray(x, float))


def step(a, b, x):
    x = np.clip((x - a) / (b - a), 0, 1)
    return x * x * (3 - 2 * x)


def take(at, model, headfolder, triangles="10000"):
    import scipy.sparse as sp
    from face.maths import triangles as tri
    from scipy.sparse.csgraph import connected_components

    from face import store

    v, t, c = raw.load(model, True)
    c = np.clip(np.nan_to_num(c), 0, 1)
    cut = v[:, 1] > v[:, 1].min() + 0.15 * np.ptp(v[:, 1])  # the block that closed the bust (raw.plug)
    t = t[cut[t].all(1)]
    head = np.load(Path(headfolder) / "placed.npz")
    trust = np.load(Path(headfolder) / "scan.npz")["w"]
    lo, hi = v.min(0), v.max(0)
    m = gl.Mesh(v, t, colour=enc(c))
    p, w = marks.on_mesh(m, {"centre": (lo + hi) / 2, "distance": (hi[1] - lo[1]) / 2 / 0.92 / np.tan(np.radians(10)), "fov": 20.0}, angles=(0,), colours=True)
    k = np.linalg.norm(p[marks.LEFT_EYE].mean(0) - p[marks.RIGHT_EYE].mean(0)) / 64
    p, w = marks.on_mesh(m, {"centre": (p[marks.LEFT_EYE].mean(0) + p[marks.RIGHT_EYE].mean(0)) / 2 + np.array([0, -28, -40]) * k, "distance": 1000 * k, "fov": 17.0}, colours=True)
    s = fit.STEADY
    go, k, turn = fit.similarity(p[s], head["p"][s], (w * trust)[s] + 1e-4)
    V = go(v)
    y, e = V[:, 1], edges_of(t)
    soft = np.stack([spread(enc(c[:, j]), e, len(v), 6) for j in range(3)], 1)
    ref = np.stack([np.median(soft[y > y.max() - 25], 0), np.median(soft[(np.abs(V[:, 0]) < 30) & (y > 30) & (y < 45) & (V[:, 2] > 5)], 0)])
    ours = store.load(Path(headfolder) / "stored")[0][0]
    tris = tri(ours.faces)
    n = gl.normals(ours.verts, tris)
    ear = ours.names() == "ear"
    outer = np.isin(np.arange(len(ours.verts)), np.unique(tris))
    tree = cKDTree(ours.verts[outer])
    far = np.linalg.norm(soft - ref[0], axis=1) - 0.75 * np.linalg.norm(soft - ref[1], axis=1)
    may = (far < 0) & (y > -45) & ~((V[:, 2] > -8) & (y < 34)) | (y > y.max() - 20)
    d, i = tree.query(V)
    may &= ~(ear[outer][i] & (d < 9))
    # behind the ears bare skin lies in its own red shadow, as dark as hair but far redder
    red = soft[:, 0] - soft[:, 1]
    may &= ~((red > ref[0][0] - ref[0][1] + 0.07) & (cKDTree(ours.verts[ear]).query(V)[0] < 60) & (V[:, 2] < -40))
    ok = may[e].all(1)
    _, lab = connected_components(sp.csr_matrix((np.ones(ok.sum()), (e[ok, 0], e[ok, 1])), (len(v),) * 2), directed=False)
    mine = lab == lab[np.argmax(y)]
    print(f"hair: its colour {ref[0].round(2)}, skin {ref[1].round(2)}, {mine.mean() * 100:.0f}% of the head")
    if mine.mean() < 0.03:
        print("hair: next to none grows on this head")
        return
    # how far from where it ends: it thins out there; a fade at the nape and round the ears
    ok = ~mine[e].any(1)
    _, lab = connected_components(sp.csr_matrix((np.ones(ok.sum()), (e[ok, 0], e[ok, 1])), (len(v),) * 2), directed=False)
    skin_ = lab == np.bincount(lab[~mine]).argmax()  # gaps between the locks are not its end
    border = np.nonzero(skin_ & np.isin(np.arange(len(v)), np.unique(e[mine[e].any(1)])))[0]
    deep = cKDTree(V[border]).query(V, workers=-1)[0]
    back = step(-20, -60, V[:, 2])
    a = step(0.0, 11.0, deep) * (1 - back * step(-2, -38, y))
    keep = mine
    _, i = tree.query(V, k=1)
    free = ((V - ours.verts[outer][i]) * n[outer][i]).sum(1)  # a lock hanging free is hair to its very tip
    a = np.maximum(a, step(0.0, 3.0, deep) * step(5, 9, free))
    # a sliver standing out by itself is a flaw of the form, not a lock: round it everything lies along one line
    pts = V[mine][::9]
    near_ = cKDTree(pts)
    loose = np.nonzero(mine & (free > 1.5))[0]
    some = loose[::4]
    groups = near_.query_ball_point(V[some], 6.0, workers=-1)
    thin_ = np.zeros(len(some))
    for j, g in enumerate(groups):
        if len(g) < 6:
            thin_[j] = 1
            continue
        lam = np.linalg.eigvalsh(np.cov(pts[g].T))
        thin_[j] = 1 - np.sqrt(max(lam[1], 0) / max(lam[2], 1e-9))
    usual = np.median([len(g) for g in groups])
    few = np.array([len(g) for g in groups]) / usual
    gone_ = step(0.55, 0.72, thin_) * step(1.1, 0.6, few)
    out_ = np.zeros(len(v))
    out_[loose] = gone_[cKDTree(V[some]).query(V[loose], k=5)[1]].mean(1)
    print(f"hair: {(out_[mine] > 0.5).mean() * 100:.1f}% of it are lone slivers and go")
    a = a * (1 - out_)
    _, i = tree.query(V[keep], k=4)
    pp, nn = ours.verts[outer][i], n[outer][i]
    high = ((V[keep][:, None] - pp) * nn).sum(2).mean(1)
    nm = nn.mean(1)
    nm /= np.linalg.norm(nm, axis=1, keepdims=True)
    inside = np.clip(a[keep] * 1.3, 0, 1)
    print(f"hair: stands {np.percentile(high, 5):.1f} .. {np.median(high):.1f} .. {np.percentile(high, 95):.1f} mm off our scalp as generated")
    high_ = np.minimum(high, np.where(back[keep] > 0, 3 + 30 * step(-35, 60, y[keep]) + 40 * (1 - back[keep]), 99))  # it lies closer the nearer to the neck
    want = np.maximum(high_, 1.8) * inside + np.clip(high, 0.35, 1.0) * (1 - inside)
    V2 = V.copy()
    V2[keep] += nm * (want - high)[:, None]
    # places no picture showed came out black or blue: they take the hair's own colour
    ce = enc(c)
    lum, blue = ce.mean(1), ce[:, 2] - ce[:, 0]
    own, cold = np.median(lum[mine]), np.median(blue[mine])
    bad = step(0.7 * own, 0.42 * own, lum) + step(cold + 0.03, cold + 0.065, blue)
    bad = np.clip(bad, 0, 1)[:, None]
    own = c[mine & (bad[:, 0] < 0.1)]
    c = c * (1 - bad) + np.median(own, 0) * bad
    stay = keep[t].all(1)
    used = np.unique(t[stay])
    new = np.full(len(v), -1)
    new[used] = np.arange(len(used))
    np.savez(at / "whole.npz", v=V2.astype("f4"), t=t.astype("i4"), c=c.astype("f4"), head=np.nonzero(~stay)[0])
    write_ply(at / "scan.ply", V2[used], new[t[stay]])
    new_t = new[t[stay]]
    np.savez(at / "scan.npz", v=V2[used].astype("f4"), t=new_t.astype("i4"), c=c[used].astype("f4"), a=a[used].astype("f4"), free=free[used].astype("f4"), rim=np.zeros((0, 3)), neck=np.zeros((0, 3)), floor=0.0, k=k, shift=go(np.zeros((1, 3)))[0], turn=turn)
    (at / "job.json").write_text(json.dumps({"scan": str((at / "scan.ply").resolve()), "bones": {}, "out": str((at / "low.npz").resolve()), "triangles": int(triangles)}))
    ff = gl.Mesh(np.concatenate([ours.verts, V2[used]]), np.concatenate([tris, new_t + len(ours.verts)]), colour=np.concatenate([np.tile((0.8, 0.62, 0.52), (len(ours.verts), 1)), enc(c[used]) * a[used, None] + (1 - a[used, None]) * (0.8, 0.62, 0.52)]))
    row = []
    for turned in (0, 40, 90, 180):
        cam = gl.camera(turned, 5, np.array([0, -10, -60.0]), 1300, 15.0)
        row.append(marks.shaded(ff.draw(cam, (900, 900)), cam))
    Image.fromarray(np.concatenate(row, 1)).save(at / "hair.png")


CENTRE = np.array([0.0, 12.0, -75.0])


def ends(p, a):
    """Cut out along single hairs: fine across them, long along them. `p` in head millimetres, `a` how much hair grows there."""
    import cv2

    rng = np.random.default_rng(3)
    grain = cv2.GaussianBlur(rng.random((1024, 4096)).astype(np.float32), (0, 0), 0.9)
    grain = (np.argsort(np.argsort(grain.ravel())) / grain.size).reshape(grain.shape).astype(np.float32)
    q = p - CENTRE
    round_ = np.arctan2(q[:, 0], q[:, 2]) * 90 + 0.35 * q[:, 1] * np.sign(q[:, 0])
    u = (round_ / 0.22) % 4096
    w = ((q[:, 1] - 0.3 * q[:, 2]) / 2.2) % 1024
    g = cv2.remap(grain, _wide(u), _wide(w), cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP).ravel()[: len(u)]
    return np.clip((np.asarray(a) * 1.12 - 0.06 - g) * 5 + 0.5, 0, 1).astype(np.float32)


def crumbs(p, q, cell=0.7):
    """Which dots (places `p`, how much is there `q`) belong to a scrap that hangs on nothing."""
    from scipy.ndimage import label

    on = np.nonzero(q > 0.4)[0]
    g = np.floor((p[on] - p.min(0)) / cell).astype(int)
    box = np.zeros(g.max(0) + 1, bool)
    box[tuple(g.T)] = True
    lab = label(box, np.ones((3, 3, 3)))[0][tuple(g.T)]
    size = np.bincount(lab)
    out = np.zeros(len(p), bool)
    out[on[size[lab] < 0.02 * size.max()]] = True
    print(f"hair: {out.sum() / max(len(on), 1) * 100:.2f}% of it were loose scraps")
    return out


def _wide(x, w=8192):
    out = np.zeros((-(-len(x) // w)) * w, np.float32)
    out[: len(x)] = x
    return out.reshape(-1, w)


def settle(at, v, faces, tex, alpha, head):
    """Where the hair thins out it lies down on the skin, so its edge never stands off like a cap. `head`: our face part."""
    import paint as pt
    from face.maths import triangles as tri

    A = pt.Atlas(v, faces, tex, 1024)
    f = len(alpha) // 1024
    ys, xs = np.nonzero(A.mask)
    a = alpha[f // 2 :: f, f // 2 :: f].astype(np.float32)[ys, xs]
    t = cKDTree(A.pos[ys, xs])
    d, i = t.query(v, k=400, distance_upper_bound=9.0, workers=-1)
    ok = np.isfinite(d)
    much = np.where(ok, np.append(a, 0)[np.where(ok, i, len(a))], 0).sum(1) / np.maximum(ok.sum(1), 1)
    H = tri(head.faces)
    n = gl.normals(head.verts, H)
    use = np.unique(H)
    _, j = cKDTree(head.verts[use]).query(v, k=6)
    j = use[j]
    nn = n[j].mean(1)
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-9)
    off = ((v[:, None] - head.verts[j]) * nn[:, None]).sum(2).mean(1)
    down = step(0.97, 0.55, much) * step(11, 6, off)  # a lock that hangs free stays where it hangs
    want = off * (1 - down) + 0.5 * down
    print(f"hair: {(down > 0.5).mean() * 100:.0f}% of its corners are edge and lie down on the skin")
    return v + nn * (want - off)[:, None]


def parts(at, head=None):
    from face.contract import Look, Part

    v, faces, tex, _ = low_mesh(at)
    pics = np.load(at / "pictures.npz")
    if head is not None:
        v = settle(at, v, faces, tex, pics["alpha"][..., 0], head)
    out, looks = [Part("hair volume", v, faces, tex, "hair volume")], {}
    looks["hair volume"] = Look(two_sided=True, ior=1.5, rough=0.5, pictures={k: pics[k].astype(np.float32) for k in pics.files}, name="hair volume")
    return out, looks


if __name__ == "__main__":
    start, folder = time.time(), Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    globals()[sys.argv[2]](folder, *sys.argv[3:])
    print(f"{sys.argv[2]}: {time.time() - start:.0f} s")
