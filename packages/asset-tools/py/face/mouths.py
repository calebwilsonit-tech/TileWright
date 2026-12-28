# SPDX-License-Identifier: GPL-3.0-or-later
"""Every head this folder can make out of the box, in every pose of the mouth: does its tongue or a tooth ever go through its lips?

    python -m face.mouths [name ...]        (from the py folder; needs only NumPy)

One line for each head. First it makes sure the test itself can tell: a tongue pushed down and teeth pushed forward have to be found."""

import glob
import json
import multiprocessing
import os
import sys

import numpy as np

from . import inside

HERE = os.path.dirname(os.path.abspath(__file__))


def heads():
    """{name: (kind, what)}: the measured presets, the example characters, and one of those in every drawn style."""
    from .measured.settings import TABLE

    read = lambda folder: {os.path.basename(p)[:-5]: p for p in sorted(glob.glob(os.path.join(HERE, "drawn", folder, "*.json")))}  # noqa: E731
    out = {f"measured {s}": ("measured", s) for s in TABLE["styles"]}
    for name, path in read("examples").items():
        with open(path, encoding="utf-8") as f:
            if "frame" not in json.load(f):  # one made on a drawing needs the picture, which only Blender can open here
                out[f"example {name}"] = ("example", (path, None))
    path = read("examples")["ranger"]
    return {**out, **{f"ranger in {style}": ("example", (path, style)) for style in read("styles")}}


def parts_of(kind, what):
    if kind == "measured":
        from .measured import assemble
        from .measured.settings import resolve

        return assemble(*resolve(what, None, {"hairCount": 0, "lashLength": 0, "browDensity": 0}))["parts"]
    from .drawn import build

    path, style = what
    with open(path, encoding="utf-8") as f:
        return build({"sheet": json.load(f), **({"style": style} if style else {}), "textureSize": 64}).parts


def _one(job):
    name, (kind, what) = job
    found = inside.check(parts_of(kind, what))
    return name, found["mouthPokes"], found["mouthPoses"], found.get("mouthWorst", "")


def notices():
    """The test is only worth something if it finds what is wrong."""
    parts, missed = parts_of(*heads()["example ranger"]), []
    if inside.pokes(parts):
        missed.append("the head it starts from is not clean")
    for what, name, move in (("a tongue lying too low", "tongue", (0, -7, 0)), ("teeth too far forward", "upper teeth", (0, 0, 12))):
        part = next(p for p in parts if (p.names() == name).any())
        mine, was = part.names() == name, part.verts.copy()
        part.verts[mine] += np.array(move, float)
        if not inside.pokes(parts):
            missed.append(what)
        try:
            inside.refuse(inside.check(parts))
            missed.append(f"{what} was not refused")
        except ValueError:
            pass
        part.verts = was
    return missed


def main(names):
    todo = [(n, h) for n, h in heads().items() if not names or n in names or n.split(" ")[-1] in names]
    missed = notices()
    print(f"MOUTH the test notices what is wrong: {'yes' if not missed else 'NO: ' + '; '.join(missed)}")
    # the slowest first, so that the last one to finish is a quick one
    todo.sort(key=lambda t: t[1][0] != "measured")
    with multiprocessing.get_context("spawn").Pool(min(8, max(1, (os.cpu_count() or 2) - 2), len(todo))) as pool:
        bad = 0
        for name, pokes, poses, worst in pool.imap_unordered(_one, todo, chunksize=1):
            bad += pokes > 0
            print(f"MOUTH {name}: {pokes} of {poses} poses poke through{': ' + worst if worst else ''}", flush=True)
    print(f"MOUTH {len(todo) - bad} of {len(todo)} heads keep everything in the mouth")
    return 1 if bad or missed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
