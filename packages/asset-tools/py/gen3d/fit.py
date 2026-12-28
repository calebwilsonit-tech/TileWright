"""Makes the engine's measured head become a generated one, and keeps everything that lets it move.

    1 sliders   the engine's own face settings are turned until its head looks like the generated one (so they still mean something after)
    2 surface   what is left is a small smooth movement of our mesh onto the generated surface; its loops round eyes, lips and nostrils stay
    3 carry     eyes, lids, teeth, tongue, brows, lashes and the 52 face shapes go through the same movement, as one map of space, so what
                touched still touches: sealed lips stay sealed, a closed lid stays on its eye
    4 check     the engine's own checks: lids close, lips seal, and in 710 poses no tongue or tooth comes through a lip"""

import copy
import multiprocessing
import os
from concurrent.futures import ProcessPoolExecutor

for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS"):
    os.environ.setdefault(_v, "2")

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spl
from scipy.spatial import cKDTree
from scipy.spatial.distance import cdist

from face import inside
from face.maths import edges, relax, smoothstep, triangles, vertex_normals
from face.measured import checks as face_checks
from face.measured import mesh as face_mesh
from face.measured import parts as face_parts
from face.measured.settings import TABLE, resolve
from face.measured.style import Style
from face.tongue import Lip
from face.tongue import fit as fit_mouth

# the sliders that make a likeness, and the step each is tried with
SLIDERS = {
    "cranium": 0.03, "faceLength": 0.03, "headDepth": 0.03, "width": 0.02, "foreheadSlope": 1.0, "browRidge": 0.15, "cheekbones": 0.1, "cheekFullness": 0.12, "neck": 0.05, "neckWidth": 0.05,
    "jawTaper": 0.04, "jawWidth": 0.04, "chinWidth": 0.06, "chinForward": 1.0, "chinLength": 1.0, "eyeScale": 0.03, "eyeSpacing": 0.8, "eyeSize": 0.02, "eyeOpen": 0.08, "eyeTilt": 0.8,
    "noseScale": 0.04, "noseWidth": 0.06, "noseLength": 0.04, "noseProjection": 0.06, "noseBridge": 0.12, "mouthScale": 0.05, "mouthWidth": 0.04, "upperLip": 0.12, "lowerLip": 0.12, "muzzle": 0.1, "earScale": 0.06, "browHeight": 0.8, "browTilt": 0.8,
}


# --- the engine's head as something to look at ------------------------------------------------------------------------

def head(f):
    """The skin and eyes for these settings, quickly: positions, triangles, colours to find the features by, and what is what."""
    pos, faces, tex, tags, info = face_mesh.build(f)
    style, region = Style(f, info["eye"]), info["region"]
    skin = style(style.ears(pos, tags, region))
    col = np.tile((0.80, 0.60, 0.50), (len(skin), 1))
    get = lambda k: np.array([float(t.get(k) or 0) for t in tags])  # noqa: E731
    lip = np.where(region == "lip", 1.0, 0.0)
    col = col * (1 - lip[:, None]) + np.array((0.70, 0.36, 0.34)) * lip[:, None]
    col[region == "mouth"] = (0.25, 0.08, 0.08)
    col[region == "nostril"] = (0.3, 0.15, 0.12)
    from face.measured.skin import brow_distance

    d, along, half = brow_distance(pos, info, {"browThickness": 1.0})
    brow = smoothstep(1.2, 0.6, d / half) * (pos[:, 2] > 0)
    col = col * (1 - 0.75 * brow[:, None]) + np.array((0.16, 0.10, 0.07)) * 0.75 * brow[:, None]
    lash = np.where((region == "lid") & (get("ring") >= 9), 0.6, 0.0)
    col = col * (1 - lash[:, None]) + np.array((0.2, 0.1, 0.08)) * lash[:, None]
    verts, tris, cols, base = [skin], [triangles(faces)], [col], len(skin)
    for s in (1, -1):
        e = face_parts.eyeball(s, info["eye"])
        c = info["eye"] * (s, 1, 1)
        way = (e.verts - c) / np.linalg.norm(e.verts - c, axis=1, keepdims=True)
        a = np.degrees(np.arccos(np.clip(way[:, 2], -1, 1)))
        verts.append(style.eyeball(e.verts))
        cols.append(np.where((a < 13)[:, None], (0.03, 0.03, 0.03), np.where((a < 29)[:, None], (0.35, 0.28, 0.2), (0.92, 0.9, 0.88))))
        tris.append(triangles(e.faces) + base)
        base += len(e.verts)
    return {"skin": skin, "tris": triangles(faces), "region": region, "all": (np.concatenate(verts), np.concatenate(tris), np.concatenate(cols)), "eye": style.eyeball(info["eye"])}


