"""Where a bare neck goes on into bare shoulders: the body's skin is laid onto the head's own neck in one clean ring and flows into it. (Under a
collar there is nothing to join: body.py "neck_to" and "lining".) The head's own mesh keeps every corner, so that its 52 shapes and its sliders
work as before. Millimetres, 0 between the eyes, unless said otherwise."""

import numpy as np
from scipy.ndimage import gaussian_filter1d, maximum_filter1d

LOW = -158.0  # below this the jaw no longer moves the throat
HIGH = -122.0  # a neck that is covered up to here has a collar
N = 72
ROUND = (np.arange(N) + 0.5) / N * 2 * np.pi - np.pi


def turn(p, mid):
    return np.arctan2(p[:, 0] - mid[0], p[:, 2] - mid[1])


def around(values):
    """One smooth closed curve through a value for each of the N directions."""
    return lambda a: np.interp(a, np.r_[ROUND - 2 * np.pi, ROUND, ROUND + 2 * np.pi], np.tile(values, 3))


def section(v, y, mid, thick=3.0, most=130.0):
    """How far the surface is from the middle line in each direction at a height: the nearest one, so that hair or a chin beyond it does not count."""
    p = v[np.abs(v[:, 1] - y) < thick]
    r, a = np.hypot(p[:, 0] - mid[0], p[:, 2] - mid[1]), turn(p, mid)
    out = np.full(N, np.nan)
    ok = (r > 25) & (r < most)
    for i, q in enumerate(ROUND):
        near = r[ok & (np.abs((a - q + np.pi) % (2 * np.pi) - np.pi) < 0.08)]
        if len(near):
            out[i] = np.percentile(near, 20)
    return out


def dense(v, faces, low=-215.0, high=-85.0, step=2.0):
    """Points all over the head's neck, a few millimetres apart: its own corners are too far from each other to be compared with."""
    tris = np.array([(f[0], f[i], f[i + 1]) for f in faces for i in range(1, len(f) - 1)])
    p = v[tris]
    tris = tris[(p[..., 1].max(1) > low) & (p[..., 1].min(1) < high)]
    p, out = v[tris], []
    longest = np.linalg.norm(p - np.roll(p, 1, 1), axis=2).max(1)
    for n in np.unique(cuts := np.maximum(np.ceil(longest / step).astype(int), 1)):
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1))
        i, j = i[i + j <= n] / n, j[i + j <= n] / n
        q = p[cuts == n]
        out.append((q[:, None, 0] * (1 - i - j)[None, :, None] + q[:, None, 1] * i[None, :, None] + q[:, None, 2] * j[None, :, None]).reshape(-1, 3))
    return np.concatenate(out), tris


def line(body, skin, head, faces):
    """Is the neck bare? Then the height, in each direction, at which body and head are joined: as low as the head's own neck goes on being the
    body's, and above whatever cloth there is. `skin`: which of the body's corners are skin. Returns (middle, heights, how far the body has to come
    forward for it) or None."""
    ours, _ = dense(head, faces)
    p = ours[np.abs(ours[:, 1] - LOW) < 9]  # below the chin, however long it is
    mid = np.array([(p[:, 0].min() + p[:, 0].max()) / 2, (p[:, 2].min() + p[:, 2].max()) / 2])
    # the head's neck stands where the head put it; the body comes to it, front and back by the same
    body, off = body.copy(), 0.0
    for _ in range(3):
        gaps = []
        for y in (-160.0, -154.0, -148.0, -142.0, -136.0, -130.0, -124.0):  # as low as there is skin: higher up a chin may be in the way
            a, b = section(body[skin], y, mid), section(ours, y, mid)
            front, back = np.abs(ROUND) < 0.5, np.abs(ROUND) > np.pi - 0.5
            if min(np.isfinite(a[q]).mean() for q in (front, back)) > 0.7:
                gaps.append((np.nanmedian(b[front] - a[front]) - np.nanmedian(b[back] - a[back])) / 2)
            if len(gaps) == 3:
                break
        if gaps:
            step_ = float(np.clip(np.median(gaps), -45 - off, 45 - off))
            body[:, 2], off = body[:, 2] + step_, off + step_
    levels, good = np.arange(HIGH, LOW - 1, -4.0), []
    for y in levels:
        a, b, c = section(body, y, mid), section(ours, y, mid), section(body[skin], y, mid)
        good.append(((np.abs(a - b) < 26) & (np.abs(a - c) < 1.5)) | ((y > -153) & (np.abs(ROUND) < 1.3)))  # in front there may still be the chin
    good = np.array(good)
    fine = np.where(good.all(0), len(levels), good.argmin(0))  # how many steps down it is skin without a break
    covered = (fine < 2).mean()
    if covered > 0.2:
        print(f"neck: {covered * 100:.0f}% of it is covered: it has a collar, or hair lies on it")
        return None
    high = np.where(fine >= len(levels), LOW, levels[np.clip(fine - 2, 0, len(levels) - 1)])
    known = fine >= 2  # a direction that could not be read goes along with those beside it
    high = np.interp(ROUND, ROUND[known], high[known], period=2 * np.pi)
    high = gaussian_filter1d(maximum_filter1d(high, 5, mode="wrap"), 2.0, mode="wrap")
    print(f"neck: bare; joined between {high.min():.0f} and {high.max():.0f} mm, the body {off:.0f} mm forward")
    return mid, high, off


