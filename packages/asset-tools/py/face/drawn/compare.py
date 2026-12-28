# SPDX-License-Identifier: GPL-3.0-or-later
"""How far a model is from the drawing it was made from: both seen from the same place, at the same size. NumPy only."""

import numpy as np

from .trace import _erode, _grow, _lab, label, read


def _place(frame, x, y):
    """Pixels of the drawing as the sheet's numbers."""
    size = frame["chin"][1] - frame["crown"][1]
    return [round((x - (frame["chin"][0] + frame["crown"][0]) / 2) * 100 / size, 1), round((frame["chin"][1] - y) * 100 / size, 1)]


def compare(picture, found, whole, back, scale, flat, alpha, lit, frame):
    """`flat`, `lit`: the model without and with light, as big as `whole`; `alpha`: where it is. Returns (numbers, picture)."""
    h, w = whole.shape
    unit = 100 / (frame["chin"][1] - frame["crown"][1]) * scale  # hundredths of the head for each pixel here
    ids = {v: k for k, v in back.items()}
    figure = np.isin(whole, list(back))
    model = alpha > 0.5
    # the drawing's outline is ink half outside the shape: the model has its line too, so grown figures are compared
    line = found["line"]["width"] / scale if found.get("line") else 0
    figure = _grow(figure, int(round(line / 2)))
    both, either = (figure & model).sum(), (figure | model).sum()
    out = {"silhouette": round(float(both / max(either, 1)), 3), "places": [], "regions": []}
    near = max(1, int(round(1.6 / unit)))
    for what, m in (("missing", figure & ~_grow(model, near)), ("too much", model & ~_grow(figure, near))):
        marks = label(m.astype(int))
        for name in np.unique(marks[m]):
            p = np.argwhere(marks == name)
            if len(p) < max(6, 0.00015 * h * w):
                continue
            y, x = p.mean(0)
            out["places"].append({"what": what, "at": _place(frame, (x + 0.5) * scale, (y + 0.5) * scale), "size": [round(float(np.ptp(p[:, 1]) + 1) * unit, 1), round(float(np.ptp(p[:, 0]) + 1) * unit, 1)], "area": len(p)})
    out["places"] = [{k: v for k, v in q.items() if k != "area"} for q in sorted(out["places"], key=lambda q: -q["area"])[:12]]
    # each region against the patch of its colour that lies there in the model
    names = [p["colour"] for p in found["palette"]]
    inks = [found["line"]["colour"]] if found.get("line") else []
    shades = _lab(np.array([[int(c[i : i + 2], 16) / 255 for i in (1, 3, 5)] for c in names + inks]))
    lab = _lab(flat)
    d = np.linalg.norm(lab[:, :, None] - shades, axis=3)
    kinds = np.where(model, d.argmin(2), -1)
    # shades of the ink are all ink
    kin = np.arange(len(shades))
    if inks:
        kin[np.linalg.norm(shades - shades[-1], axis=1) < 16] = len(shades) - 1
    kinds = np.where(model, kin[np.maximum(kinds, 0)], -1)
    of = {r: kin[i] for i, p in enumerate(found["palette"]) for r in p["regions"]}
    marks = label(kinds)
    for r in found["regions"]:
        if r["area"] < 0.0006:
            continue
        m = whole == ids[r["id"]]
        k = of[r["id"]]
        here = marks[m & (kinds == k)]
        row = {"region": r["id"], "colour": r["colour"], "at": _place(frame, *r["middle"])}
        inside = m & _erode(whole) & model
        if inside.any():
            c = np.median(flat[inside], axis=0)
            row["is"] = "#" + "".join(f"{round(float(v) * 255):02x}" for v in c)
        if len(here):
            names_, n = np.unique(here, return_counts=True)
            q = marks == names_[n.argmax()]
            if q.sum() > 1.6 * m.sum():  # it runs together with something bigger of the same colour
                q = q & _grow(m, near * 3)
            q = _grow(q, int(round(line / 2))) & model
            row["overlap"] = round(float((m & q).sum() / (m | q).sum()), 2)
            a, b = np.argwhere(m), np.argwhere(q)
            row["move"] = [round(float((a.mean(0) - b.mean(0))[1]) * unit, 1), round(float(-(a.mean(0) - b.mean(0))[0]) * unit, 1)]
            row["resize"] = [round(float((np.ptp(a[:, i]) + 1) / (np.ptp(b[:, i]) + 1)), 2) for i in (1, 0)]
        else:
            row["overlap"] = 0.0
        out["regions"].append(row)
    big = sum(r["area"] for r in found["regions"] if r["area"] >= 0.0006)
    area = {r["id"]: r["area"] for r in found["regions"]}
    out["regionScore"] = round(sum(r["overlap"] * area[r["region"]] for r in out["regions"]) / max(big, 1e-9), 3)
    out["regions"].sort(key=lambda r: r["overlap"])
    paper = np.array([int(found["background"][i : i + 2], 16) / 255 for i in (1, 3, 5)])
    if found.get("line"):
        lines = read(np.where(model[..., None], lit, paper))[0]["line"]
        out["line"] = {"drawing": found["line"]["width"], "model": round((lines or {"width": 0})["width"] * scale, 1)}
    # drawing | model | the drawing's edges over the model, with what is missing in red and what is too much in blue
    small = picture[: h * scale, : w * scale].reshape(h, scale, w, scale, 3).mean((1, 3))
    on = lit * alpha[..., None] + paper * (1 - alpha[..., None])
    over = on * 0.6 + 0.4
    over[figure & ~model] = (0.95, 0.35, 0.35)
    over[model & ~figure] = (0.35, 0.5, 0.98)
    edge = np.zeros((h, w), bool)
    edge[1:] |= whole[1:] != whole[:-1]
    edge[:, 1:] |= whole[:, 1:] != whole[:, :-1]
    over[edge] = (0.8, 0, 0.25)
    return out, np.concatenate([small, on, over], axis=1)
