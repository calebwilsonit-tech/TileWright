"""The bare trunk and skin of a base body. The generated form is carved like a statue: folds and warts on the ribs, a chest that hangs over like a
shelf, a slit for a navel; and what its pictures hold of skin is wrinkles, blotches and seams. The muscles stay, the rest is made plain
here. Millimetres, the body upright, looking along +z, its middle at x = 0."""

import numpy as np
from scipy.ndimage import gaussian_filter, map_coordinates

STEP = 3.0  # of the grid the front is measured on
STEEP = 0.7  # how fast the front may fall back under the chest: about 35 degrees off the upright


class Front:
    """How far forward the trunk is at each place seen from the front: the foremost of it, so that a chest hanging over hides what is under it."""

    def __init__(self, v, tris, low, high, wide, back):
        from neck import dense

        p = dense(v, tris, low, high, STEP * 0.7)[0]
        self.x0, self.y0 = -wide, low
        self.shape = int((high - low) / STEP) + 1, int(2 * wide / STEP) + 1
        i, j = np.round((p[:, 1] - low) / STEP).astype(int), np.round((p[:, 0] + wide) / STEP).astype(int)
        ok = (p[:, 2] > back) & (i >= 0) & (j >= 0) & (i < self.shape[0]) & (j < self.shape[1])
        z = np.full(self.shape, -np.inf)
        np.maximum.at(z, (i[ok], j[ok]), p[ok, 2])
        self.known = np.isfinite(z)
        self.z = np.where(self.known, z, 0)

    def soft(self, mm, z=None, known=None):
        known = (self.known if known is None else known).astype(float)
        f = lambda q: gaussian_filter(q, mm / STEP, mode="nearest")  # noqa: E731
        return f((self.z if z is None else z) * known) / np.maximum(f(known), 1e-6)

    def at(self, z, p):
        return map_coordinates(z, [(p[:, 1] - self.y0) / STEP, (p[:, 0] - self.x0) / STEP], order=1, mode="nearest")


def navel(front, bones):
    """Where the navel is: the deepest small pit near where it is on nearly everybody. (x, y)"""
    pit = front.soft(18) - front.soft(4)
    y, x = np.mgrid[: front.shape[0], : front.shape[1]] * STEP
    y, x = y + front.y0, x + front.x0
    usual = np.exp(-((x / 14) ** 2) - ((y - bones["spine"][1] - 0.13 * (bones["chest"][1] - bones["spine"][1])) / 32) ** 2)
    found = np.maximum(pit, 0) * usual * front.known
    i = np.unravel_index(np.argmax(found if found.max() > 0.3 else usual), found.shape)
    return float(x[i]), float(y[i])


def shaped(v, tris, much, build, bones=None):
    """How far the muscles stand out, all over the body, in place: what is as large as a muscle, between what is as small as a wart and the limb as a whole,
    is made more of, or less. `much`: where, 0..1, `build`: -1 (soft) .. 1 (a bodybuilder), 0 leaves everything as it is. `bones`: where the hands begin:
    the wrists were fitted to them, and stay."""
    from neck import levelled, smooth

    if not build:
        return
    if bones is not None:
        much = much * np.prod([smooth(50, 150, np.linalg.norm(v - bones[side + "Hand"], axis=1)) for side in ("left", "right")], 0)
    fine, broad = v.copy(), v.copy()
    levelled(fine, tris, much, reach=9, times=2)
    levelled(broad, tris, much, reach=27, times=3)
    form = fine - broad
    far = np.linalg.norm(form, axis=1, keepdims=True)
    form *= np.minimum(1, 5.0 / np.maximum(far, 1e-9))  # a fold is no muscle
    v += (much * (0.55 * build if build > 0 else 0.65 * build))[:, None] * form