def on_surface(p, v, tris, k=40):
    """The nearest place of a mesh to every point: (place, its triangle, how much of each corner, which way is out there)."""
    from scipy.spatial import cKDTree

    a, b, c = (v[tris[:, i]] for i in range(3))
    near = cKDTree((a + b + c) / 3).query(p, k=min(k, len(tris)))[1]
    a, b, c, q = a[near], b[near], c[near], p[:, None]
    ab, ac = b - a, c - a
    n = np.cross(ab, ac)
    n /= np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-12)
    d00, d01, d11 = (ab * ab).sum(2), (ab * ac).sum(2), (ac * ac).sum(2)
    d20, d21 = ((q - a) * ab).sum(2), ((q - a) * ac).sum(2)
    under = np.maximum(d00 * d11 - d01 * d01, 1e-12)
    s, t = (d11 * d20 - d01 * d21) / under, (d00 * d21 - d01 * d20) / under
    inside = (s >= 0) & (t >= 0) & (s + t <= 1)
    best = [(np.where(inside, 0, np.inf), np.stack([1 - s - t, s, t], 2))]
    for i, j in ((0, 1), (1, 2), (2, 0)):  # else the nearest place on an edge
        e0, e1 = (a, b, c)[i], (a, b, c)[j]
        f = np.clip(((q - e0) * (e1 - e0)).sum(2) / np.maximum(((e1 - e0) ** 2).sum(2), 1e-12), 0, 1)
        w = np.zeros((*f.shape, 3))
        w[..., i], w[..., j] = 1 - f, f
        best.append((np.zeros_like(f), w))
    w = np.stack([x[1] for x in best])
    at = w[..., :1] * a + w[..., 1:2] * b + w[..., 2:] * c
    far = np.linalg.norm(at - q, axis=3) + np.stack([x[0] for x in best])
    far = far.transpose(1, 0, 2).reshape(len(p), -1)
    pick = far.argmin(1)
    kind, tri = np.unravel_index(pick, (4, near.shape[1]))
    row = np.arange(len(p))
    return at[kind, row, tri], near[row, tri], w[kind, row, tri], n[row, tri]


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def eased(v, tris, much, times):
    """The surface made smooth in place, by moving every corner `much` of the way to the middle of those it is tied to."""
    ends = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    ends = np.unique(np.concatenate([ends, ends[:, ::-1]]), axis=0)
    count = np.maximum(np.bincount(ends[:, 0], minlength=len(v)), 1)[:, None]
    for _ in range(times):
        v += much[:, None] * (np.stack([np.bincount(ends[:, 0], x, len(v)) for x in v[ends[:, 1]].T], 1) / count - v)


def levelled(v, tris, much, reach=28, times=4):
    """Small bumps taken off a broad surface, in place: every corner goes in or out to where its surroundings within `reach` mm
    are on average, however fine the triangles of the bump are. `much`: how far, corner by corner, 0..1."""
    from face.maths import vertex_normals
    from scipy.sparse import csr_matrix
    from scipy.spatial import cKDTree

    here = np.flatnonzero(much > 0.01)
    if not len(here):
        return
    size = np.linalg.norm(np.cross(v[tris[:, 1]] - v[tris[:, 0]], v[tris[:, 2]] - v[tris[:, 0]]), axis=1)
    room = np.bincount(tris.ravel(), np.repeat(size, 3), len(v))[here] + 1e-9
    pairs = cKDTree(v[here]).query_pairs(reach, output_type="ndarray")
    a, b = np.concatenate([pairs, pairs[:, ::-1], np.arange(len(here))[:, None].repeat(2, 1)]).T
    mean = lambda x, ok: (lambda m: np.asarray(m @ x) / np.asarray(m.sum(1)))(csr_matrix((room[b[ok]], (a[ok], b[ok])), (len(here),) * 2))  # noqa: E731
    unit = lambda x: x / np.maximum(np.linalg.norm(x, axis=1), 1e-9)[:, None]  # noqa: E731
    way = unit(mean(vertex_normals(v, tris)[here], np.ones(len(a), bool)))  # of the surface at large: a bump's own sides face anywhere
    same = (way[a] * way[b]).sum(1) > 0.5
    for _ in range(times):
        v[here] += (much[here] * ((mean(v[here], same) - v[here]) * way).sum(1))[:, None] * way


def blank(p, arm, bones):
    """Where a creature's body has to be one plain surface, 0..1: the chest, and all round between the legs."""
    y = {k: float(bones[k][1]) for k in ("hips", "chest", "leftUpperArm")}
    tall = y["leftUpperArm"] - y["hips"]
    chest = smooth(y["chest"] - 0.35 * tall, y["chest"] - 0.2 * tall, p[:, 1]) * (1 - smooth(y["leftUpperArm"] - 0.15 * tall, y["leftUpperArm"], p[:, 1])) * smooth(0, 30, p[:, 2] - bones["chest"][2])
    fork = (1 - smooth(0.12, 0.2, np.abs(p[:, 0]) / tall)) * (1 - smooth(0.05, 0.2, (p[:, 1] - y["hips"]) / tall)) * smooth(-0.45, -0.3, (p[:, 1] - y["hips"]) / tall)
    return np.maximum(chest, fork) * (1 - arm)