FACE_FRAME = {"centre": np.array([0, -28.0, -40.0]), "distance": 1000.0, "fov": 17.0}


def look_at(f):
    """One try in a process of its own: the 478 points on the engine's head, and points over all of it for the rest of the shape."""
    import gl
    import marks

    h = head(f)
    v, t, c = h["all"]
    m = gl.Mesh(v, t, colour=c)
    p, trust = marks.on_mesh(m, FACE_FRAME, colours=True, size=768)
    m.free()
    n = vertex_normals(h["skin"], h["tris"])
    keep = np.isin(h["region"], ("skin",)) & (h["skin"][:, 1] > -175)
    return p, trust, h["skin"][keep], n[keep]


def similarity(a, b, w=None):
    """Scale, turn and shift that take points a to b best."""
    w = np.ones(len(a)) if w is None else np.asarray(w, float)
    w = w / w.sum()
    ca, cb = w @ a, w @ b
    u, s, vt = np.linalg.svd((b - cb).T @ ((a - ca) * w[:, None]))
    d = np.diag([1, 1, np.sign(np.linalg.det(u @ vt))])
    r = u @ d @ vt
    k = np.trace(np.diag(s) @ d) / (w @ ((a - ca) ** 2).sum(1))
    return lambda p: (np.asarray(p, float) - ca) @ r.T * k + cb, k, r


def deepen(p, start, by, normals=None):
    """What lies behind `start` (along z) stretched or pressed by one factor, with a soft beginning."""
    p, soft = np.array(p, float), 10.0
    x = (start - p[..., 2]) / soft
    p[..., 2] += (1 - by) * soft * np.logaddexp(0, x)
    if normals is None:
        return p
    slope = 1 - (1 - by) / (1 + np.exp(-x))
    n = np.array(normals, float)
    n[..., 2] /= np.maximum(slope, 0.05)
    return p, n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-9)


STEADY = [1, 4, 5, 6, 168, 197, 195, 33, 133, 362, 263, 61, 291, 0, 17, 152, 10, 234, 454, 127, 356, 132, 361, 172, 397, 105, 334, 107, 336, 98, 327, 2]


