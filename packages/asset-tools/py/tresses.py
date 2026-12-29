"""Hair made of strips, with far fewer of them and no bald patches. Plain NumPy, used by slim_blender.py.

A strip shows strands and, for the most part, gaps. Fewer strips stretched wider would show thicker strands and the same gaps. So each strip that
stays takes in the pictures of the ones that go: several side by side, at the width they had, and a second row behind them. Strips that stay lie
evenly over the head and as flat as their neighbours do. What still shows between them is the scalp, and the whole hair is painted onto that."""

import math

import numpy as np

LEAST = 1200  # triangles: with fewer than this a head of hair falls apart, however far away
TILES = 5  # how many pictures lie side by side on one strip, at most


def spread(points, many):
    """`many` of the points, each as far as can be from those taken before."""
    many = min(many, len(points))
    taken, far = [int(np.argmax(np.linalg.norm(points - points.mean(0), axis=1)))], np.full(len(points), np.inf)
    while len(taken) < many:
        far = np.minimum(far, ((points - points[taken[-1]]) ** 2).sum(1))
        far[taken[-1]] = -1
        taken.append(int(np.argmax(far)))
    return np.array(taken)


def nearest(points, to, many):
    """The `many` nearest of `points` for each of `to`, the nearest first."""
    out = []
    for some in np.array_split(to, max(1, len(to) // 256)):
        d = ((some[:, None] - points[None]) ** 2).sum(2)
        i = np.argpartition(d, min(many, len(points) - 1), axis=1)[:, :many]
        out.append(np.take_along_axis(i, np.argsort(np.take_along_axis(d, i, 1), 1), 1))
    return np.concatenate(out)


def area(points, size):
    """How much surface the points lie on, from how many boxes of this size they fall into."""
    return len(np.unique(np.floor(points / size), axis=0)) * size**2 / 1.5


def choose(v, cards, shows, target):
    """Which strips stay, how they lie and whose pictures they show. `cards`: each strip's corners, (rows, 2), root to tip.
    Returns (corners of those that stay [(rows, 2, 3)], which corners of the original those are, picture sets [[strip, ...]], which set each shows,
    how many times as wide they are)."""
    middle = np.array([v[c].mean((0, 1)) for c in cards])
    halves = np.array([(v[c[:, 1]] - v[c[:, 0]]).mean(0) / 2 for c in cards])
    along = np.array([v[c[-1]].mean(0) - v[c[0]].mean(0) for c in cards])
    length = np.linalg.norm(along, axis=1)
    wide = 2 * np.linalg.norm(halves, axis=1)
    rows = 3 if target > 4 * 400 else 2
    many = max(1, int(target / (2 * (rows - 1))))
    good = np.nonzero((length >= np.quantile(length, 0.3)) & (shows >= np.quantile(shows, 0.2)))[0]
    chosen = good[spread(middle[good], many)]
    # as wide as it takes for the strips to lie one and a half deep all over
    full = 1 - (1 - shows.mean()) ** 2
    surface = area(np.concatenate([v[c].mean(1) for c in cards]), float(np.median(length)) / 2)
    want = 1.7 * surface / max(float(length[chosen].sum()) * full, 1e-12)
    grow = float(np.clip(want / wide.mean(), 1.5, 5.5))
    near = nearest(middle, middle[chosen], 14)
    apart = np.linalg.norm(middle[near] - middle[chosen][:, None], axis=2).mean(1) + 1e-12
    edge = np.linalg.norm(middle[near].mean(1) - middle[chosen], axis=1) / apart  # 0 with hair all round it, towards 1 at a fringe or a tip
    away = middle - middle.mean(0)
    up = np.cross(along, halves)
    up *= np.where((up * away).sum(1) < 0, -1, 1)[:, None] / (np.linalg.norm(up, axis=1)[:, None] + 1e-12)
    corners, from_ = [], []
    for i, others, alone in zip(chosen, near, edge):
        c = cards[i]
        at = np.linspace(0, len(c) - 1, min(rows, len(c))).round().astype(int)
        mid = v[c[at]].mean(1)
        # laid as its neighbours lie on average: one strip alone may be tilted, and a wide one would stand off
        h = halves[others]
        h = (h * np.sign(h @ halves[i] + 1e-12)[:, None]).mean(0)
        # narrower where neighbours cross one another or there are none on one side: a wide one would stick out
        less = min(1.0, (np.linalg.norm(h) / (wide[others].mean() / 2)) ** 2) * (1 - 0.6 * float(np.clip((alone - 0.35) / 0.45, 0, 1)))
        line = np.gradient(mid, axis=0) if len(mid) > 1 else along[None, i]
        line /= np.linalg.norm(line, axis=1)[:, None] + 1e-12
        h = h - line * (line @ h)[:, None]
        h *= wide.mean() * max(grow * less, 1.2) / 2 / (np.linalg.norm(h, axis=1)[:, None] + 1e-12)
        # in one smooth layer with the strips round it, where they agree: a raised end would throw its shadow on the next strip, like a roof tile
        n = up[others].mean(0)
        n /= np.linalg.norm(n) + 1e-12
        tilt = (mid[-1] - mid[0]) @ n
        mid = mid - n * (np.linspace(-0.5, 0.5, len(mid)) * tilt * 0.85 * less)[:, None] + n * ((middle[others].mean(0) - middle[i]) @ n) * 0.8 * less
        h = h - n * (h @ n)[:, None] * less
        mid = mid.copy()  # its ends are ragged (`ragged`), so it reaches a little further
        on = (0.1 if rows == 3 else 0.1 + 0.12 * less) * (len(mid) - 1)
        mid[0], mid[-1] = mid[0] - (mid[1] - mid[0]) * on, mid[-1] + (mid[-1] - mid[-2]) * on
        corners.append(np.stack([mid - h, mid + h], 1))
        from_.append(c[at])
    # strips near one another share a picture, which can then be four times as large
    sets = chosen[spread(middle[chosen], max(24, len(chosen) // 4))]
    which = nearest(middle[sets], middle[chosen], 1)[:, 0]
    tiles = int(np.clip(round(grow), 2, TILES))
    heading = along / (length[:, None] + 1e-12) * np.median(length)
    pool = np.nonzero(shows >= np.quantile(shows, 0.15))[0]
    kin = pool[nearest(np.c_[middle, heading][pool], np.c_[middle, heading][sets], 2 * tiles - 1)]
    return corners, from_, kin, which, grow


def sizes(v, cards, corners, kin, which):
    """How large each set's picture is on the head: (its first strip's length, how wide the strips that show it are)."""
    long = [np.linalg.norm(v[cards[k[0]][-1]].mean(0) - v[cards[k[0]][0]].mean(0)) for k in kin]
    wide = np.median([np.linalg.norm(c[0, 1] - c[0, 0]) for c in corners])
    return np.stack([long, np.full(len(kin), wide)], 1)


def layers(tiles):
    """Where each picture of a set lies on the strip: (left, right, behind?). The row behind is shifted by half a picture."""
    return [((k + 0.5) / tiles, (k + 1.5) / tiles, True) for k in range(tiles - 1)] + [(k / tiles, (k + 1) / tiles, False) for k in range(tiles)]


def shrunk(a, h, w):
    """A picture averaged to h x w; where it is smaller than that, its pixels are repeated."""
    for axis, n in ((0, h), (1, w)):
        m = a.shape[axis]
        if n >= m:
            a = np.take(a, np.arange(n) * m // n, axis)
        else:
            at = np.arange(n) * m // n
            many = np.diff(np.r_[at, m]).reshape([-1 if k == axis else 1 for k in range(3)])
            a = np.add.reduceat(a, at, axis) / many
    return a


def ragged(H, W, strands, seed):
    """Strands of uneven length: a straight end would show as the edge of a roof tile. True where there is a strand."""
    r = np.random.default_rng(seed)
    at = np.arange(W) * strands // W
    lock = np.arange(strands) * max(2, strands // 5) // strands  # strands end in small locks
    low, high = ((r.random(lock.max() + 1)[lock] * 0.17 + r.random(strands) * much)[at] for much in (0.17, 0.25))
    y = (np.arange(H)[:, None] + 0.5) / H
    return (y > low) & (y < 1 - high)


def sheet(old, cut, boxes, kin, h, w):
    """One set's picture, h x w, off the picture `old`; `cut` is the one whose fourth channel says what is hair."""
    H, W = h * 3, w * 3  # drawn larger, then averaged
    tiles = (len(kin) + 1) // 2
    out, hair = None, np.zeros((H, W))
    for (a, b, behind), i in zip(layers(tiles), kin[::-1]):
        x0, x1 = round(a * W), round(b * W)
        one = shrunk(piece(old, boxes[i]), H, x1 - x0)
        on = shrunk(piece(cut, boxes[i])[..., 3:4], H, x1 - x0)
        if out is None:
            out = np.tile(piece(old, boxes[kin[0]]).reshape(-1, old.shape[2]).mean(0), (H, W, 1))
            seen = piece(cut, boxes[kin[0]])[..., 3] > 0.5
            if seen.any():
                out[:] = piece(old, boxes[kin[0]])[shrunk(seen[..., None].astype(float), *piece(old, boxes[kin[0]]).shape[:2])[..., 0] > 0.5].mean(0) * (0.8 if old is cut else 1)
        on = (on > 0.5) & ragged(H, x1 - x0, 14, int(i) * 2 + behind)[..., None]
        if old is cut and behind:
            one = np.concatenate([one[..., :3] * 0.88, one[..., 3:]], 2)
        out[:, x0:x1] = np.where(on, one, out[:, x0:x1])
        hair[:, x0:x1] = np.maximum(hair[:, x0:x1], on[..., 0])
    much = float(hair.mean())
    out = shrunk(out, h, w)
    if old is cut:  # as much of it is hair as before, though single strands have run together
        hair = shrunk(hair[..., None], h, w)[..., 0]
        out[..., 3] = np.clip(hair - np.quantile(hair, 1 - min(much, 0.98)) + 0.5, 0, 1)
    return out


def piece(a, b):
    y, x = int(b[0] * a.shape[0]), int(b[2] * a.shape[1])
    return a[y : max(math.ceil(b[1] * a.shape[0]), y + 2), x : max(math.ceil(b[3] * a.shape[1]), x + 2)]


def pack(dims, page):
    """Boxes of these shapes (height, width) on one page, as large as they go: ([(h, w)], [(y, x)])."""
    scale = math.sqrt(page * page / (dims[:, 0] * dims[:, 1]).sum())
    while True:
        want, spot, x, y, tall = np.maximum((dims * scale).astype(int), 2), np.zeros((len(dims), 2), int), 0, 0, 0
        for i in np.argsort(-want[:, 0], kind="stable"):
            h, w = want[i] + 2
            if x + w > page:
                x, y, tall = 0, y + tall, 0
            tall, spot[i] = max(tall, h), (y + 1, x + 1)
            x += w
        if y + tall <= page and want[:, 1].max() + 2 <= page:
            return want, spot
        scale *= 0.96


def scalp(picture, quads, places, heights, spots, hair, dark=0.9):
    """The hair painted onto the head under it. `quads`: (n, 4) corners of the strips; `places`: each corner's place in the head's picture, `heights`
    how far it stands off the head, `spots` its place in `hair` (rows from the bottom, the fourth channel cuts it out). Pieces that a seam of the
    layout cuts in two are left out."""
    size = picture.shape[0]
    big = size * 2
    p, s = places[quads], spots[quads]
    span = np.ptp(p, axis=1).max(1)
    ok = span <= 4 * np.median(span)
    p, s, z = p[ok], s[ok], heights[quads][ok].mean(1)
    n = int(np.clip(np.ceil(np.quantile(span[ok], 0.9) * big * 1.3), 4, 40))
    g = (np.arange(n) + 0.5) / n
    a, b = (q.ravel() for q in np.meshgrid(g, g, indexing="ij"))
    mix = np.stack([(1 - a) * (1 - b), (1 - a) * b, a * b, a * (1 - b)])  # corners in turn round the quad
    top = np.zeros((big, big, 4), np.float32)
    for some in np.array_split(np.argsort(z, kind="stable"), max(1, len(z) * n * n // 2_000_000)):  # the outermost last
        at, off = np.einsum("qcd,ck->qkd", p[some], mix), np.einsum("qcd,ck->qkd", s[some], mix)
        look = hair[tuple(np.clip((off[..., k] * hair.shape[1 - k]).astype(int), 0, hair.shape[1 - k] - 1) for k in (1, 0))]
        row, col = (np.clip((at[..., k] * big).astype(int), 0, big - 1) for k in (1, 0))
        on = look[..., 3] > 0.5
        top[row[on], col[on]] = np.c_[look[on][:, :3] * dark, np.ones(int(on.sum()))]
    top = top.reshape(size, 2, size, 2, 4).mean((1, 3))
    cover = top[..., 3:]
    out = picture.copy()
    out[..., :3] = picture[..., :3] * (1 - cover) + top[..., :3]
    return out
