# SPDX-License-Identifier: GPL-3.0-or-later
"""Heads that people like and that must not change: each *.lock.json holds every setting of one, and what it came out as.

    python -m face.measured.lock               does each locked head still come out the same? (from the py folder; needs only NumPy)
    python -m face.measured.lock --save goblin lock a head as it is now. Only when the person has asked for the new look."""

import glob
import json
import os
import sys

import numpy as np

from .build import build
from .settings import resolve

HERE = os.path.dirname(os.path.abspath(__file__))
NEAR, SHADE = 0.05, 0.02  # mm, and of a picture's 0..1
PAINT = 256  # pixels: enough to see a colour change


def measure(settings):
    c = build({**settings, "textureSize": PAINT}, lambda verts, faces, normals: np.ones(len(normals)))
    out = {"settings": c.made_from, "bones": {k: np.round([h, t], 3).tolist() for k, (h, t, _) in c.bones.items()}, "parts": {}, "pictures": {}}
    for p in c.parts:
        pick = np.linspace(0, len(p.verts) - 1, 60).astype(int)
        out["parts"][p.name] = {
            "verts": len(p.verts), "triangles": p.triangles(), "at": np.round(p.verts[pick], 3).tolist(),
            "shapes": {n: [round(float(np.sqrt((d**2).sum(1).mean())), 4), round(float(np.linalg.norm(d, axis=1).max()), 3)] for n, d in p.shapes.items()},
        }
    for name, look in c.looks.items():
        for kind, data in (look.pictures or {}).items():
            n = len(data) // 8
            out["pictures"][f"{name} {kind}"] = np.round(data[: n * 8, : n * 8].reshape(8, n, 8, n, 3).mean((1, 3)), 3).reshape(-1, 3).tolist()
    return out


def differences(was, now):
    wrong = []
    for name, p in was["parts"].items():
        q = now["parts"].get(name)
        if q is None or (p["verts"], p["triangles"]) != (q["verts"], q["triangles"]):
            wrong.append(f"{name}: the mesh is another one")
            continue
        far = float(np.linalg.norm(np.array(p["at"]) - q["at"], axis=1).max())
        if far > NEAR:
            wrong.append(f"{name}: moved by up to {far:.2f} mm")
        if set(p["shapes"]) != set(q["shapes"]):
            wrong.append(f"{name}: has other face shapes")
        else:
            off = [n for n, v in p["shapes"].items() if np.abs(np.array(v) - q["shapes"][n]).max() > NEAR]
            if off:
                wrong.append(f"{name}: these face shapes changed: {', '.join(off)}")
    for name, p in was["pictures"].items():
        far = float(np.abs(np.array(p) - now["pictures"][name]).max()) if name in now["pictures"] else 1.0
        if far > SHADE:
            wrong.append(f"{name}: painted differently, by up to {far:.3f}")
    if any(np.abs(np.array(v) - now["bones"].get(k, 1e9)).max() > NEAR for k, v in was["bones"].items()):
        wrong.append("the bones moved")
    return wrong


def main(argv):
    if argv[:1] == ["--save"]:
        with open(os.path.join(HERE, f"{argv[1]}.lock.json"), "w", encoding="utf-8") as f:
            f.write(json.dumps(measure({"style": argv[1]}), separators=(",", ":")) + "\n")
        return 0
    bad = 0
    for path in sorted(glob.glob(os.path.join(HERE, "*.lock.json"))):
        with open(path, encoding="utf-8") as f:
            was = json.load(f)
        wrong = differences(was, measure(was["settings"]))
        f, look = resolve(was["settings"]["style"])
        if (f, look) != (was["settings"]["face"], was["settings"]["skin"]):
            wrong.append("the preset of this name has other settings")
        bad += bool(wrong)
        print(f"LOCK {os.path.basename(path)[:-10]}: {'; '.join(wrong) or 'the same'}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
