# SPDX-License-Identifier: GPL-3.0-or-later
"""Characters that are drawn rather than measured: one sheet of outlines, features, colours and a style. guide.md says how to write one."""

import numpy as np

from ..author import finish
from .compose import Drawn
from .sheet import read


def build(args):
    """`args`: {"sheet": {...}, "style": name or {...}, "adjust": {...}, "drawing": what trace found, "styles": {name: {...}}, "textureSize": 1024}."""
    sheet = read(args["sheet"], style=args.get("style"), adjust=args.get("adjust"), drawing=args.get("drawing"), styles=args.get("styles"))
    model = Drawn(sheet, int(args.get("textureSize", 1024)))
    out = finish(model)
    out.stand = 0.0
    out.motion = model.body.motion() if model.body else None
    out.made_from = {"sheet": args["sheet"], **{k: args[k] for k in ("style", "adjust") if args.get(k)}}
    out.marks.update({k: np.asarray(v, float) for k, v in model.marks().items()})
    return out