def turn_sliders(target, trust, cloud, start=None, rounds=4, workers=8, say=print):
    """`target`: the generated head's 478 points and `cloud` its surface points, both roughly in our millimetres. Returns the settings and
    the similarity that puts the generated head into our head's space."""
    spec = TABLE["face"]
    f = resolve(None, {**(start or {})})[0]
    names = list(SLIDERS)
    from marks import BROWS, LEFT_EYE, LIPS_IN, LIPS_OUT, NOSE, OVAL, RIGHT_EYE

    weight = np.full(478, 0.35)
    for group, w in ((LEFT_EYE + RIGHT_EYE, 1.3), (LIPS_OUT + LIPS_IN, 1.1), (NOSE, 0.9), (BROWS, 0.5), (OVAL, 0.6)):
        weight[group] = w

    def measure(got, place, tree):
        p, t, skin, n = got
        w = np.sqrt(np.clip(trust * t, 0, 1)) * weight
        marks_ = ((p - place(target)) * w[:, None])
        return marks_, far(skin, n, tree)

    thin = cloud[:: max(1, len(cloud) // 80000)]

    def worth(got):
        place = similarity(target[STEADY], got[0][STEADY], (trust * got[1])[STEADY] + 1e-3)[0]
        m, away = measure(got, place, cKDTree(place(thin)))
        return float((m**2).sum() + 0.02 * (away**2).sum() * 5000 / len(away))

    best = None
    with ProcessPoolExecutor(workers, mp_context=multiprocessing.get_context("spawn")) as pool:
        got = pool.submit(look_at, f).result()
        place = None
        for step in range(rounds):
            w = trust * got[1]
            place, k, _ = similarity(target[STEADY], got[0][STEADY], w[STEADY] + 1e-3)
            tree = cKDTree(place(cloud))
            marks_, away = measure(got, place, tree)
            loss = float((marks_**2).sum() + 0.02 * (away**2).sum() * 5000 / len(away))
            say(f"fit: round {step}: points {np.sqrt((marks_**2).sum() / (weight**2).sum()):.2f} mm, surface {np.sqrt(np.mean(away**2)):.2f} mm, scale {k:.4f}")
            if best is None or loss < best[0]:
                best = (loss, dict(f), place, got)
            else:
                break
            tries = []
            for n in names:
                h = SLIDERS[n] if f[n] + SLIDERS[n] <= spec[n]["max"] else -SLIDERS[n]
                tries.append((n, h, {**f, n: f[n] + h}))
            outs = list(pool.map(look_at, [t[2] for t in tries]))
            rows = []
            size = len(away)
            for (n, h, _), o in zip(tries, outs):
                m2 = (o[0] - place(target)) * (np.sqrt(np.clip(trust * got[1], 0, 1)) * weight)[:, None]
                # the number of skin points can change with the layout: compare the surfaces by what each is worth in 40 bands and sectors
                rows.append(np.concatenate([(m2 - marks_).ravel() / h, 0.14 * (bands(o[2], o[3], tree) - bands(got[2], got[3], tree)) / h]))
            J = np.stack(rows, 1)
            r = np.concatenate([marks_.ravel(), 0.14 * bands(got[2], got[3], tree)])
            scale = np.array([SLIDERS[n] * 4 for n in names])
            Js = J * scale
            lift = np.array([(f[n] - spec[n]["default"]) / (SLIDERS[n] * 4) for n in names])
            hold = 0.10 * np.linalg.norm(Js, axis=0).mean()
            A = np.concatenate([Js, np.eye(len(names)) * hold])
            x = np.linalg.lstsq(A, np.concatenate([-r, -lift * hold]), rcond=None)[0] * scale
            # several step lengths are tried side by side, and the best is taken
            ways = [{**f, **{n: float(np.clip(f[n] + d * k, spec[n]["min"], spec[n]["max"])) for n, d in zip(names, x)}} for k in (1.0, 0.6, 0.3, 0.12)]
            outs = list(pool.map(look_at, ways))
            f, got = min(zip(ways, outs), key=lambda z: worth(z[1]))
        w = trust * got[1]
        place, k, _ = similarity(target[STEADY], got[0][STEADY], w[STEADY] + 1e-3)
        marks_, away = measure(got, place, cKDTree(place(cloud)))
        loss = float((marks_**2).sum() + 0.02 * (away**2).sum() * 5000 / len(away))
        if loss < best[0]:
            best = (loss, dict(f), place, got)
    return {k: round(float(v), 4) for k, v in best[1].items()}, best[2], best[3]


def far(skin, n, tree, reach=90.0, plain=12.0):
    """How far the generated surface is along the normal, signed. Beyond `plain` it counts for less and less, but never for nothing."""
    d, i = tree.query(skin, distance_upper_bound=reach)
    q = tree.data[np.minimum(i, len(tree.data) - 1)]
    x = np.where(np.isfinite(d), ((q - skin) * n).sum(1), 0)
    return np.sign(x) * plain * np.log1p(np.abs(x) / plain)


def bands(skin, n, tree, high=14, round_=18):
    """How far the surface is from the generated one, averaged in patches, signed; the same patches whatever the mesh's layout is."""
    away = far(skin, n, tree)
    a = ((np.degrees(np.arctan2(skin[:, 0], skin[:, 2] + 78)) + 180) / 360 * round_).astype(int) % round_
    b = np.clip(((skin[:, 1] + 175) / 300 * high).astype(int), 0, high - 1)
    key = a * high + b
    count = np.bincount(key, minlength=high * round_)
    return np.bincount(key, away, high * round_) / np.maximum(count, 1) * np.sqrt(np.minimum(count, 40))


# --- the surface ------------------------------------------------------------------------------------------------------

def closest(points, normals, tree, target, target_n, reach):
    """The nearest place on the generated surface that faces the same way: (place, how much to trust it)."""
    d, i = tree.query(points, k=12, distance_upper_bound=np.max(reach), workers=-1)
    d = np.where(d < np.broadcast_to(reach, len(d))[:, None], d, np.inf)
    i = np.minimum(i, len(target) - 1)
    same = (target_n[i] * normals[:, None]).sum(2)
    d = np.where(same > 0.35, d, np.inf)
    j = d.argmin(1)
    row = np.arange(len(points))
    hit, nn, far = target[i[row, j]], target_n[i[row, j]], d[row, j]
    ok = np.isfinite(far)
    # onto the plane of the surface there, not onto its nearest corner
    on = points - ((points - hit) * nn).sum(1, keepdims=True) * nn
    return np.where(ok[:, None], on, points), np.where(ok, np.clip(same[row, j], 0, 1), 0)


def wrap(p, faces, data, firm, firm_at, tree, target, target_n, schedule=((30, 14), (12, 9), (5, 6), (2, 4), (0.8, 3), (0.35, 2.5)), marks=None, wide=None):
    """Move mesh `p` onto the surface. `data`: 0..1, how much each vertex wants to lie on it. `firm`: how strongly a vertex must be at `firm_at`.
    `schedule`: (how stiff, how far to look) for each round; `wide`: how far each vertex may look while the mesh is still stiff. `marks`: (barycentric matrix, wanted places, weights)."""
    pairs = edges(faces)
    pairs = pairs[pairs[:, 0] < pairs[:, 1]]
    n = len(p)
    size = np.linalg.norm(p[pairs[:, 0]] - p[pairs[:, 1]], axis=1)
    wE = np.sqrt(np.median(size) / np.maximum(size, 0.15 * np.median(size)))
    m = len(pairs)
    D = sp.csr_matrix((np.concatenate([wE, -wE]), (np.tile(np.arange(m), 2), pairs.T.ravel())), (m, n))
    L = D.T @ D
    B = L.T @ L
    tris, q = triangles(faces), p.copy()
    for stiff, reach in schedule:
        for _ in range(3):
            nq = vertex_normals(q, tris)
            goal, trust = closest(q, nq, tree, target, target_n, reach if wide is None else np.maximum(reach, wide * min(1.0, stiff / 5)))
            w = data * trust
            A = sp.diags(w + firm + 1e-4) + stiff * L + 2.0 * stiff * B
            b = (w[:, None] * (goal - p)) + firm[:, None] * (firm_at - p)
            if marks is not None:
                M, at, wm = marks
                k = min(1.0, stiff / 2)
                A = A + k * (M.T @ sp.diags(wm) @ M)
                b = b + k * (M.T @ (wm[:, None] * (at - M @ p)))
            lu = spl.splu(A.tocsc())
            q = p + np.stack([lu.solve(b[:, c]) for c in range(3)], 1)
    return q


class Resize:
    """How one eye was sized and shifted."""

    def __init__(self, middle, k, shift):
        self.middle, self.k, self.shift = middle, k, shift

    def __call__(self, q):
        return self.middle + (np.asarray(q, float) - self.middle) * self.k + self.shift


class Map:
    """One smooth map of space through many pairs of points (thin-plate, eased), exactly a similarity close round each eye."""

    def __init__(self, a, b, eyes, soft=0.5):
        self.c, self.eyes = np.asarray(a, float), eyes
        n = len(a)
        K = np.linalg.norm(self.c[:, None] - self.c[None], axis=2)
        P = np.concatenate([np.ones((n, 1)), self.c], 1)
        A = np.block([[K + np.eye(n) * soft * -1.0, P], [P.T, np.zeros((4, 4))]])
        self.w = np.linalg.solve(A, np.concatenate([np.asarray(b, float) - self.c, np.zeros((4, 3))]))

    def __call__(self, p):
        p = np.asarray(p, float)
        out = np.empty_like(p)
        for i in range(0, len(p), 20000):
            q = p[i : i + 20000]
            K = cdist(q, self.c)
            out[i : i + 20000] = q + K @ self.w[:-4] + np.concatenate([np.ones((len(q), 1)), q], 1) @ self.w[-4:]
        for centre, radius, same in self.eyes:
            r = np.linalg.norm(p - centre, axis=1) / radius
            t = smoothstep(2.3, 1.3, r)[:, None]
            out = out * (1 - t) + same(p) * t
        return out


def carry(made, spots, target, target_n, say=print):
    """`made`: assemble()'s whole head for the found settings. `spots`: {"ours", "theirs", "trust"}: the 478 points on both, in our space.
    Returns the finished parts and what was measured."""
    parts = made["parts"]
    skin, tags, region, info = parts[0], made["tags"], made["region"], made["info"]
    get = lambda k: np.array([float(t.get(k) or 0) for t in tags])  # noqa: E731
    p, faces = skin.verts.copy(), skin.faces
    tris = triangles(faces)
    ring, t_ = get("ring"), get("t")
    tree = cKDTree(target)
    scale = made["style"].eye_scale
    from marks import LEFT_EYE, RIGHT_EYE

    # --- the eyes: each keeps its shape, and goes where the generated lids say, by their points
    eyes = []
    for side, group in ((1, LEFT_EYE), (-1, RIGHT_EYE)):
        centre = made["centre"] * (side, 1, 1)
        a, b, w = spots["ours"][group], spots["theirs"][group], spots["trust"][group] + 1e-3
        k = np.clip(np.sqrt((w @ ((b - w @ b / w.sum()) ** 2)[:, :2].sum(1)) / (w @ ((a - w @ a / w.sum()) ** 2)[:, :2].sum(1))), 0.92, 1.08)
        shift = (w @ b - w @ a) / w.sum()
        middle = (w @ a) / w.sum()
        move = Resize(middle, k, shift)
        say(f"fit: {'left' if side > 0 else 'right'} eye moves {np.round(shift, 1).tolist()} mm, size x{k:.3f}")
        eyes.append((centre, 12.0 * scale, move))

    # --- which vertices lie on the generated surface, and which must be somewhere
    data = np.zeros(len(p))
    data[region == "skin"] = 1
    data[region == "muzzle"] = 1
    data[region == "lid"] = np.clip(1 - ring[region == "lid"] / 6.5, 0, 1)
    data[(region == "lip") & (t_ < 0.5)] = 0.6
    data[(region == "ear") & (ring < 9)] = 0.35
    front = p[:, 2] > -20
    low = p[:, 1] < p[:, 1].min() + 14
    data[low] *= smoothstep(0, 14, p[low, 1] - p[:, 1].min())
    firm, at = np.zeros(len(p)), p.copy()
    lidded = region == "lid"
    for (centre, radius, move), side in zip(eyes, (1, -1)):
        who = lidded & (get("side") == side) & (ring >= 6)
        firm[who] = np.interp(ring[who], [6, 9], [0.3, 60])
        at[who] = move(p[who])
    # the points of the face, tied to our mesh where they were found on it
    mid = p[tris].mean(1)
    visible = np.isin(region[tris], ("skin", "muzzle", "lip", "lid")).all(1)
    vt = np.nonzero(visible)[0]
    _, j = cKDTree(mid[vt]).query(spots["ours"])
    own = tris[vt[j]]
    bary = np.stack([_bary(q, p[o]) for q, o in zip(spots["ours"], own)])
    M = sp.csr_matrix((bary.ravel(), (np.repeat(np.arange(478), 3), own.ravel())), (478, len(p)))
    wm = spots["trust"] * 0.25
    from marks import LIPS_IN, LIPS_OUT

    wm[LIPS_OUT + LIPS_IN] *= 6
    wm[LEFT_EYE + RIGHT_EYE] = 0  # the eyes have their own
    q = wrap(p, faces, data, firm, at, tree, target, target_n, marks=(M, spots["theirs"], wm), wide=45 * smoothstep(-45, -95, p[:, 2]))

    # --- one map of space for everything that is not on the surface
    loose = np.isin(region, ("skin", "muzzle", "lip", "lid", "mouth"))
    pool = np.nonzero(loose & (np.linalg.norm(p - made["centre"], axis=1) > 14 * scale) & (np.linalg.norm(p - made["centre"] * (-1, 1, 1), axis=1) > 14 * scale))[0]
    chosen = _spread(p[pool], 700)
    space = Map(p[pool][chosen], q[pool][chosen], eyes)
    rest = space(p)
    fine = q - rest
    keep = np.ones(len(p))
    keep[region == "lip"] = smoothstep(0.75, 0.25, t_[region == "lip"])
    keep[(region == "mouth") | (region == "nostril")] = 0
    keep[lidded] = smoothstep(9, 6, ring[lidded])
    pairs = edges(faces)
    fine = relax(fine * keep[:, None], pairs, 1, 0.3)
    fine[(region == "mouth") | ((region == "lip") & (t_ > 0.8)) | (lidded & (ring >= 9))] = 0

    # --- everything goes through it
    done = []
    mouth_line = p[(region == "lip") & (t_ > 0.55)]
    bite, k, _ = similarity(mouth_line, space(mouth_line))
    say(f"fit: the teeth follow the lips: size x{k:.3f}")
    opening = None
    for part in parts:
        new = copy.copy(part)
        old = part.verts
        if part is skin:
            new.verts = rest + fine
            go = space
        elif part.name == "eyes" or part.name == "eye corners":
            left = old[:, 0] > 0
            go = lambda v: np.where(left[:, None], eyes[0][2](v), eyes[1][2](v))  # noqa: E731
            new.verts = go(old)
        elif part.name == "mouth":
            go = bite
            new.verts = go(old)
        else:  # hairs stand where the skin they stand on has gone
            d, i = cKDTree(p).query(old, k=6)
            w = 1 / (d + 0.5) ** 2
            extra = (fine[i] * (w / w.sum(1, keepdims=True))[..., None]).sum(1)
            go = space
            new.verts = go(old) + extra
        new.shapes = {}
        jaw = part.shapes.get("jawOpen")
        for name, d in part.shapes.items():
            still = np.abs(d).max(1) < 1e-6
            base = old + jaw if name == "mouthClose" and jaw is not None else old
            m = np.zeros_like(base)
            if not still.all():
                if part.name in ("eyes", "eye corners"):
                    left = old[~still, 0] > 0
                m[~still] = go(base[~still] + d[~still]) - go(base[~still])
            new.shapes[name] = m
        done.append(new)
    face = done[0]
    # --- the mouth's inside is fitted again to the lips it now has, and everything is tested on the finished meshes
    line = np.nonzero((region == "lip") & (ring == 6))[0]
    along = get("s")
    line = line[np.argsort(along[line])]
    top = get("top")[line] > 0
    plain = [_plain(q) for q in done]
    with ProcessPoolExecutor(3, mp_context=multiprocessing.get_context("spawn")) as pool:
        tried = list(pool.map(_settle, [(plain, line[~top], line[top], by) for by in (0.0, 0.3, 0.55)]))
        if min(m["mouthPokes"] for _, _, m in tried):  # a very slim jaw
            tried += pool.map(_settle, [(plain, line[~top], line[top], by) for by in (0.7, 0.85)])
    for by, (_, _, m) in zip((0, 30, 55, 70, 85), tried):
        say(f"fit: lower gum {by}% shallower: {m['mouthPokes']} of {m['mouthPoses']} poses go through the skin")
    done, fitted, mouth = min(tried, key=lambda r: r[2]["mouthPokes"])
    face = done[0]
    centres = {1: (eyes[0][2](eyes[0][0][None])[0], scale), -1: (eyes[1][2](eyes[1][0][None])[0], scale)}
    found = face_checks.measure(face, centres, done, tags, region)
    d, _ = tree.query(face.verts[region == "skin"])
    found = {**mouth, **fitted, **found, "wrong": found["wrong"] + mouth["wrong"], "surfaceErrorMedian": round(float(np.median(d)), 3), "surfaceError95": round(float(np.percentile(d, 95)), 3)}
    return done, found, {"eyes": centres, "map": space, "moves": eyes}


def _plain(part):
    """A part without what cannot be handed to another process."""
    import pickle

    new = copy.copy(part)
    for k, v in list(vars(new).items()):
        try:
            pickle.dumps(v)
        except Exception:  # noqa: BLE001
            setattr(new, k, None)
    return new


def _settle(job):
    """One try, in a process of its own: the hidden root of the lower gum made shallower (a slim jaw has less room under its teeth), the
    tongue fitted to the lips, and all 710 poses looked through."""
    done, low, high, by = job
    done = [copy.copy(p) for p in done]
    m = next(p for p in done if p.name == "mouth")
    m.verts = m.verts.copy()
    i = m.names() == "lower teeth"
    down = m.verts[i, 1].max() - m.verts[i, 1]
    crown = 0.25 * down.max()
    m.verts[i, 1] = m.verts[i, 1].max() - np.where(down > crown, crown + (down - crown) * (1 - by), down)
    fitted = fit_mouth(done, Lip(done[0], low, high, rooted=True), around=18)
    return done, fitted, inside.check(done)


def _bary(q, t):
    e, f, g = t[1] - t[0], t[2] - t[0], q - t[0]
    a, b, c, d, h = e @ e, e @ f, f @ f, g @ e, g @ f
    den = max(a * c - b * b, 1e-12)
    v, w = np.clip((c * d - b * h) / den, 0, 1), np.clip((a * h - b * d) / den, 0, 1)
    s = max(1.0, v + w)
    v, w = v / s, w / s
    return np.array([1 - v - w, v, w])


def _spread(points, count):
    """`count` points spread evenly over many (each the furthest from those before it)."""
    out = [int(np.argmax(points[:, 2]))]
    far = np.linalg.norm(points - points[out[0]], axis=1)
    for _ in range(min(count, len(points)) - 1):
        i = int(far.argmax())
        out.append(i)
        far = np.minimum(far, np.linalg.norm(points - points[i], axis=1))
    return np.array(out)
