# SPDX-License-Identifier: GPL-3.0-or-later
"""Keeps finished parts and looks between the steps, as plain arrays (no code inside, so any Python can read them)."""

import json
from pathlib import Path

import numpy as np

from .contract import Look, Part


def save(path, parts, looks, bones, marks, checks, made_from=None, **more):
    """One folder: parts, materials and pictures of a face.contract.Character."""
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    about = {"parts": [], "looks": {}, "bones": {k: [list(map(float, a)), list(map(float, b)), c] for k, (a, b, c) in bones.items()}, "marks": {k: np.asarray(v, float).tolist() for k, v in marks.items()}, "checks": checks, "made_from": made_from or {}, **more}
    for i, p in enumerate(parts):
        a = {"verts": p.verts, "faces": np.concatenate([np.asarray(f) for f in p.faces]), "count": np.array([len(f) for f in p.faces]), "tex": np.concatenate(p.tex)}
        for k, v in p.shapes.items():
            a["shape:" + k] = np.asarray(v, np.float32)
        for k, v in (p.weights or {}).items():
            a["weight:" + k] = np.asarray(v, np.float32)
        if p.what is not None:
            a["what"] = np.asarray(p.what, dtype="U12")
        np.savez(path / f"part{i}.npz", **a)
        about["parts"].append({"name": p.name, "material": p.material, "flat": p.flat})
    for k, v in looks.items():
        d = dict(vars(v))
        pics = d.pop("pictures") or {}
        for n, im in pics.items():
            if im is not None:
                np.save(path / f"look-{k}-{n}.npy", np.asarray(im, np.float16))
        about["looks"][k] = {**d, "pictures": [n for n, im in pics.items() if im is not None]}
    (path / "about.json").write_text(json.dumps(about, default=lambda o: o.tolist() if hasattr(o, "tolist") else str(o)))


def load(path):
    path = Path(path)
    about = json.loads((path / "about.json").read_text())
    parts = []
    for i, spec in enumerate(about["parts"]):
        a = np.load(path / f"part{i}.npz")
        cut = np.cumsum(a["count"])[:-1]
        p = Part(spec["name"], a["verts"], np.split(a["faces"], cut), np.split(a["tex"], cut), spec["material"], spec["flat"])
        p.shapes = {k[6:]: a[k].astype(float) for k in a.files if k.startswith("shape:")}
        p.weights = {k[7:]: a[k].astype(float) for k in a.files if k.startswith("weight:")}
        p.what = a["what"].astype(object) if "what" in a.files else None
        parts.append(p)
    looks = {}
    for k, d in about["looks"].items():
        pics = {n: np.load(path / f"look-{k}-{n}.npy").astype(np.float32) for n in d.pop("pictures")}
        looks[k] = Look(**{**d, "pictures": pics or None})
    return parts, looks, about
