# SPDX-License-Identifier: GPL-3.0-or-later
"""Every slider to both of its ends, one at a time, and heads with all of them thrown at random: does each still pass every check?

    python -m face.measured.sweep [--random N] [--seed S] [--only TEXT]        (from the py folder; needs only NumPy)

Prints one line for each head that breaks something, and a summary as JSON."""

import argparse
import json
import multiprocessing
import os
import random
import sys


def _one(job):
    from . import assemble
    from .settings import resolve

    name, style, face, skin = job
    try:
        f, look = resolve(style, face, {**skin, "hairCount": 0})
        made = assemble(f, look)
        return name, made["checks"], [(p.name, len(p.verts), len(p.faces)) for p in made["parts"] if p.name in ("face", "eyes", "mouth")]
    except (Exception, SystemExit) as e:  # a crash is a finding too
        return name, {"wrong": [f"{type(e).__name__}: {e}"]}, None


def jobs(count, seed):
    from .settings import TABLE

    out = [(f"style {s}", s, {}, {}) for s in TABLE["styles"]]
    out += [(f"{k} = {spec[end]}", None, {k: spec[end]}, {}) for k, spec in TABLE["face"].items() for end in ("min", "max") if spec[end] != spec["default"]]
    rng = random.Random(seed)
    for i in range(count):
        out.append((f"random {seed}.{i}", None, {k: round(rng.uniform(v["min"], v["max"]), 3) for k, v in TABLE["face"].items()}, {}))
    return out


def main():
    ask = argparse.ArgumentParser()
    ask.add_argument("--random", type=int, default=24)
    ask.add_argument("--seed", type=int, default=1)
    ask.add_argument("--processes", type=int, default=max(1, min(12, (os.cpu_count() or 2) - 4)))
    ask.add_argument("--only", nargs="*", help="just the heads whose name has one of these in it")
    a = ask.parse_args()
    todo = [j for j in jobs(a.random, a.seed) if not a.only or any(o in j[0] for o in a.only)]
    with multiprocessing.get_context("spawn").Pool(a.processes) as pool:
        done = list(pool.imap(_one, todo, chunksize=1))
    broken = [(name, c["wrong"]) for name, c, _ in done if c["wrong"]]
    for name, wrong in broken:
        print(f"{name}: {'; '.join(wrong)}", file=sys.stderr)
    good = [c for _, c, _ in done if "lidGapClosed" in c]
    print(json.dumps({
        "heads": len(done), "broken": len(broken), "topologies": len({json.dumps(t) for _, _, t in done if t}),
        **{f"worst {k}": max(c[k] for c in good) for k in ("lidGapClosed", "lipGapAtRest", "lipGapClosedOverOpenJaw", "foldedAtRest")},
        "fewestShapes": min(c["shapes"] for c in good), "closestLidToEye": min(min(c["lidOnEyeAtRest"], c["lidOnEyeClosed"]) for c in good),
    }))
    return 1 if broken else 0


if __name__ == "__main__":
    sys.exit(main())
