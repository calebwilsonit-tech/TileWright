# SPDX-License-Identifier: GPL-3.0-or-later
"""What can be asked of the recipe. settings.json is the only list: each setting's name, range, default, group and meaning, and the
styles, which are nothing but sets of settings. The asset tool's input and any sliders are made from the same file."""

import json
import os
import re

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "settings.json"), encoding="utf-8") as _file:
    TABLE = json.load(_file)


def resolve(style=None, face=None, skin=None):
    """(face, skin): every setting, from the defaults, then the style, then what was asked for. Anything unknown or out of range is refused."""
    style = style or "realistic"
    if style not in TABLE["styles"]:
        raise SystemExit(f"There is no style called {style!r}. There are: {', '.join(TABLE['styles'])}.")
    out = []
    for part, given in (("face", face), ("skin", skin)):
        known = TABLE[part]
        chosen = {**TABLE["styles"][style][part], **(given or {})}
        for name, value in chosen.items():
            if name not in known:
                raise SystemExit(f"Unknown {part} setting {name!r}. There are: {', '.join(known)}.")
            spec = known[name]
            if spec.get("colour"):
                good = isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value)
            else:
                good = isinstance(value, (int, float)) and spec["min"] <= value <= spec["max"]
            if not good:
                raise SystemExit(f"{part}.{name} cannot be {value!r}: " + ("give a colour as #rrggbb." if spec.get("colour") else f"it goes from {spec['min']} to {spec['max']}."))
        out.append({**{k: v["default"] for k, v in known.items()}, **chosen})
    return tuple(out)


def face_settings(given=None):
    return resolve(None, given)[0]