def settled(v, tris, limb, bones, free, build=0.0, heavy=False):
    """Folds, warts and overhang taken off, in place. `limb`: how much of each corner is arm, `free`: how much of it is bare skin that may be changed at all,
    both 0..1. `build`: how far the muscles stand out, -1 (soft) .. 1 (a bodybuilder), 0 the plain default; `heavy`: a belly may hang over. Returns the navel's middle and the way right, up and out there (None: it is under cloth), for `sunk` to paint."""
    from face.maths import vertex_normals
    from neck import eased, levelled, smooth

    more, less = max(build, 0.0), max(-build, 0.0)
    ankle = max(bones["leftFoot"][1], bones["rightFoot"][1])
    clear = free * smooth(ankle + 20, ankle + 90, v[:, 1])
    breast = (1 - limb) * smooth(bones["chest"][1] - 60, bones["chest"][1], v[:, 1]) * smooth(0, 40, v[:, 2] - bones["chest"][2])
    shaped(v, tris, clear * (1 - (build > 0) * breast), build, bones)  # a chest made more of only hangs
    levelled(v, tris, 0.6 * (1 - 0.7 * more) * clear, reach=16, times=2)
    low, high = bones["hips"][1], (bones["leftUpperArm"][1] + bones["rightUpperArm"][1]) / 2
    wide, back = bones["leftUpperArm"][0] - bones["rightUpperArm"][0], bones["chest"][2]
    trunk = np.array(tris)[limb[np.array(tris)].mean(1) < 0.5]
    front = Front(v, trunk, low - 60, high + 40, wide / 2 * 1.1, back)
    broad, mid = front.soft(42), front.soft(13)
    gy, gx = np.mgrid[: front.shape[0], : front.shape[1]] * STEP
    chest = smooth(bones["chest"][1], bones["chest"][1] + 45, gy + front.y0)  # the belly keeps more of its muscles than the chest
    z = broad + (1.1 - 0.35 * chest + (0.2 + 0.05 * chest) * more - 0.4 * less) * (mid - broad) + (0.85 - 0.5 * chest + (0.25 + 0.35 * chest) * more - 0.35 * less) * (front.soft(5) - mid)
    drop = (STEEP + 0.1 * more + 0.6 * heavy) * STEP
    for i in range(len(z) - 2, -1, -1):
        z[i] = np.where(front.known[i + 1], np.maximum(z[i], z[i + 1] - drop), z[i])
    z = front.soft(7 - 2.5 * more + 3 * less, z)
    # the navel: what there is goes, and the skin round it dips gently towards the new one
    x, y = navel(front, bones)
    far = np.hypot(gx + front.x0 - x, (gy + front.y0 - y) / 1.15)
    plain = front.soft(15, z, front.known & (far > 24))
    m = 1 - smooth(22, 48, far)
    z = z * (1 - m) + plain * m - 4.0 * np.exp(-((far / 13) ** 2))
    # the sides turn away from the front, and are left as they are
    n = vertex_normals(v, np.array(tris))
    eased(n, np.array(tris), np.ones(len(n)), 6)
    side = 1 - smooth(0.5, 0.8, np.abs(n[:, 0]) / np.maximum(np.linalg.norm(n, axis=1), 1e-9))
    off = np.abs(v[:, 0]) / wide * 2
    gap, out = front.at(z, v) - v[:, 2], smooth(0.4, 0.62, off)
    side *= 1 - smooth(30 - 24 * out, 55 - 37 * out, gap)  # the flank under an arm is no overhang
    side *= 1 - smooth(0.76, 0.9, off)
    side = np.stack([side, 1 - limb, smooth(5, 16, gap) * (off < 0.85)], 1)
    eased(side, np.array(tris), np.ones(len(n)), 6)
    fold = np.clip(2 * side[:, 2], 0, 1) * side[:, 1]  # where something hangs over at all
    side = side[:, :2].prod(1)
    trunk = free * (v[:, 2] > back) * smooth(low - 40, low, v[:, 1]) * (1 - smooth(high - 50, high + 5, v[:, 1])) * (front.at(front.known.astype(float), v) > 0.5)
    much, fold = side * trunk, fold * trunk
    was = v.copy()
    for i in range(40):  # what hung over, and the old navel, is drawn out flat, corner by corner
        v[:, 2] += much * (front.at(z, v) - v[:, 2])
        eased(v, np.array(tris), 0.5 * much * (1 if i < 12 else 1 - smooth(30, 60, np.hypot(v[:, 0] - x, v[:, 1] - y))), 1)
    v[:, 2] += much * (front.at(z, v) - v[:, 2])
    eased(v, np.array(tris), 0.5 * fold * (1 - 0.8 * side), 14)  # towards the arms the edge of the chest goes over into the flank
    print(f"skin: the front of the trunk moved by {np.abs(v - was).max():.1f} mm at most; navel at {x:.0f}, {y:.0f}")
    here = np.array([x, y, 0.0])
    if free[np.argmin(np.hypot(v[:, 0] - x, v[:, 1] - y) + 1e3 * (v[:, 2] < back))] < 0.5:
        return None
    here[2] = front.at(z, here[None])[0]
    lean = [np.gradient(front.soft(12, z), STEP, axis=k)[int(round((y - front.y0) / STEP)), int(round((x - front.x0) / STEP))] for k in (1, 0)]
    out = np.array([-lean[0], -lean[1], 1.0])
    out /= np.linalg.norm(out)
    right = np.cross((0, 1, 0), out)
    right /= np.linalg.norm(right)
    return here, np.stack([right, np.cross(out, right), out])


