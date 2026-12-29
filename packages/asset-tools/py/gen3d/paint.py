"""Puts pictures of a model onto the model: each was drawn over a render of it from a known side (see views.py), so every texel can look up
its colour in every picture that sees it.

    line up   each picture is nudged so that its features lie on the mesh's (marks for a face, dense flow against the render for the rest)
    even out  pictures of one thing differ a little in brightness and tint: each is matched to the first where both see the same place
    unlight   what is left of soft shading is divided out, so the game's own light is the only one
    blend     broad colour is averaged over all that see a texel, fine detail comes from the one that sees it best, so nothing ghosts"""

import cv2
import numpy as np
from scipy.interpolate import RBFInterpolator
from scipy.ndimage import distance_transform_edt

import gl



def gaussian_filter(x, s):
    """A blur that costs the same however wide it is: wide ones are done on a smaller picture."""
    x = np.asarray(x, np.float32)
    f = 1
    while s / f > 6 and min(x.shape[:2]) // (f * 2) >= 32:
        f *= 2
    if f == 1:
        return cv2.GaussianBlur(x, (0, 0), float(s))
    h, w = x.shape[:2]
    small = cv2.resize(x, (w // f, h // f), interpolation=cv2.INTER_AREA)
    return cv2.resize(cv2.GaussianBlur(small, (0, 0), float(s) / f), (w, h), interpolation=cv2.INTER_LINEAR)


lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((np.clip(c, 0, 1) + 0.055) / 1.055) ** 2.4)  # noqa: E731
enc = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.clip(c, 1e-9, 1) ** (1 / 2.4) - 0.055)  # noqa: E731