def nipples(v, tris, arm, bones, p, c):
    """A generated man's are lumps as wide as a thumb. The lumps are taken off, in place, down to the curve of the chest round them; `marked` then
    paints flat ones of a grown man's size there. `p`, `c`: places all over the body and their colour as generated (linear). Gives, for each side, its middle and the way right, up and out."""
    from face.maths import vertex_normals
    from scipy.spatial import cKDTree

    n, tree, spots = vertex_normals(v, tris), cKDTree(v), []
    wide = (bones["leftUpperArm"][0] - bones["rightUpperArm"][0]) / 2
    centre, high = (bones["leftUpperArm"][0] + bones["rightUpperArm"][0]) / 2, (bones["leftUpperArm"][1] + bones["rightUpperArm"][1]) / 2
    tall = high - bones["hips"][1]

    def curve(at, near, far):
        """The surface round a place without what is right on it: a curved sheet through all between `near` and `far` mm away."""
        k = np.array(tree.query_ball_point(at, far))
        out = n[k].mean(0)
        k, out = k[n[k] @ out > 0], out / max(np.linalg.norm(out), 1e-9)
        right = np.cross((0, 1, 0), out)
        right /= max(np.linalg.norm(right), 1e-9)
        frame = np.stack([right, np.cross(out, right), out])
        terms = lambda q: (lambda x, y: np.stack([np.ones(len(x)), x, y, x * x, x * y, y * y], 1))(*((q - at) @ frame[:2].T / far).T)  # noqa: E731
        ring = k[(np.linalg.norm(v[k] - at, axis=1) > near) & (arm[k] < 0.5)]
        if len(ring) < 20:
            return None
        fit = np.linalg.lstsq(terms(v[ring]), (v[ring] - at) @ out, rcond=None)[0]
        return k, frame, lambda q: (q - at) @ out - terms(q) @ fit

    usual = lambda q, side: np.exp(-((((q[:, 0] - centre) * side / wide - 0.65) / 0.16) ** 2) - (((high - q[:, 1]) / tall - 0.23) / 0.08) ** 2)  # noqa: E731  where they are on nearly everybody
    for side in (1, -1):
        # told by their colour: a small spot darker than the skin round it. A fold under a muscle stands out as much as they do
        zone = np.flatnonzero((usual(p, side) > 0.1) & (tree.query(p, distance_upper_bound=30)[0] < 30) & (p[:, 2] > bones["chest"][2]))
        if len(zone) < 200:
            continue
        q, shade = p[zone], c[zone][:, 1] + 1e-4
        around_ = cKDTree(q)
        some = np.arange(0, len(q), max(1, len(q) // 3000))
        dark = np.zeros(len(some))
        for m, i in enumerate(some):
            k = np.array(around_.query_ball_point(q[i], 32))
            d = np.linalg.norm(q[k] - q[i], axis=1)
            if (d < 7).sum() > 4 and (d > 20).sum() > 20:
                dark[m] = 1 - np.median(shade[k[d < 7]]) / np.median(shade[k[d > 20]])
        best = int(np.argmax(dark * usual(q[some], side)))
        at = q[some[best]].astype(float)
        if dark[best] > 0.12:
            k = np.array(around_.query_ball_point(at, 14))
            w = np.maximum(1 - shade[k] / np.median(shade[around_.query_ball_point(at, 32)]), 0) + 1e-6
            at = (q[k] * w[:, None]).sum(0) / w.sum()
        else:  # nothing to see: where they usually are
            at = q[int(np.argmax(usual(q, side)))].astype(float)
        at = v[tree.query(at)[1]].copy()
        got = curve(at, 24, 46)
        if got is None:
            continue
        k, frame, above = got
        flat = lambda: np.linalg.norm((v[k] - at) @ frame[:2].T, axis=1)  # noqa: E731
        much, was = 1 - smooth(17, 30, flat()), above(v[k])
        whole = np.zeros(len(v))
        whole[k] = much
        v[k] -= (much * was)[:, None] * frame[2]
        eased(v, tris, 0.5 * whole, 12)  # its steep sides leave their triangles bunched up
        v[k] -= (much * above(v[k]))[:, None] * frame[2]
        at = at - above(at[None])[0] * frame[2]
        print(f"skin: a lump of {was[much > 0.9].max():.1f} mm taken off the chest at {at.round()} ({dark[best] * 100:.0f}% darker there), {np.abs(above(v[k])[much > 0.9]).max():.1f} left")
        spots.append((at, frame))
    return spots


def drawn_on(pics, body, at, frame, reach, taken, paint, mask=None):
    """A small thing painted onto the body: `paint` gets the places round `at` (right and up, mm), how far they are, and their colour (linear), and gives the
    new colour, the slope of the surface right and up there, and how much of what was there goes. `mask`: optional full-resolution 0..1 skin mask; nothing
    changes where it is 0. Changes the body's pictures."""
    import cv2
    from scipy.spatial import cKDTree

    import hands
    import paint as pt

    v, faces, whole = body.verts, np.array(body.faces), pics["colour"].shape[0]
    near = np.flatnonzero(np.linalg.norm(v[faces] - at, axis=2).min(1) < reach + 5)
    if not len(near):
        return
    A = pt.Atlas(v, faces[near], [body.tex[i] for i in near], whole)
    ys, xs = np.nonzero(A.mask)
    if not len(ys):
        return
    q = (A.pos[ys, xs] - at) @ frame.T
    d = np.where((A.nrm[ys, xs] @ frame[2] > 0.2) & (np.abs(q[:, 2]) < 30), np.linalg.norm(q[:, :2], axis=1), reach + 1.0)
    old_lin = hands.lin(pics["colour"][ys, xs])
    c, slope, clear = paint(q[:, :2], d, old_lin)
    fine = A.nrm.copy()
    lean = A.nrm[ys, xs] + slope @ frame[:2]
    fine[ys, xs] = lean / np.maximum(np.linalg.norm(lean, axis=1, keepdims=True), 1e-9)
    fine = pt.tangent_normals(A, fine)[ys, xs] * 0.5 + 0.5
    flat = np.float32([0.5, 0.5, 1])
    if mask is not None:
        mask = np.asarray(mask, np.float32)
        if mask.shape != (whole, whole):
            mask = cv2.resize(mask, (whole, whole), interpolation=cv2.INTER_LINEAR)
        mask = np.clip(mask, 0.0, 1.0)
        w = np.where(d < reach, mask[ys, xs], np.float32(0.0))
    else:
        w = (d < reach).astype(np.float32)
    active = w > 0
    touched = np.zeros((whole, whole), bool)
    touched[ys, xs] = active
    if not active.any():
        return
    w3 = w[:, None]
    new_col = pt.enc(np.clip(old_lin * (1 - w3) + c * w3, 0, 1))
    new_nrm = flat + (pics["normal"][ys, xs] - flat) * (1 - clear * w3) + (fine - flat) * w3
    for key, new in (("colour", new_col), ("normal", new_nrm)):
        pics[key][ys, xs] = np.where(active[:, None], new, pics[key][ys, xs])
    # past the edge of a piece of the layout the picture goes on as it is at the edge
    dilated = cv2.dilate(touched.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool) & ~taken
    if mask is not None:
        dilated &= mask > 0
    rows, cols = np.nonzero(dilated)
    on = np.stack(np.nonzero(touched), 1)
    if len(rows) and len(on):
        i = cKDTree(on).query(np.stack([rows, cols], 1))[1]
        src = tuple(on[i].T)
        if mask is None:
            for key in ("colour", "normal"):
                pics[key][rows, cols] = pics[key][src]
        else:
            gw = mask[rows, cols][:, None]
            for key in ("colour", "normal"):
                pics[key][rows, cols] = pics[key][rows, cols] * (1 - gw) + pics[key][src] * gw


def marked(pics, body, spots, taken):
    """A man's nipples as they are: a flat oval of darker skin 26 mm by 21, and a low bud of 5 mm in it. `spots`: from `nipples`; `taken`: which dots of
    the pictures belong to the body at all. Changes the body's pictures."""

    def paint(q, d, c):
        skin, clear = np.median(c[(d > 26) & (d < 40)], 0), (1 - smooth(17, 29, d))[:, None]
        c = c * (1 - clear) + skin * np.clip(c / np.maximum(skin, 1e-4), 0.97, 1.03) * clear  # what was painted on the lump goes
        turned = np.arctan2(q[:, 1], q[:, 0])
        oval = np.hypot(q[:, 0] / 13, q[:, 1] / 10.5) * (1 + 0.04 * np.sin(3 * turned + 1) + 0.03 * np.sin(5 * turned))  # no edge is a drawn line
        oval = np.where(d < 40, 1 - smooth(0.72, 1.16, oval), 0)[:, None]
        bud = np.exp(-((d / 3.0) ** 2))[:, None]
        c = c * (1 - oval * (1 - np.array([0.80, 0.63, 0.60]))) * (1 - bud * (1 - np.array([0.88, 0.80, 0.80])))
        # the bud, 1 mm high, as shade: it is smaller than the body's triangles
        return c, 1.0 * bud * 2 / 3.0**2 * q, clear

    for at, frame in spots:
        drawn_on(pics, body, at, frame, 40, taken, paint)


def joined(face, v, tris, tex, weights, mid, high, naked=False, wide=85.0, lift=0.35):
    """The body cut along the line and laid onto the head's neck. `face`: the head's part, changed in place: its shapes hold still where the body
    begins, and below that it goes down inside. `naked`: no cloth anywhere near, so the skin may be made smooth there. Returns the body and
    the ring's corners."""
    from scipy.spatial import cKDTree

    import hands

    level = around(high)
    s = v[:, 1] - level(turn(v, mid))
    off = np.hypot(v[:, 0] - mid[0], v[:, 2] - mid[1])
    n = len(v)
    v, tris, tex, weights, _ = hands.sliced(v, tris, tex, weights, s, 0.0, (off < 150) & (s > -60))
    ring = np.arange(n, len(v))
    if len(ring) < 20:
        raise SystemExit("The generated body has no clean neck to put the head on. Try another seed.")
    # what is left above the cut (a chin, a lock of hair) goes: nothing there belongs to the body
    keep = [i for i, f in enumerate(tris) if not (np.mean(v[f, 1] - level(turn(v[f], mid))) > 3 and np.hypot(v[f, 0] - mid[0], v[f, 2] - mid[1]).min() < 150)]
    tris, tex = [tris[i] for i in keep], [tex[i] for i in keep]

    # the head: still at the ring, and lower down narrower than the body round it
    head = face.verts.copy()
    d = head[:, 1] - level(turn(head, mid))
    r = np.hypot(head[:, 0] - mid[0], head[:, 2] - mid[1])
    low = (d < 60) & (face.weights["neck"] > 0.3)
    still = np.where(low, smooth(0, 16, d), 1)[:, None]
    face.shapes = {k: x * still for k, x in face.shapes.items()}
    a = turn(v, mid)

    def gaps(on):
        """How far the ring is from the head's neck, direction by direction."""
        go = np.zeros((N, 3))
        for i, q in enumerate(ROUND):
            w = np.exp(-(((a[ring] - q + np.pi) % (2 * np.pi) - np.pi) / 0.14) ** 2)
            go[i] = (w[:, None] * (on - v[ring])).sum(0) / max(w.sum(), 1e-9)
        return go

    if naked:  # the head's neck comes most of the way to the body's, or its throat would stand out like a step
        go = gaps(on_surface(v[ring], head, dense(head, face.faces)[1])[0]) * (-0.7, 0, -0.7)
        go = gaussian_filter1d(go, 3, axis=0, mode="wrap")
        head += np.stack([around(go[:, j])(turn(head, mid)) for j in range(3)], 1) * ((1 - smooth(4, 48, d)) * smooth(0.15, 0.6, face.weights["neck"]))[:, None]
        r = np.hypot(head[:, 0] - mid[0], head[:, 2] - mid[1])
    f = 1 - np.where(low, 14 * smooth(*((-8, -32) if naked else (-20, -50)), d), 0) / np.maximum(r, 1)
    head[:, 0], head[:, 2] = mid[0] + (head[:, 0] - mid[0]) * f, mid[1] + (head[:, 2] - mid[1]) * f
    if naked:  # what stands out on the throat (its cords, a fold) does not end at the ring like a cut
        much = smooth(-45, -10, d) * (1 - smooth(8, 48 + 35 * smooth(1.2, 1.9, np.abs(turn(head, mid))), d)) * smooth(0.15, 0.6, face.weights["neck"]) * (r < 120)
        flat = np.array([(q[0], q[i], q[i + 1]) for q in face.faces for i in range(1, len(q) - 1)])
        for _ in range(24):  # in, and out again: the neck keeps its width
            eased(head, flat, 0.6 * much, 1)
            eased(head, flat, -0.62 * much, 1)
    face.verts = head.copy()
    _, near = dense(head, face.faces)
    # the skin round the ring goes along with it, less and less
    on = on_surface(v[ring], head, near)[0]
    go = gaps(on)
    print(f"neck: the body's was {np.linalg.norm(on - v[ring], axis=1).mean():.1f} mm from the head's on average, {np.linalg.norm(on - v[ring], axis=1).max():.1f} at most")
    far = cKDTree(v[ring]).query(v)[0]
    much = 1 - smooth(0, wide, far)
    v += np.stack([around(go[:, j])(a) for j in range(3)], 1) * much[:, None]
    # close to the ring it follows the head's surface itself, just outside of it: that goes on under it to its next row of corners
    here = np.nonzero(far < 45)[0]
    place, tri, share, out = on_surface(v[here], head, near)
    out = out * np.sign((out * (head[near[tri]].mean(1) - (mid[0], 0, mid[1])) * (1, 0, 1)).sum(1))[:, None]
    f = ((1 - smooth(*((3, 20) if naked else (4, 34)), far[here])) * (1 - smooth(6, 14, np.linalg.norm(place - v[here], axis=1))))[:, None]  # a shirt keeps its distance
    lift = (0.04 + (1.2 if naked else lift) * smooth(0, 7, far[here]))[:, None]  # flush at the ring itself
    v[here] = v[here] * (1 - f) + (place + out * lift) * f
    under = ((v[here] - place) * out).sum(1)
    v[here] += out * (np.maximum(lift[:, 0] - under, 0) * (far[here] < (22 if naked else 36)))[:, None]
    # the bones hold both alike where they meet
    f = (1 - smooth(0, 70, far[here]))[:, None]
    names = [k for k in ("neck", "head") if k in face.weights]
    theirs = {k: (face.weights[k][near[tri]] * share).sum(1) for k in names}
    total = np.maximum(sum(theirs.values()), 1e-6)
    for k in weights:
        weights[k][here] = weights[k][here] * (1 - f[:, 0]) + (theirs[k] / total if k in names else 0) * f[:, 0]
    if naked:  # the last unevenness between the two
        eased(v, np.array(tris), 0.6 * smooth(1, 14, far) * (1 - smooth(45, 85, far)), 14)
    print(f"neck: joined in a ring of {len(ring)} corners")
    return v, tris, tex, weights, ring


kind = lambda x: np.concatenate([x / (x.sum(-1, keepdims=True) + 0.05) * 2.0, x.mean(-1, keepdims=True) * 0.25], -1)  # noqa: E731  what colour it is, more than how bright


def plainer(pics, atlas, ys, xs, p, c, much, even=0.0):
    """Skin with fewer and fewer spots and lines of its own, where it goes over into plainer skin. `p`, `c`: place and colour (linear) of the dots of a small atlas,
    `much`: how plain, 0..1; `even`: how much of a pale or red patch as broad as a hand goes too. Changes the pictures; returns the new colours."""
    import cv2
    from scipy.spatial import cKDTree

    import hands
    import paint as pt

    near, gain = much > 0.01, np.ones_like(c)
    few = np.random.default_rng(0).permutation(np.flatnonzero(near))[:4000]
    far, i = cKDTree(p[few]).query(p[near], k=min(300, len(few)), workers=-1)
    w = np.exp(-((far / 24.0) ** 2))[..., None]
    round_ = (c[few][i] * w).sum(1) / w.sum(1)
    round_ = round_ ** (1 - even) * np.median(round_, 0) ** even
    gain[near] = (round_ / np.maximum(c[near], 1e-4)) ** much[near][:, None]
    up = lambda x: cv2.resize(pt.grow(hands._onto(atlas, ys, xs, x.astype(np.float32)), atlas.mask, 8), pics["colour"].shape[1::-1])  # noqa: E731
    fine = hands.lin(np.asarray(pics["colour"], np.float32))
    spot = cv2.GaussianBlur(fine, (0, 0), len(fine) / atlas.size)  # and what is finer than the atlas
    m = up(much)[..., None]
    pics["colour"] = pt.enc(np.clip(spot * up(gain) * np.clip(fine / np.maximum(spot, 1e-4), 0.3, 3) ** (1 - 0.7 * m), 0, 1)).astype(np.float32)
    pics["normal"] = (np.asarray(pics["normal"], np.float32) * (1 - 0.8 * m) + np.float32([0.5, 0.5, 1]) * 0.8 * m).astype(np.float32)
    return c * gain


def tones(pics, body, ring, face, skin, mid, high, wide=130.0, size=1024, bare=None):
    """The body's skin takes the shade the head's neck has at the ring, all round it, and keeps it less and less further down, and
    its shine. `pics`, `skin`: the pictures of body and head; `ring`: the ring's corners; `bare`: where the body is bare, if that is known (a picture, 0..1).
    Changes the body's pictures; returns how much of the head's own was made plain (a picture, 0..1), if any was."""
    import cv2
    from scipy.spatial import cKDTree

    import hands
    import paint as pt

    shrink = lambda x: hands.lin(cv2.resize(np.asarray(x, np.float32), (size, size), interpolation=cv2.INTER_AREA))  # noqa: E731
    level, got, colour = around(high), [], pics["colour"]
    for part, picture, sign in ((face, skin["colour"], 1), (body, colour, -1)):
        A = pt.Atlas(part.verts, part.faces, part.tex, size)
        ys, xs = np.nonzero(A.mask)
        p = A.pos[ys, xs].astype(float)
        d = (p[:, 1] - level(turn(p, mid))) * sign
        beside = (d > 1) & (d < 14) & (np.hypot(p[:, 0] - mid[0], p[:, 2] - mid[1]) < 110)
        got.append((A, ys, xs, p, shrink(picture)[ys, xs], beside))
    (H, hy, hx, ph, ch, bh), (A, ys, xs, p, c, b) = got
    wiped = None
    if bare is not None:  # the last of the head's skin grows plain towards the ring: its spots and lines would stop there all at once
        back = smooth(1.6, 2.4, np.abs(turn(ph, mid)))
        up_ = ph[:, 1] - level(turn(ph, mid))
        much = 0.9 * (1 - smooth(8, 62 + 50 * back, up_)) * (up_ > -40) * (np.hypot(ph[:, 0] - mid[0], ph[:, 2] - mid[1]) < 110)
        ch = plainer(skin, H, hy, hx, ph, ch, much, even=0.7)
        wiped = pt.grow(hands._onto(H, hy, hx, much.astype(np.float32)), H.mask, 8)
    mean = lambda q, x: np.stack([np.median(x[near], 0) if (near := np.abs((q - g + np.pi) % (2 * np.pi) - np.pi) < 0.25).sum() > 5 else np.full(3, np.nan) for g in ROUND])  # noqa: E731
    enc = pt.enc
    d = cKDTree(ring).query(p)[0]
    own = np.median(kind(enc(c[b])), 0)
    # the cloth there, if any: what the picture holds a little further down, unless that is skin too
    from scipy.cluster.vq import kmeans2

    down = c[(d > 30) & (d < 80)]
    mids, of = kmeans2(kind(enc(down)), 3, seed=1, minit="++")
    sorts = [np.median(down[of == i], 0) for i in range(3) if bare is None and (of == i).mean() > 0.25 and np.linalg.norm(mids[i] - own) > 0.14]

    def share(x):
        """How much of the way from skin to cloth a colour is, 0..1, and how far off that way."""
        k = kind(enc(np.clip(x, 0, 1)))
        far = np.linalg.norm(k - own, axis=-1)
        if not sorts:
            return np.clip((far - 0.12) / 0.10, 0, 1), far, np.zeros(far.shape, int)
        way = np.stack([kind(enc(q)) - own for q in sorts])
        t = np.stack([((k - own) @ w) / (w @ w) for w in way])
        which = np.stack([np.linalg.norm(k - own - w, axis=-1) for w in way]).argmin(0)
        t = np.take_along_axis(t, which[None], 0)[0]
        return np.clip(t, 0, 1), np.linalg.norm(k - own - t[..., None] * way[which], axis=-1), which

    skinny = lambda x: 1 - smooth(0.35, 0.65, share(x)[0])  # noqa: E731
    b &= skinny(c) > 0.5  # a shirt's edge is no skin
    ratio = mean(turn(ph[bh], mid), ch[bh]) / np.maximum(mean(turn(p[b], mid), c[b]), 1e-4)
    for j in range(3):
        ok = np.isfinite(ratio[:, j])
        ratio[:, j] = gaussian_filter1d(np.interp(ROUND, ROUND[ok], ratio[ok, j], period=2 * np.pi), 3 if bare is None else 6, mode="wrap")
    ratio = np.clip(ratio, 0.4, 2.5)
    fade = 1 - smooth(0, wide, d)
    a = turn(p, mid)
    gain = np.stack([around(ratio[:, j])(a) for j in range(3)], 1) ** fade[:, None]
    whole = colour.shape[0]
    up = lambda x: cv2.resize(pt.grow(hands._onto(A, ys, xs, x.astype(np.float32)), A.mask, 8), (whole, whole))  # noqa: E731
    m = skinny(hands.lin(colour))[..., None] if bare is None else bare[..., None]
    print(f"neck: the body's skin at the ring takes {ratio.min(0).round(2)} to {ratio.max(0).round(2)} of its colour")
    new = hands.lin(colour) * (1 + (up(gain) - 1) * m)
    # the shine of the head's neck, and the scan's dents calmer the nearer they are to it
    shine = cv2.resize(np.asarray(skin["surface"], np.float32), (size, size), interpolation=cv2.INTER_AREA)[hy[bh], hx[bh], 1]
    calm = up(fade)[..., None] * m
    pics["normal"] = (pics["normal"] * (1 - 0.6 * calm) + np.float32([0.5, 0.5, 1]) * 0.6 * calm).astype(np.float32)
    half = cv2.resize(calm.astype(np.float32), pics["surface"].shape[1::-1])
    pics["surface"][..., 1] = pics["surface"][..., 1] * (1 - half) + float(np.median(shine)) * half
    pics["colour"] = enc(np.clip(new, 0, 1)).astype(np.float32)

    # near the ring every place is either skin or cloth, as the clean places round it are; smears of both, shadows and locks of the old hair go
    want = mean(turn(ph[bh], mid), ch[bh])
    want = np.stack([around(gaussian_filter1d(np.interp(ROUND, ROUND[ok := np.isfinite(want[:, j])], want[ok, j], period=2 * np.pi), 3 if bare is None else 6, mode="wrap"))(a) for j in range(3)], 1)
    t, off, _ = share(c)
    here, is_skin, is_cloth = d < 110, (t < 0.25) & (off < 0.10), (t > 0.72) & (off < 0.12)
    if not sorts:  # bare all round
        plain, much = want[here], 1 - smooth(14, 80, d[here])
    elif not (here & is_cloth).any() or not (here & is_skin).any():
        return
    else:
        sure = np.nonzero(here & (is_skin | is_cloth))[0]
        far, i = cKDTree(p[sure]).query(p[here], k=48, workers=-1)
        w = np.exp(-((far / 4.0) ** 2)) + np.exp(-((far / 14.0) ** 2)) * 1e-3 + 1e-12
        f = 1 - smooth(0.42, 0.58, (w * is_cloth[sure][i]).sum(1) / w.sum(1))
        good = np.nonzero(here & is_cloth)[0]
        far, i = cKDTree(p[good]).query(p[here], k=48, workers=-1)
        w = np.exp(-((far / 8.0) ** 2)) + 1e-9
        plain = f[:, None] * want[here] + (1 - f)[:, None] * (c[good][i] * w[..., None]).sum(1) / w.sum(1)[:, None]
        odd = np.maximum(smooth(0.15, 0.30, 1 - t), smooth(0.08, 0.16, off))[here]
        much = f * (1 - smooth(30, 85, d[here])) + (1 - f) * odd * (1 - smooth(60, 100, d[here]))
    print(f"neck: {(much > 0.5).mean() * 100:.0f}% of what is painted round the ring was made plain skin or plain cloth")

    def full(x):
        out = np.zeros((len(p), x.shape[1]), np.float32)
        out[here] = x
        return up(out).reshape(whole, whole, -1)

    round_ = cv2.GaussianBlur(new.astype(np.float32), (0, 0), whole / 1400)
    plain, much = full(plain) * np.clip(new / np.maximum(round_, 1e-4), 0.93, 1.07), full(much[:, None]) * (1 if bare is None else m)
    pics["colour"] = enc(np.clip(new * (1 - much) + plain * much, 0, 1)).astype(np.float32)
    return wiped


def inked(even, plain, p, up, bones, at, dot):
    """Where a tattoo is, 0..1: what is much darker than the skin, with some width, where it was said to be. None: nowhere."""
    import cv2

    from skinmarks import region

    at = [q for q in at if q[0] not in ("face", "hand")]
    if not at:
        return None
    here = np.max([region(p, bones, *q) for q in at], 0)
    dark = np.log(np.maximum((even @ np.float32([0.3, 0.6, 0.1])), 1e-3) / float(plain @ np.array([0.3, 0.6, 0.1])))
    ink = smooth(0.35, 0.75, -dark).astype(np.float32)
    ink = ink * smooth(0.25, 0.5, cv2.GaussianBlur(ink, (0, 0), 1.6 / dot))  # a hair is none
    ink = cv2.GaussianBlur(cv2.dilate(ink, np.ones((3, 3), np.uint8), iterations=max(1, round(1.2 / dot))), (0, 0), 0.6 / dot) * up(here)
    print(f"skin: tattoos over {(ink > 0.5).mean() * 100:.1f}% of the picture")
    return ink[..., None]


def evened(pics, body, goal, cloth=None, bones=None, top=0.0, chest=False, size=1024, wish=None):
    """The skin of a base body in one plain tone, the head's: each side of it was painted from a picture with its own light. And its underwear
    with clean edges (wear.py), under which the body is smoothed. `goal`: the colour asked for, `cloth`: that of the underwear (None: there is
    none), both sRGB 0..1; `bones`: where they start, `top`: where the neck ends, `chest`: the underwear has
    an upper part too. `wish`: what was asked for of build and skin (asked.py). Without it the body is refused: people are never made bare. Changes `pics` and the body's corners; returns where it is bare."""
    import cv2
    from scipy.spatial import cKDTree

    import hands
    import paint as pt
    import torso
    from face.maths import vertex_normals
    from wear import Wear, arms

    hue = lambda x: x / (x.sum(-1, keepdims=True) + 0.05)  # noqa: E731
    colour = pics["colour"]
    whole = colour.shape[0]
    wish = wish or {"build": 0.0, "round": False, "marks": {}}
    build, marks = wish["build"], wish["marks"]
    formed = max([marks[k]["much"] for k in ("leathery", "rough", "scaly", "warty", "wrinkles") if k in marks], default=0.0)  # skin with a relief: the picture's is kept too
    A = pt.Atlas(body.verts, body.faces, body.tex, size)
    ys, xs = np.nonzero(A.mask)
    p = A.pos[ys, xs].astype(float)
    small = cv2.resize(colour, (size, size), interpolation=cv2.INTER_AREA)[ys, xs]
    c = hands.lin(small)
    goal = np.asarray(goal, float)
    up = lambda x: cv2.resize(pt.grow(hands._onto(A, ys, xs, x.astype(np.float32)), A.mask, 8), (whole, whole))  # noqa: E731
    is_skin, rng = np.ones(len(p), np.float32), np.random.default_rng(0)
    skin = lambda x: np.ones(x.shape[:-1], np.float32)  # noqa: E731
    deep, bare, prot, wear, spots, pit = np.full(len(p), -500.0), np.ones((whole, whole), np.float32), np.zeros((whole, whole), np.float32), None, [], None
    if cloth is None:
        v, tris = body.verts, np.array(body.faces)
        plain = blank(v, arms(v, vertex_normals(v, tris), bones), bones)
        B_pre = pt.Atlas(v, body.faces, body.tex, whole)
        prot_pre = np.zeros((whole, whole), np.float32)
        for j in range(0, whole, 256):
            m = B_pre.mask[j : j + 256]
            if m.any():
                q = B_pre.pos[j : j + 256][m].astype(float)
                prot_pre[j : j + 256][m] = blank(q, arms(q, B_pre.nrm[j : j + 256][m], bones), bones)
        prot_pre = pt.grow(prot_pre, B_pre.mask, 8)
        del B_pre
        torso.shaped(v, tris, (1 - plain) * smooth(0, 25, top - v[:, 1]) * smooth(20, 90, v[:, 1] - max(bones["leftFoot"][1], bones["rightFoot"][1])), build, bones)
        eased(v, tris, 0.6 * plain, 40)
        levelled(v, tris, plain * smooth(bones["hips"][1], bones["spine"][1], v[:, 1]))
    else:
        t = hue(np.asarray(cloth, float))
        first = np.linalg.norm(hue(small) - hue(goal), axis=1) < np.linalg.norm(hue(small) - t, axis=1)
        t = np.median(hue(small[~first]), 0) if (~first).mean() > 0.03 else t
        way = np.median(hue(small[first]), 0) - t
        skin = lambda x: smooth(0.45, 0.75, ((hue(x) - t) @ way) / (way @ way)).astype(np.float32)  # noqa: E731
        is_skin = skin(small)
        # every place is what most of it round there is, and from that come the lines
        few = rng.permutation(len(p))[:120000]
        d, i = cKDTree(p[few]).query(p[few], k=48, workers=-1)
        w = np.exp(-((d / 10.0) ** 2)) + 1e-9
        vote = 1 - (is_skin[few][i] * w).sum(1) / w.sum(1)
        v, tris = body.verts, np.array(body.faces)
        arm = arms(p, A.nrm[ys, xs], bones)
        wear = Wear(p[few], vote, arm[few], bones, top)
        print(f"skin: underwear: {wear}")
        if wear.lower is None or (chest and wear.upper is None):
            raise SystemExit("The generated body does not clearly wear its plain underwear, and people are never made without. Try another seed.")
        # the seams and straps the generated body has of its own go
        limb = arms(v, vertex_normals(v, tris), bones)
        pit = torso.settled(v, tris, limb, bones, (1 - smooth(-14, -2, wear.inside(v, limb))) * smooth(0, 25, top - v[:, 1]), build, wish["round"])
        if pit and torso.unfolded(body.tex, v, tris, *pit):  # its layout changed there: read the pictures again
            A = pt.Atlas(v, body.faces, body.tex, size)
            ys, xs = np.nonzero(A.mask)
            p = A.pos[ys, xs].astype(float)
            small = cv2.resize(colour, (size, size), interpolation=cv2.INTER_AREA)[ys, xs]
            c, is_skin, arm = hands.lin(small), skin(small), arms(p, A.nrm[ys, xs], bones)
        spots = [] if chest else nipples(v, tris, limb, bones, p, c)
        eased(v, tris, 0.55 * wear.fitted(v, limb) * smooth(0, 25, top - v[:, 1]), 14)
        A = pt.Atlas(v, body.faces, body.tex, size)
        p = A.pos[ys, xs].astype(float)
        deep = wear.inside(p, arm)
        # the lines themselves as sharp as the picture is
        B = pt.Atlas(v, body.faces, body.tex, whole)
        rows, mask = np.zeros((whole, whole, 2), np.float32), B.mask.copy()

        def drawn(q, n):
            q = wear.inside(q, arms(q, n, bones))
            return np.stack([1 - smooth(-0.6, 0.6, q), np.exp(-(((q - 7) / 0.7) ** 2)) * 0.22 + (1 - smooth(0, 2.5, q)) * (q > -0.6) * 0.25], 1)  # its seam and its rim

        for j in range(0, whole, 256):
            m = B.mask[j : j + 256]
            rows[j : j + 256][m] = drawn(B.pos[j : j + 256][m].astype(float), B.nrm[j : j + 256][m])
        # a triangle with next to no room in the picture misses every dot of it, and would take the colour of whatever lies beside it there
        room = np.array(body.tex, float) * whole
        (x1, y1), (x2, y2) = (room[:, 1] - room[:, 0]).T, (room[:, 2] - room[:, 0]).T
        tiny = np.nonzero(np.abs(x1 * y2 - x2 * y1) / 2 < 60)[0]
        q = v[tris[tiny]]
        lean = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])
        for one, value in zip(tiny, drawn(q.mean(1), lean / np.maximum(np.linalg.norm(lean, axis=1, keepdims=True), 1e-9))):
            (x1, y1), (x2, y2) = np.floor(room[one].min(0)).astype(int).clip(0), np.ceil(room[one].max(0)).astype(int) + 1
            free = ~B.mask[y1:y2, x1:x2]
            rows[y1:y2, x1:x2][free], mask[y1:y2, x1:x2][free] = value, True
        rows = pt.grow(rows, mask, 8)
        mask = B.mask.copy()
        bare, line = rows[..., 0], rows[..., 1]
        del B

    # what plain skin has of its own (and, for creatures, where the protected blank regions lie)
    B = pt.Atlas(v, body.faces, body.tex, whole)
    own_ = np.zeros((whole, whole, 3), np.float32)
    for j in range(0, whole, 256):
        m = B.mask[j : j + 256]
        if m.any():
            q = B.pos[j : j + 256][m]
            own_[j : j + 256][m] = np.stack(torso.skin(q), 1)
            if cloth is None:
                prot[j : j + 256][m] = blank(q.astype(float), arms(q.astype(float), B.nrm[j : j + 256][m], bones), bones)
    own_ = pt.grow(own_, B.mask, 8)
    if cloth is None:
        prot = np.clip(np.maximum(prot_pre, pt.grow(prot, B.mask, 8)), 0.0, 1.0)
    del B
    size_ = lambda q: np.linalg.norm(np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0]), axis=1).sum()  # noqa: E731
    dot = float(np.sqrt(size_(v[tris]) / size_(np.pad(np.array(body.tex, float) * whole, ((0, 0), (0, 0), (0, 1))))))  # how many mm a dot of the pictures is

    def broad(pick, far, k, most=15000):
        """The colour round every place, of the picked ones."""
        few = rng.permutation(np.nonzero(pick)[0])[:most]
        d, i = cKDTree(p[few]).query(p, k=k, workers=-1)
        w = np.exp(-((d / far) ** 2)) + 1e-9
        return (c[few][i] * w[..., None]).sum(1) / w.sum(1)[:, None]

    def calm(x, of, tint, light):
        """No mark stands out by more than a little: two pictures seldom put one in the same place, and shade is the game's own to make."""
        off = np.log(np.maximum(x, 1e-4) / of)
        grey = off.mean(-1, keepdims=True)
        return of * np.exp(light * np.tanh(grey / light) + tint * np.tanh((off - grey) / tint))

    good, plain = (is_skin > 0.9) & (deep < -8), hands.lin(goal)
    near = broad(good, 60.0, 80)
    gain = plain / np.maximum(near, 1e-4) * np.clip((near / np.maximum(broad(good, 14.0, 64, 120000), 1e-4)) ** 0.55, 0.6, 1.6)
    print(f"skin: {(deep < 0).mean() * 100:.0f}% of the body is bare")
    light, tint = (0.03, 0.02) if wear is None else (0.012, 0.008)  # what the pictures hold beyond that is their light, their seams and blotches
    open_skin = (bare * (1.0 - prot)).astype(np.float32)
    was, f, open_f, own = hands.lin(colour), bare[..., None], open_skin[..., None], skin(colour)[..., None]
    gain = up(np.clip(gain, 0.3, 4))
    new = f * calm(own * was * gain + (1 - own) * plain, plain, tint, light)
    if "tattoos" in marks and (ink := inked(even := was * gain, plain, p, up, bones, marks["tattoos"]["at"], dot)) is not None:
        ink = ink * open_f
        new = new * (1 - ink) + ink * np.minimum(even, plain * 1.1)  # nobody but the pictures knows what it looks like
    keep = np.float32((1 - 0.22 * max(build, 0)) * (1 - 0.45 * formed))  # carved deep is what was asked for
    if wear is not None:
        flat = np.float32(0.94) * keep
        cloths = np.median(c[(is_skin < 0.1) & (deep > 8)], 0)
        new += (1 - f) * calm((1 - own) * was + own * cloths, cloths, 0.008, 0.02) * (1 - line[..., None])
    else:
        flat = (np.float32(0.85) * keep * (1 - prot) + np.float32(0.95) * prot)[..., None]  # protected creature regions stay >=95% smooth
    new *= np.exp((own_[..., 1:2] + own_[..., 2:] * np.float32([0.6, -0.5, -0.5])) * open_f)
    pics["colour"] = pt.enc(np.clip(new, 0, 1)).astype(np.float32)
    # a plain body: the generated one is carved deeper than skin is
    pics["normal"] = (pics["normal"] * (1 - flat) + np.float32([0.5, 0.5, 1]) * flat).astype(np.float32)
    gy, gx = np.gradient(own_[..., 0], dot)  # and skin's own fine lines, everywhere alike
    pics["normal"][..., :2] -= 0.5 * np.stack([gx, gy], 2) * open_f
    if spots:
        marked(pics, body, spots, mask)
    if pit:
        drawn_on(pics, body, *pit, 34, mask, lambda q, d, c: (*torso.sunk(q, c), 1 - smooth(8, 16, d)[:, None]), mask=bare)
    half = cv2.resize(bare, pics["surface"].shape[1::-1])
    prot_half = cv2.resize(prot, pics["surface"].shape[1::-1])
    own = 0.4 * (1 - half)  # skin shines alike all over, and the folds that shaded it are gone
    pics["surface"][..., 1] = pics["surface"][..., 1] * own + (1 - own) * (0.52 * half + 0.9 * (1 - half))
    ao_clear = (0.7 * (1 - 0.5 * max(build, 0)) * (1 - prot_half) + 0.95 * prot_half) * half
    pics["surface"][..., 0] = 1 - (1 - pics["surface"][..., 0]) * (1 - ao_clear)
    return open_skin
