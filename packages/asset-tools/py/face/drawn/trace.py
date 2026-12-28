# SPDX-License-Identifier: GPL-3.0-or-later
"""Reads a drawing: its colours, every patch of one colour as an outline, its ink lines and how thick they are. It does not know what
anything is: whoever looks at the numbered picture says "region 7 is the left ear". NumPy only; a picture is (height, width, 3), 0..1 sRGB,
row 0 at the top."""

import numpy as np

from ..maths import smoothstep


def _lab(c):
    c = np.asarray(c, float)
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    x = c @ np.array([[0.4124, 0.2126, 0.0193], [0.3576, 0.7152, 0.1192], [0.1805, 0.0722, 0.9505]]) / (0.9505, 1, 1.089)
    f = np.where(x > 0.008856, np.cbrt(x), 7.787 * x + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def _blur(a, r):
    """A box blur, twice, along both ways."""
    for _ in range(2):
        for axis in (0, 1):
            n = 2 * r + 1
            pad = [(0, 0)] * a.ndim
            pad[axis] = (r + 1, r)
            c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis)
            top, low = [slice(None)] * a.ndim, [slice(None)] * a.ndim
            top[axis], low[axis] = slice(n, None), slice(None, -n)
            a = (c[tuple(top)] - c[tuple(low)]) / n
    return a


def label(kinds):
    """Connected patches of equal numbers: a label for every pixel."""
    h, w = kinds.shape
    ids = np.arange(h * w).reshape(h, w)
    right, down = kinds[:, 1:] == kinds[:, :-1], kinds[1:] == kinds[:-1]
    a = np.concatenate([ids[:, 1:][right], ids[1:][down]])
    b = np.concatenate([ids[:, :-1][right], ids[:-1][down]])
    root = ids.ravel().copy()
    while True:
        before = root.copy()
        low = np.minimum(root[a], root[b])
        np.minimum.at(root, root[a], low)
        np.minimum.at(root, root[b], low)
        root = root[root]
        root = root[root]
        if (before == root).all():
            return root.reshape(h, w)


def colours(lab, limit=12, near=13.0, seed=2):
    """The few colours a drawing is made of, by finding the commonest and joining those that look alike."""
    rng = np.random.default_rng(seed)
    some = lab[rng.choice(len(lab), min(12000, len(lab)), replace=False)]
    centres = [some[0]]
    for _ in range(27):  # far-apart starts, so that small areas of their own colour are found too
        d = np.min([((some - c) ** 2).sum(1) for c in centres], axis=0)
        centres.append(some[rng.choice(len(some), p=d / d.sum())])
    centres = np.array(centres)
    for _ in range(14):
        near_to = ((some[:, None] - centres) ** 2).sum(2).argmin(1)
        centres = np.array([some[near_to == i].mean(0) if (near_to == i).any() else centres[i] for i in range(len(centres))])
    count = np.bincount(((some[:, None] - centres) ** 2).sum(2).argmin(1), minlength=len(centres)).astype(float)
    centres, count = list(centres[count > 0]), list(count[count > 0])
    while len(centres) > 1:
        c = np.array(centres)
        # light and dark of one colour are the brush, not two colours
        d = np.linalg.norm((c[:, None] - c) * (0.75, 1, 1), axis=2) + np.eye(len(c)) * 1e9
        i, j = np.unravel_index(d.argmin(), d.shape)
        if d[i, j] > near and len(centres) <= limit:
            break
        total = count[i] + count[j]
        centres[i], count[i] = (c[i] * count[i] + c[j] * count[j]) / total, total
        del centres[j], count[j]
    return np.array(centres), np.array(count) / len(some)