def warp_by_points(picture, have, want, reach=0.12):
    """Bend `picture` so that pixels `have` land on `want`; far from them it stays."""
    h, w = picture.shape[:2]
    step = 16
    gy, gx = np.mgrid[0 : h + step : step, 0 : w + step : step].astype(float)
    grid = np.column_stack([gx.ravel(), gy.ravel()])
    move = RBFInterpolator(want, have - want, smoothing=4.0, kernel="thin_plate_spline", neighbors=min(80, len(want)))(grid)
    near = np.min(np.linalg.norm(grid[:, None] - want[None], axis=2), axis=1) / (reach * h)
    move *= np.clip(1.5 - near, 0, 1)[:, None]
    field = np.stack([cv2.resize(move[:, k].reshape(gx.shape).astype(np.float32), (gx.shape[1] * step, gx.shape[0] * step), interpolation=cv2.INTER_CUBIC)[step // 2 : step // 2 + h, step // 2 : step // 2 + w] for k in (0, 1)], 2)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    return cv2.remap(picture, xx + field[..., 0], yy + field[..., 1], cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE)


def warp_by_outline(picture, mask_have, mask_want):
    """Bend a picture so that its cut-out has the render's outline (dense flow between the two soft masks)."""
    soft = lambda m: gaussian_filter(m.astype(np.float32), 3)  # noqa: E731
    a = np.clip(cv2.distanceTransform(mask_want.astype(np.uint8), cv2.DIST_L2, 5), 0, 40) + 60 * soft(mask_want)
    b = np.clip(cv2.distanceTransform(mask_have.astype(np.uint8), cv2.DIST_L2, 5), 0, 40) + 60 * soft(mask_have)
    flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(np.uint8(a * 2.5), np.uint8(b * 2.5), None)
    flow = cv2.GaussianBlur(flow, (0, 0), 9)
    h, w = mask_want.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    return cv2.remap(picture, xx + flow[..., 0], yy + flow[..., 1], cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE)


class Atlas:
    """Where each texel of a mesh is. `pos`, `nrm`: (size, size, 3); row 0 is v = 0."""

    def __init__(self, verts, faces, tex, size):
        from face.maths import triangles, vertex_normals

        tris = triangles(faces)
        uv = np.array([uvs[c] for uvs in tex for i in range(1, len(uvs) - 1) for c in (0, i, i + 1)])
        self.verts, self.tris, self.uv, self.size = np.asarray(verts, float), tris, uv, size
        self.mesh = gl.Mesh(verts, tris, vertex_normals(self.verts, tris), uv)
        b = self.mesh.draw(None, (size, size))
        self.pos, self.nrm, self.mask = b["pos"].astype(np.float32), b["nrm"].astype(np.float32), b["mask"]
        self.nrm /= np.maximum(np.linalg.norm(self.nrm, axis=2, keepdims=True), 1e-6)


def grow(image, mask, far=24):
    """Paint carried a little past the edge of every island, so mip-maps find no gap."""
    _, near = cv2.distanceTransformWithLabels((~mask).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    ys, xs = np.nonzero(mask)
    where = np.zeros(near.max() + 1, np.int64)
    where[near[ys, xs]] = np.arange(len(ys))
    i = where[near]
    return image[ys[i], xs[i]]


def sample(atlas, picture, cam, blockers=(), good=None, edge=6, slack=None, power=2.0, lens_power=None):
    """The picture's colour (linear light) at every texel, and how well it sees it. `blockers`: other meshes that can hide this one.
    `good`: the pixels of the picture that show the thing (its cut-out)."""
    h, w = picture.shape[:2]
    b = atlas.mesh.draw(cam, (w, h))
    depth_mask = b["mask"]
    ys, xs = np.nonzero(atlas.mask)
    p, n = atlas.pos[ys, xs].astype(float), atlas.nrm[ys, xs]
    xy, far = gl.project(p, cam, (w, h))
    inside = (xy[:, 0] > 1) & (xy[:, 0] < w - 2) & (xy[:, 1] > 1) & (xy[:, 1] < h - 2)
    depth = np.full((h, w), 1e9, np.float32)
    _, dz = gl.project(b["pos"].reshape(-1, 3), cam, (w, h))
    depth = np.where(depth_mask, dz.reshape(h, w), 1e9).astype(np.float32)
    for m in blockers:
        c = m.draw(cam, (w, h))
        _, dz = gl.project(c["pos"].reshape(-1, 3), cam, (w, h))
        depth = np.minimum(depth, np.where(c["mask"], dz.reshape(h, w), 1e9)).astype(np.float32)
    # texels just behind an outline are not trusted: the nearest depth in a small neighbourhood hides them
    near = cv2.erode(depth, np.ones((3, 3), np.uint8))
    mx, my = xy[:, 0].astype(np.float32) - 0.5, xy[:, 1].astype(np.float32) - 0.5
    get = lambda im, how=cv2.INTER_LINEAR: cv2.remap(im, mx.reshape(1, -1) if len(mx) < 32000 else _pad(mx), my.reshape(1, -1) if len(my) < 32000 else _pad(my), how, borderMode=cv2.BORDER_REPLICATE).reshape(-1, *im.shape[2:])[: len(mx)]  # noqa: E731
    seen = get(depth) + (slack or np.median(far) * 0.0035) > far
    seen &= get(near) + (slack or np.median(far) * 0.0035) * 4 > far
    look = cam["eye"] - p
    look /= np.linalg.norm(look, axis=1, keepdims=True)
    face_on = np.clip((n * look).sum(1), 0, 1)
    ok = depth_mask if good is None else depth_mask & good
    rim = np.clip(cv2.distanceTransform(ok.astype(np.uint8), cv2.DIST_L2, 5) / edge - 0.4, 0, 1).astype(np.float32)
    weight = face_on**power * smooth(0.12, 0.4, face_on) * seen * inside * get(rim)
    colour = np.zeros((atlas.size, atlas.size, 3), np.float32)
    trust = np.zeros((atlas.size, atlas.size), np.float32)
    colour[ys, xs] = lin(get(picture.astype(np.float32) / 255, cv2.INTER_CUBIC))
    trust[ys, xs] = weight
    return colour, trust


def _pad(a, wide=32000):
    n = -(-len(a) // wide) * wide
    return np.pad(a, (0, n - len(a))).reshape(-1, wide)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _spread(atlas, value, weight, radius):
    """A weighted blur through space, not through the texture: the layout's seams are not there for it. `radius` in texels. The work is done
    on every fourth texel each way, dropped into a grid of cells, blurred there and read back between the cells."""
    from scipy.ndimage import gaussian_filter1d, map_coordinates

    size, f = atlas.size, max(1, atlas.size // 1024)
    if not hasattr(atlas, "texel"):
        p = atlas.verts[atlas.tris]
        atlas.texel = float(np.sqrt((np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) / 2).sum() / atlas.mask.sum()))
    mm = radius * atlas.texel
    cell = mm / 1.5
    lo = atlas.verts.min(0) - 3 * cell
    dims = np.ceil((np.ptp(atlas.verts, axis=0) + 6 * cell) / cell).astype(int) + 1
    small = lambda x: cv2.resize(np.asarray(x, np.float32), (size // f, size // f), interpolation=cv2.INTER_AREA)  # noqa: E731
    w = small(weight * atlas.mask)
    v = np.stack([small(value[..., k] * weight * atlas.mask) for k in range(value.shape[2])], 2)
    pos = atlas.pos[f // 2 :: f, f // 2 :: f]
    on = atlas.mask[f // 2 :: f, f // 2 :: f] & (w > 0)
    at = (pos[on] - lo) / cell
    i, t = np.floor(at).astype(int), at - np.floor(at)

    def drop(x):
        g = np.zeros(dims.prod())
        for c in range(8):
            o = np.array([c & 1, c >> 1 & 1, c >> 2 & 1])
            j = i + o
            g += np.bincount((j[:, 0] * dims[1] + j[:, 1]) * dims[2] + j[:, 2], x * np.prod(np.where(o, t, 1 - t), 1), dims.prod())
        g = g.reshape(dims)
        for ax in range(3):
            g = gaussian_filter1d(g, 1.5, axis=ax)
        return g

    W = drop(w[on])
    everywhere = atlas.mask[f // 2 :: f, f // 2 :: f]
    q = ((pos[everywhere] - lo) / cell).T
    read = lambda g: map_coordinates(g, q, order=1)  # noqa: E731
    wq = read(W)
    out, ow = np.zeros((size // f, size // f, value.shape[2]), np.float32), np.zeros((size // f, size // f), np.float32)
    for k in range(value.shape[2]):
        out[everywhere, k] = read(drop(v[..., k][on])) / np.maximum(wq, 1e-9)
    ow[everywhere] = wq / max(np.percentile(W[W > 0], 50), 1e-9) * 0.5
    out = grow(out, everywhere)
    ow = grow(ow[..., None], everywhere)[..., 0]
    big = lambda x: cv2.resize(x, (size, size), interpolation=cv2.INTER_LINEAR)  # noqa: E731
    o = big(out)
    return (o if o.ndim == 3 else o[..., None]), big(ow)


def blend(atlas, seen, under=None, broad=None, sharp=5.0, match=True, say=print):
    """`seen`: [(colour, weight)] in order of trust. `under`: linear colour for what nobody sees. Returns linear colour and how well it was seen.
    One picture is worked on at a time and `seen` is used up: at 4096 dots each holds a quarter of a gigabyte."""
    size = atlas.size
    broad = broad or size / 90
    f4 = np.float32
    seen = [(c, np.asarray(w, f4)) for c, w in seen]
    if match:
        total, count = seen[0][0] * seen[0][1][..., None], seen[0][1].copy()
        for k in range(1, len(seen)):
            c, w = seen[k]
            both = np.minimum(count, w)
            pick = both > 0.15
            if pick.sum() > 2000:
                have = np.maximum(total[pick] / count[pick][:, None], 1e-4)
                gain = np.exp(np.average(np.log(have) - np.log(np.maximum(c[pick], 1e-4)), axis=0, weights=both[pick]))
                gain = np.clip(gain, 0.6, 1.6)
                say(f"paint: picture {k} evened by {np.round(gain, 2).tolist()}")
                c *= gain.astype(f4)
            seen[k] = (c, w)
            total += c * w[..., None]
            count += w
        del total, count
    # soft weights for the broad colour, hard ones for the detail
    soft = [(_spread(atlas, w[..., None], atlas.mask.astype(f4), broad * 0.8)[0][..., 0] * smooth(0, 0.05, w)).astype(f4) + f4(1e-9) for _, w in seen]
    best = [((gaussian_filter(w, 2.0) * (w > 0.02)) ** sharp + 1e-12).astype(f4) for _, w in seen]
    softs, bests, most = sum(soft), sum(best), np.max([w for _, w in seen], 0)
    low, high = np.zeros((size, size, 3), f4), np.zeros((size, size, 3), f4)
    while seen:
        c, w = seen.pop(0)
        broadly = _spread(atlas, c, w + f4(1e-6) * atlas.mask, broad)[0].astype(f4)
        low += (soft.pop(0) / softs)[..., None] * broadly
        high += (best.pop(0) / bests)[..., None] * (np.log(np.maximum(c, f4(1e-4))) - np.log(np.maximum(broadly, f4(1e-4))))
    del c, w, broadly, softs, bests
    out = low * np.exp(np.clip(high, -2.5, 1.5))
    del high
    know = np.clip(most * 4, 0, 1) * atlas.mask
    know = np.minimum(know, smooth(0, 1, gaussian_filter((most > 0.03).astype(f4), 3) * 2 - 0.9)).astype(f4)
    if under is not None:
        # the painted-by-rule colour takes over the tint of the pictures beside it
        ratio, w = _spread(atlas, np.log(np.maximum(low, 1e-4)) - np.log(np.maximum(_spread(atlas, under, atlas.mask.astype(np.float32), broad)[0], 1e-4)), know + 1e-6, size / 24)
        middle = (np.average((np.log(np.maximum(low, 1e-4)) - np.log(np.maximum(under, 1e-4))).reshape(-1, 3), axis=0, weights=know.ravel() + 1e-9))
        t = smooth(0.0, 0.08, w)[..., None]
        base = (under * np.exp(ratio * t + middle * (1 - t))).astype(f4)
        out = out * know[..., None] + base * (1 - know[..., None])
    return np.clip(out, 0, 1), know


def unlight(colour, guide, atlas, amount=0.6, broad=None):
    """Divide out broad light and dark that `guide` (a colour made by rule, with no light in it) does not have."""
    broad = broad or atlas.size / 28
    m = atlas.mask.astype(np.float32)
    y = lambda c: np.log(np.maximum(c @ np.array([0.2126, 0.7152, 0.0722]), 1e-4))[..., None]  # noqa: E731
    d = _spread(atlas, y(colour) - y(guide), m, broad)[0]
    d -= np.average(d.reshape(-1), weights=m.ravel())
    return np.clip(colour * np.exp(-amount * d), 0, 1)


def detail_height(colour, atlas, fine=1.2, coarse=7.0, depth=0.05):
    """Small dents from small dark places (pores, lines, weave), in the model's own units."""
    y = np.log(np.maximum(colour @ np.array([0.2126, 0.7152, 0.0722]), 1e-3))
    m = atlas.mask.astype(np.float32)
    band = gaussian_filter(y * m, fine) / np.maximum(gaussian_filter(m, fine), 1e-3) - gaussian_filter(y * m, coarse) / np.maximum(gaussian_filter(m, coarse), 1e-3)
    return np.clip(band, -0.35, 0.35) * depth / 0.12 * atlas.mask


def tangent_normals(atlas, detail_nrm):
    """World-space normals of a finer surface as a tangent-space picture for this mesh (+Y up)."""
    # tangents from the texture's own layout, per triangle, then drawn like any colour
    v, uv = atlas.verts[atlas.tris], atlas.uv.reshape(-1, 3, 2)
    e1, e2, d1, d2 = v[:, 1] - v[:, 0], v[:, 2] - v[:, 0], uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    det = np.where(np.abs(det) < 1e-12, 1e-12, det)
    t = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / det[:, None]
    hand = np.sign(det)
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)
    # smooth the tangent over vertices that share a place and a handedness, as exporters do
    acc = np.zeros((len(atlas.verts), 3))
    for k in range(3):
        np.add.at(acc, atlas.tris[:, k], t)
    per = np.where((acc[atlas.tris] * t[:, None]).sum(2, keepdims=True) > 0, acc[atlas.tris], t[:, None])
    m = gl.Mesh(atlas.verts, atlas.tris, None, atlas.uv, (per / np.maximum(np.linalg.norm(per, axis=2, keepdims=True), 1e-9)).reshape(-1, 3))
    b = m.draw(None, (atlas.size, atlas.size))
    T_ = b["col"]
    m.free()
    m = gl.Mesh(atlas.verts, atlas.tris, None, atlas.uv, np.repeat(np.stack([hand, hand, hand], 1), 3, 0))
    H_ = np.sign(m.draw(None, (atlas.size, atlas.size))["col"][..., :1])
    m.free()
    full = np.zeros((atlas.size, atlas.size, 3), np.float32)
    full[..., 2] = 1
    rows, cols = np.nonzero(atlas.mask)
    for a in range(0, len(rows), 1 << 20):  # a piece at a time: in double precision the whole picture is several gigabytes
        on = rows[a : a + (1 << 20)], cols[a : a + (1 << 20)]
        n, T, fine = atlas.nrm[on].astype(np.float64), T_[on].astype(np.float64), detail_nrm[on]
        T -= (T * n).sum(1, keepdims=True) * n
        T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-9)
        B = np.cross(n, T) * H_[on]
        out = np.stack([(fine * T).sum(1), (fine * B).sum(1), (fine * n).sum(1)], 1)
        out[:, 2] = np.maximum(out[:, 2], 0.2)
        full[on] = out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    return full


def add_normals(a, b):
    """Detail `b` laid over `a`, both as vectors in tangent space."""
    out = np.stack([a[..., 0] + b[..., 0], a[..., 1] + b[..., 1], a[..., 2] * b[..., 2]], 2)
    return out / np.maximum(np.linalg.norm(out, axis=2, keepdims=True), 1e-9)


def scan_normals(atlas, verts, tris, norm, reach):
    """The generated surface's own normal at every texel (nearest place that faces the same way), for tangent_normals()."""
    from scipy.spatial import cKDTree

    rows, cols = np.nonzero(atlas.mask)
    tree, full = cKDTree(verts), atlas.nrm.copy()
    for a in range(0, len(rows), 1 << 20):  # a piece at a time: all at once is several gigabytes
        ys, xs = rows[a : a + (1 << 20)], cols[a : a + (1 << 20)]
        n = atlas.nrm[ys, xs]
        d, i = tree.query(atlas.pos[ys, xs], k=6, distance_upper_bound=reach, workers=-1)
        near = norm[np.minimum(i, len(verts) - 1)]
        w = np.where(np.isfinite(d) & (np.einsum("ijk,ik->ij", near, n) > 0.3), 1 / (d + 0.05 * reach) ** 2, 0)
        total = w.sum(1)
        out = np.einsum("ijk,ij->ik", near, w) / np.maximum(total, 1e-9)[:, None]
        out = np.where((total > 0)[:, None], out, n)
        full[ys, xs] = out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    return full


def even(colour, atlas, skip, folded=None, light=0.8, tint=0.55, calm=None, lips=None):
    """The broad tone of a skin made one: what a picture's lamp and its bounced light left behind goes, hairs, pores and freckles stay.
    `calm` 0..1: where deep shade was read as colour (the inner corner of the eye): there only the fine grain of the picture stays. `lips` keep their red.
    `skip` 0..1: lips, brows, scalp and what else has a tone of its own. `folded` 0..1: skin no picture showed; it gets the grain of the skin near by.
    colour in and out as pictures hold it (0..1)."""
    import cv2

    n = 1024
    small = cv2.resize(colour.astype(np.float32), (n, n), interpolation=cv2.INTER_AREA)
    lab = cv2.cvtColor(np.clip(small, 0, 1), cv2.COLOR_RGB2LAB)
    m = cv2.resize(atlas.mask.astype(np.float32), (n, n), interpolation=cv2.INTER_AREA)
    m = m * (1 - np.clip(cv2.resize(skip.astype(np.float32), (n, n), interpolation=cv2.INTER_AREA), 0, 1))
    # between the hairs lies the skin: small dark things are closed over before the broad tone is read
    open_ = cv2.morphologyEx(lab[..., 0], cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    broad = np.dstack([open_, lab[..., 1:]])

    def blur(x, s):
        w = cv2.GaussianBlur(m, (0, 0), s)
        return cv2.GaussianBlur(x * m[..., None], (0, 0), s) / np.maximum(w, 1e-3)[..., None], w

    near, w = blur(broad, 9)
    sure = m > 0.9
    tone = np.median(broad[sure], 0)
    print(f"even: skin tone L {tone[0]:.0f} a {tone[1]:.0f} b {tone[2]:.0f}; broad spread before {near[sure].std(0).round(1)}")
    off = tone - near
    # what is left of the difference stays small, however deep the shade or red the ear was
    left = np.dstack([off[..., 0] * np.where(off[..., 0] > 0, 1 - light, 1 - light * 0.7), off[..., 1:] * (1 - tint)])
    most = np.array([5.0, 3.5, 3.5])
    fix = (off - most * np.tanh(left / most)) * np.clip(w * 1.5, 0, 1)[..., None]
    fix = cv2.GaussianBlur(fix * cv2.GaussianBlur((m > 0.5).astype(np.float32), (0, 0), 14)[..., None], (0, 0), 2)
    big = cv2.cvtColor(np.clip(colour, 0, 1).astype(np.float32), cv2.COLOR_RGB2LAB)
    size = colour.shape[0]
    if folded is not None:
        fine = big - cv2.GaussianBlur(big, (0, 0), size / 160)
        step = int(size * 0.12)  # the cheek's grain: from below the eye (row 0 is the bottom), above it lies the brow
        fine = np.roll(fine, step, 0) * 0.8
        k = cv2.GaussianBlur(np.clip(folded, 0, 1).astype(np.float32), (0, 0), size / 700)[..., None]
        big = big * (1 - k) + (cv2.GaussianBlur(big, (0, 0), size / 220) + fine) * k
    big += cv2.resize(fix.astype(np.float32), (size, size), interpolation=cv2.INTER_CUBIC)
    if calm is not None:
        w = (atlas.mask * (1 - np.clip(calm * 1.5, 0, 1))).astype(np.float32)
        quarter = lambda x: cv2.resize(x, (n, n), interpolation=cv2.INTER_AREA)  # noqa: E731
        ws = quarter(w)
        round_ = cv2.GaussianBlur(quarter(big) * ws[..., None], (0, 0), n / 60) / np.maximum(cv2.GaussianBlur(ws, (0, 0), n / 60), 1e-4)[..., None]
        grain = big - cv2.GaussianBlur(big, (0, 0), size / 500)
        k = cv2.GaussianBlur((calm * atlas.mask).astype(np.float32), (0, 0), size / 400)[..., None]
        big = big * (1 - k) + (cv2.resize(round_, (size, size), interpolation=cv2.INTER_CUBIC) + np.clip(grain, -8, 8)) * k
    # blood shows through thin skin, but an ear or a nape is not paint: red far beyond the face's own is drawn in
    red = big[..., 1] - tone[1]
    much = np.maximum(red - 5, 0)
    k = 1 if lips is None else 1 - np.clip(lips, 0, 1)
    big[..., 1] -= (much - 5 * np.tanh(much / 5)) * k + 0.35 * np.minimum(much, 5) * k
    return np.where(atlas.mask[..., None], np.clip(cv2.cvtColor(big, cv2.COLOR_LAB2RGB), 0, 1), colour).astype(np.float32)