def unfolded(tex, v, tris, at, frame, reach=26.0, ring=42.0):
    """The old navel was a deep hole, laid out as many scraps and squeezed corners: now that it is flat, so is its layout. Every corner near it goes where it would
    be if the skin round it went on. `tex`: the layout, face by face, changed in place. False: there is no room, and nothing changed."""
    import cv2
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import connected_components

    from neck import smooth

    tris, uv = np.array(tris), np.array(tex, float)
    q = (v[tris] - at) @ frame.T
    d = np.where(np.abs(q[..., 2]) < 30, np.linalg.norm(q[..., :2], axis=2), 1e3)
    _, i = np.unique(np.round(np.concatenate([tris.reshape(-1, 1), uv.reshape(-1, 2) * 8192], 1)).astype(np.int64), axis=0, return_inverse=True)
    i = i.reshape(-1, 3)
    piece = connected_components(csr_matrix((np.ones(2 * len(i)), (np.r_[i[:, 0], i[:, 1]], np.r_[i[:, 1], i[:, 2]])), shape=(i.max() + 1,) * 2))[1][i[:, 0]]
    about = (d.max(1) < ring + 8) & (d.min(1) > reach - 4)
    if about.sum() < 12:
        return False
    main = piece == np.bincount(piece[about]).argmax()  # the piece round it
    terms = lambda p: (lambda x, y: np.stack([np.ones_like(x), x, y, x * x, x * y, y * y], -1))(*np.moveaxis(p[..., :2] / ring, -1, 0))  # noqa: E731
    on = main & about
    fit = np.linalg.lstsq(terms(q[on]).reshape(-1, 6), uv[on].reshape(-1, 2), rcond=None)[0]
    goal, wide = terms(q) @ fit, np.linalg.norm(fit[1:3], axis=1).mean()
    w = np.where(main[:, None], 1 - smooth(reach, ring - 6, d), (d.max(1) < reach + 4)[:, None])
    new = uv * (1 - w[..., None]) + goal * w[..., None]
    turned = lambda t: np.sign((t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1]) - (t[:, 1, 1] - t[:, 0, 1]) * (t[:, 2, 0] - t[:, 0, 0]))  # noqa: E731
    moved = w.max(1) > 0
    n = 2048
    paint = lambda pick, t: cv2.fillPoly(np.zeros((n, n), np.uint8), list(np.round(t[pick] * n).astype(np.int32)), 1)  # noqa: E731
    clash = (cv2.erode(paint(moved, new), np.ones((3, 3), np.uint8)) & paint(~moved & ~main, uv)).sum()
    off = np.linalg.norm(goal[on] - uv[on], axis=-1).max() / wide
    flipped = (turned(new[moved]) != np.median(turned(uv[on]))).sum()
    print(f"skin: the navel's layout: {moved.sum()} triangles, {off * 100:.0f}% off at most, {clash} dots taken, {flipped} turned over")
    if clash > 12 or off > 0.35 or flipped > 0.05 * moved.sum():
        return False
    for k in np.flatnonzero(moved):
        tex[k] = new[k]
    return True


def noise(p, mm):
    """Smooth and random over space, -1..1, with features of about that size: the same on both sides of any seam of the layout."""
    q = np.asarray(p, np.float32) / np.float32(mm)
    i = np.floor(q)
    f = q - i
    f = f * f * (3 - 2 * f)
    i = i.astype(np.int64)
    out = np.zeros(len(q), np.float32)
    for k in range(8):
        o = np.array([k & 1, k >> 1 & 1, k >> 2 & 1])
        h = (i + o) @ np.array([374761393, 668265263, 1274126177])
        h = ((h ^ (h >> 13)) * 1103515245) & 0x7FFFFFFF
        out += ((h ^ (h >> 16)) & 0xFFFF).astype(np.float32) * np.prod(np.where(o, f, 1 - f), 1, dtype=np.float32)
    return out / 32767.5 - 1


def skin(p):
    """What plain skin has of its own: (fine height in mm, lighter or darker, redder or paler), the last two as small powers of e."""
    fine = 0.5 - np.abs(noise(p, 2.6))  # a net of shallow lines
    height = 0.055 * fine + 0.03 * noise(p + 40, 1.3)
    light = 0.012 * noise(p, 45) + 0.008 * noise(p + 9, 9) + 0.012 * noise(p + 40, 1.3)
    red = 0.018 * noise(p + 70, 60) + 0.010 * noise(p + 20, 14)
    return height, light, red


def sunk(q, c):
    """The navel as shade, smaller than the body's triangles: a pit taller than wide, darkest under the fold of skin above it and running out below. `q`: places
    right and up of its middle, `c`: the colour there (linear). Returns the colour and the slope right and up."""
    wide, tall = 8.0, np.where(q[:, 1] > 0, 7.5, 12.0)
    x, y = q[:, 0] / wide, q[:, 1] / tall
    pit = np.exp(-(x * x + y * y))
    slope = 5.5 * pit[:, None] * 2 * np.stack([x / wide, y / tall], 1)
    high = q[:, 1] - 2.0 + 0.05 * q[:, 0] ** 2  # the fold hangs over the middle in a bow
    dark = np.exp(-((q[:, 0] / 6.5) ** 2) - np.where(high > 0, (high / 2.6) ** 2, (high / 8.0) ** 2))[:, None]
    return c * (1 - dark * (1 - np.array([0.40, 0.31, 0.29]))) * (1 - 0.12 * pit[:, None]), slope