def boundary(mask):
    """The outer edge of a patch as (x, y) points in pixels."""
    m = np.pad(mask, 1)
    y, x = np.argwhere(m)[0]
    way = [(0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1), (-1, 0), (-1, 1)]
    start, d, out = (y, x), 0, [(x, y)]
    for _ in range(4 * m.sum() + 8):
        for k in range(8):
            n = (d + 5 + k) % 8 if len(out) > 1 else k
            q = (y + way[n][0], x + way[n][1])
            if m[q]:
                (y, x), d = q, n
                break
        else:
            break
        if (y, x) == start and len(out) > 2:
            break
        out.append((x, y))
    return np.array(out, float) - 0.5


def simplify(p, count):
    """The `count` points that say most about a closed line, after its pixel steps are smoothed away."""
    n = max(2, min(5, len(p) // 40))
    k = np.hanning(2 * n + 3)[1:-1]
    k /= k.sum()
    if len(p) > 4 * n:
        wide = np.concatenate([p[-n:], p, p[:n]])
        p = np.stack([np.convolve(wide[:, i], k, "valid") for i in (0, 1)], axis=1)
    p = p[:: max(1, len(p) // 400)]
    p = list(map(tuple, p))
    while len(p) > count:
        q = np.array(p)
        a, b = np.roll(q, 1, axis=0), np.roll(q, -1, axis=0)
        cost = np.abs((q[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1]) - (q[:, 1] - a[:, 1]) * (b[:, 0] - a[:, 0]))
        for i in sorted(cost.argsort()[: max(1, (len(p) - count) // 4)], reverse=True):
            p.pop(i)
    return np.array(p)


def _thin(mask):
    """A patch worn down to a line (Zhang and Suen's way)."""
    m = np.pad(mask, 1).astype(np.uint8)
    while True:
        gone = 0
        for step in (0, 1):
            p = [np.roll(m, s, (0, 1)) for s in ((1, 0), (1, -1), (0, -1), (-1, -1), (-1, 0), (-1, 1), (0, 1), (1, 1))]
            total = sum(p)
            turns = sum((p[i] == 0) & (p[(i + 1) % 8] == 1) for i in range(8))
            if step == 0:
                free = (p[0] * p[2] * p[4] == 0) & (p[2] * p[4] * p[6] == 0)
            else:
                free = (p[0] * p[2] * p[6] == 0) & (p[0] * p[4] * p[6] == 0)
            out = (m == 1) & (total >= 2) & (total <= 6) & (turns == 1) & free
            gone += int(out.sum())
            m[out] = 0
        if not gone:
            return m[1:-1, 1:-1].astype(bool)


def _longest(line):
    """The longest way along a thinned line, as (x, y) points."""
    pts = np.argwhere(line)
    if len(pts) < 3:
        return pts[:, ::-1].astype(float)
    index = {tuple(p): i for i, p in enumerate(pts.tolist())}
    near = [[index[q] for dy in (-1, 0, 1) for dx in (-1, 0, 1) if (dy or dx) and (q := (y + dy, x + dx)) in index] for y, x in pts.tolist()]

    def walk(a):
        come, order = {a: None}, [a]
        for i in order:
            for j in near[i]:
                if j not in come:
                    come[j] = i
                    order.append(j)
        return order[-1], come

    a, _ = walk(0)
    b, come = walk(a)
    out = []
    while b is not None:
        out.append(pts[b][::-1])
        b = come[b]
    return np.array(out, float)


def read(picture, limit=12, least=0.0002, points=26):
    """{"width", "height", "palette", "background", "regions": [...], "strokes": [...], "line": {...}}, all in pixels from the top left."""
    h, w = picture.shape[:2]
    scale = max(1, int(np.ceil(max(h, w) / 640)))
    small = picture[: h // scale * scale, : w // scale * scale].reshape(h // scale, scale, w // scale, scale, 3).mean((1, 3))
    sh, sw = small.shape[:2]
    lab = _lab(small)
    calm = np.stack([_blur(lab[..., i], 1) for i in range(3)], axis=-1)
    edge = np.abs(calm - lab).sum(-1) > 14
    lab = np.where(edge[..., None], lab, calm)  # smooth the paper and the brush, keep the edges
    centres, share = colours(lab.reshape(-1, 3), limit)
    kinds = np.concatenate([((row[:, None] - centres) ** 2).sum(2).argmin(1) for row in lab.reshape(-1, 3).reshape(sh, sw, 3)]).reshape(sh, sw)
    rim = np.concatenate([kinds[0], kinds[-1], kinds[:, 0], kinds[:, -1]])
    ground = int(np.bincount(rim).argmax())
    patches = label(kinds)
    names, first, size = np.unique(patches, return_index=True, return_counts=True)
    kind_of = kinds.ravel()[first]
    # what touches the edge of the picture in the paper's colour is paper
    paper = set(np.unique(np.concatenate([patches[0], patches[-1], patches[:, 0], patches[:, -1]])).tolist()) & set(names[kind_of == ground].tolist())
    dark = [i for i in range(len(centres)) if centres[i][0] < 38 and np.hypot(*centres[i][1:]) < 34]
    drawn = int(min(dark, key=lambda i: centres[i][0])) if dark else -1  # the ink
    tiny = max(6, int(least * sh * sw))
    # specks and the half-colours along edges go to whichever real patch is nearest
    is_ink = np.isin(patches, names[(kind_of == drawn) & (size >= tiny)]) if drawn >= 0 else np.zeros_like(patches, bool)
    solid = np.zeros_like(patches, bool)
    core = _erode(patches)
    for name, s in zip(names, size):
        if s >= tiny:
            inner = core & (patches == name)
            if inner.sum() >= max(3, tiny * 0.25) or name in paper:
                solid |= patches == name
    region = np.where(solid | is_ink, patches, -1)
    region = _spread(region, lambda r: r >= 0)
    # ink that is a thing of its own (a pupil, a mouth) against ink that only goes round things
    lines, blobs = np.zeros((sh, sw), bool), []
    if drawn >= 0:
        ink = np.isin(region, names[kind_of == drawn])
        depth = _depth(ink)
        widths = depth[_thin(ink)] * 2 - 1
        usual = float(np.median(widths)) if len(widths) else 2.0
        thick = depth > max(usual * 1.15, 2.5)
        grown = _grow(thick, int(np.ceil(usual * 0.75)) + 1) & ink
        lab_thick = label(np.where(grown, 1, 0))
        for name in np.unique(lab_thick[grown]):
            m = grown & (lab_thick == name)
            if m.sum() > tiny * 2 and depth[m].max() > usual * 1.3:
                blobs.append(m)
                lines_free = m
                region[lines_free] = -2 - len(blobs)
        lines = np.isin(region, names[kind_of == drawn])
        usual_px = usual * scale
    else:
        usual_px = 0.0
    # separate strokes: ink that touches the paper or two regions is an outline; ink inside one region is a stroke
    strokes = []
    marks = label(np.where(lines, 1, 0))
    for name in np.unique(marks[lines]):
        m = marks == name
        ring = _grow(m, 2) & ~m
        around, n = np.unique(region[ring], return_counts=True)
        if m.sum() < tiny or n.max() < 0.9 * n.sum() and len(around) > 2:
            continue
        path = _longest(_thin(m))
        if len(path) < 5:
            continue
        path = path[:: max(1, len(path) // 9)] if len(path) > 12 else path
        if path[0, 0] > path[-1, 0]:
            path = path[::-1]
        if m.sum() < 0.25 * len(np.unique(np.argwhere(m)[:, 1])) * len(np.unique(np.argwhere(m)[:, 0])) or len(around) == 1 or n.max() > 0.9 * n.sum():
            strokes.append({"id": len(strokes) + 1, "path": np.round((path + 0.5) * scale, 1).tolist(), "width": round(float(_depth(m).max() * 2 - 1) * scale, 1), "in": int(around[n.argmax()])})
    # a region reaches to the middle of the lines round it
    region = np.where(lines, -1, region)
    whole = _spread(region, lambda r: r != -1)
    regions, back = [], {}
    ids, counts = np.unique(whole, return_counts=True)
    for name, count in sorted(zip(ids.tolist(), counts.tolist()), key=lambda t: -t[1]):
        if name in paper or count < tiny:
            continue
        m = whole == name
        own = m & (region == name)
        colour = small[own].mean(0) if own.any() else small[m].mean(0)
        if own.any():
            colour = np.median(small[own], axis=0)
        outline = simplify(boundary(m), points)
        yx = np.argwhere(m)
        regions.append({
            "id": len(regions) + 1, "colour": "#" + "".join(f"{round(float(c) * 255):02x}" for c in colour), "area": round(count / (sh * sw), 5),
            "middle": np.round((yx.mean(0)[::-1] + 0.5) * scale, 1).tolist(), "box": (np.concatenate([yx.min(0)[::-1], yx.max(0)[::-1] + 1]) * scale).tolist(),
            "outline": np.round(outline * scale, 1).tolist(),
        })
        back[name] = len(regions)
    for s in strokes:
        s["in"] = back.get(s["in"], 0)
    groups = {}
    for r in regions:
        c = _lab(np.array([int(r["colour"][i : i + 2], 16) / 255 for i in (1, 3, 5)]))
        for g in groups.values():
            if np.linalg.norm(g["lab"] - c) < 9:
                g["area"] += r["area"]
                g["regions"].append(r["id"])
                break
        else:
            groups[len(groups)] = {"lab": c, "colour": r["colour"], "area": r["area"], "regions": [r["id"]]}
    def code(i):
        own = small[kinds == i]
        return "#" + "".join(f"{round(float(c) * 255):02x}" for c in np.median(own, axis=0))
    figure = ~np.isin(whole, list(paper))
    yx = np.argwhere(figure)
    texture = float(np.mean([np.std(lab[(region == n)][:, 0]) for n in ids if n not in paper and (region == n).sum() > 200] or [0]))
    return {
        "width": w, "height": h, "background": code(ground), "palette": [{"colour": g["colour"], "area": round(g["area"], 4), "regions": g["regions"]} for g in groups.values()],
        "line": {"colour": code(drawn), "width": round(usual_px, 1)} if drawn >= 0 and lines.any() else None,
        "texture": round(texture, 2), "figure": (np.concatenate([yx.min(0)[::-1], yx.max(0)[::-1] + 1]) * scale).tolist() if len(yx) else None,
        "regions": regions, "strokes": strokes,
    }, whole, back, scale


def _erode(labels):
    """Pixels whose four neighbours are of the same patch."""
    out = np.zeros(labels.shape, bool)
    c = labels[1:-1, 1:-1]
    out[1:-1, 1:-1] = (labels[:-2, 1:-1] == c) & (labels[2:, 1:-1] == c) & (labels[1:-1, :-2] == c) & (labels[1:-1, 2:] == c)
    return out


def _grow(m, times):
    for _ in range(times):
        g = m.copy()
        g[1:] |= m[:-1]
        g[:-1] |= m[1:]
        g[:, 1:] |= m[:, :-1]
        g[:, :-1] |= m[:, 1:]
        m = g
    return m


def _depth(m):
    """How many steps inside a patch each pixel is."""
    out, m = np.zeros(m.shape, int), m.copy()
    while m.any():
        out[m] += 1
        s = m.copy()
        s[1:] &= m[:-1]
        s[:-1] &= m[1:]
        s[:, 1:] &= m[:, :-1]
        s[:, :-1] &= m[:, 1:]
        s[0], s[-1], s[:, 0], s[:, -1] = False, False, False, False
        m = s
    return out


def _spread(labels, known):
    """Every unknown pixel gets the label of the known one nearest to it."""
    out = labels.copy()
    for k in range(4000):
        gap = ~known(out)
        if not gap.any():
            break
        new = out.copy()
        for way in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            from_ = np.roll(out, way, (0, 1))
            take = gap & known(from_) & ~known(new)
            if way == (1, 0):
                take[0] = False
            elif way == (-1, 0):
                take[-1] = False
            elif way == (0, 1):
                take[:, 0] = False
            else:
                take[:, -1] = False
            new[take] = from_[take]
        if (new == out).all():
            break
        out = new
    return out


# --- a picture to talk about it by ------------------------------------------------------------------------------------

_DIGITS = {"0": "757", "1": "262", "2": "717", "3": "717", "4": "571", "5": "747", "6": "747", "7": "711", "8": "777", "9": "771"}
_FONT = {
    "0": ("111", "101", "101", "101", "111"), "1": ("010", "110", "010", "010", "111"), "2": ("111", "001", "111", "100", "111"), "3": ("111", "001", "111", "001", "111"),
    "4": ("101", "101", "111", "001", "001"), "5": ("111", "100", "111", "001", "111"), "6": ("111", "100", "111", "101", "111"), "7": ("111", "001", "010", "010", "010"),
    "8": ("111", "101", "111", "101", "111"), "9": ("111", "101", "111", "001", "111"), "s": ("011", "100", "010", "001", "110"),
}


def write(image, text, x, y, size, colour, behind=None):
    """Small figures on a picture, without a font."""
    x, y = int(x - len(text) * 2 * size), int(y - 2.5 * size)
    if behind is not None:
        image[max(0, y - size) : y + 6 * size, max(0, x - size) : x + len(text) * 4 * size] = behind
    for c in text:
        for j, row in enumerate(_FONT.get(c, _FONT["8"])):
            for i, on in enumerate(row):
                if on == "1":
                    image[max(0, y + j * size) : max(0, y + (j + 1) * size), max(0, x + i * size) : max(0, x + (i + 1) * size)] = colour
        x += 4 * size


def numbered(picture, found, whole, back, scale):
    """The drawing, faded, with every region's edge and number, every stroke's number, and a scale in pixels round it."""
    h, w = picture.shape[:2]
    out = picture * 0.55 + 0.45
    big = np.kron(whole, np.ones((scale, scale), whole.dtype))[:h, :w]
    big = np.pad(big, ((0, h - big.shape[0]), (0, w - big.shape[1])), mode="edge")
    edge = np.zeros((h, w), bool)
    edge[1:] |= big[1:] != big[:-1]
    edge[:, 1:] |= big[:, 1:] != big[:, :-1]
    out[_grow(edge, max(0, scale - 1))] = (0.85, 0.05, 0.35)
    size = max(2, round(max(h, w) / 420))
    for s in found["strokes"]:
        p = np.array(s["path"])
        for a, b in zip(p[:-1], p[1:]):
            for t in np.linspace(0, 1, int(np.abs(b - a).max()) + 2):
                x, y = (a + (b - a) * t).astype(int)
                out[max(0, y - 1) : y + 2, max(0, x - 1) : x + 2] = (0, 0.35, 0.9)
        x, y = p[len(p) // 2]
        write(out, f"s{s['id']}", x, y - 5 * size, size, (1, 1, 1), (0, 0.35, 0.9))
    for r in found["regions"]:
        x, y = r["middle"]
        ids = back
        inside = [n for n, i in ids.items() if i == r["id"]]
        if inside and whole[min(int(y / scale), whole.shape[0] - 1), min(int(x / scale), whole.shape[1] - 1)] != inside[0]:
            yx = np.argwhere(whole == inside[0])
            y, x = yx[np.abs(yx - yx.mean(0)).sum(1).argmin()] * scale
        write(out, str(r["id"]), x, y, size, (1, 1, 1), (0.1, 0.1, 0.1))
    step = 100 if max(h, w) >= 500 else 50
    for v in range(step, w, step):
        out[: 4 * size, v : v + size] = 0
        write(out, str(v), v, 8 * size, max(1, size - 1), (0, 0, 0))
    for v in range(step, h, step):
        out[v : v + size, : 4 * size] = 0
        write(out, str(v), 12 * size, v, max(1, size - 1), (0, 0, 0))
    return np.clip(out, 0, 1)


__all__ = ["read", "numbered", "smoothstep"]
