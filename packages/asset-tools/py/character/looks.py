# SPDX-License-Identifier: GPL-3.0-or-later
"""Who a body starts out as. Every entry is only numbers and colours laid over the same recipe: which measured head it wears, its build, its
proportions, its clothes and how it carries itself. Whatever is asked for wins over what stands here. A new kind of humanoid is a new entry
(and, if none of the heads will do, a new style in py/face/measured/settings.json).

Characters in a drawn or cartoon style are not made here: they come from sheets (py/face/drawn/guide.md)."""

LOOKS = {
    "realistic": {
        "what": "A measured adult in a jacket, a shirt, jeans and laced boots.",
        "outfit": {"wear": "jacket", "feet": "laced", "top": "#4d5440", "under": "#aaa69d", "trousers": "#2a3a58", "boots": "#5a3620", "belt": "#332116"},
    },
    "elf": {
        "what": "Tall and slight, in a long tunic, bracers and high soft boots.",
        "proportions": {"height": 1860.0, "headSize": 0.97, "neckLength": 1.05, "legLength": 1.05, "shoulderWidth": 0.94, "handSize": 0.97, "girth": 0.92},
        "physique": {"muscle": 0.75, "chest": 0.93, "waist": 0.9},
        "outfit": {"wear": "tunic", "feet": "soft", "cuffs": "leather", "top": "#3c5f50", "under": "#b9a878", "trousers": "#a89a80", "boots": "#5b3d25", "belt": "#5b3d25",
                   "sleeves": 0.96, "hem": 0.72, "flare": 1.2, "legs": 0.9, "loose": 0.0, "bootTop": 0.78, "ragged": 0.0, "worn": 0.15},
        "hair": {"style": "crop"},
        "motion": {"bounce": 0.8, "sway": 0.85},
    },
    "orc": {
        "what": "Broad and heavy, bare-armed in hide, with thick bracers and boots.",
        "proportions": {"height": 2020.0, "headSize": 1.04, "neckLength": 0.6, "neckGirth": 1.12, "shoulderWidth": 1.16, "hipWidth": 1.02, "handSize": 1.25, "footSize": 1.15, "armLength": 1.05, "girth": 1.14},
        "physique": {"muscle": 1.8, "belly": 0.35, "chest": 1.2, "waist": 1.1},
        "outfit": {"wear": "tunic", "feet": "soft", "cuffs": "leather", "fabric": "leather", "top": "#4d3d2b", "under": "#5a2f25", "trousers": "#3a332a", "boots": "#33261b", "belt": "#241811",
                   "sleeves": 0.0, "hem": 0.3, "flare": 0.8, "legs": 0.9, "loose": 0.5, "bootTop": 0.6, "ragged": 9.0, "beltWidth": 70.0, "worn": 0.8},
        "motion": {"sway": 1.5, "swing": 0.9, "tempo": 0.9, "stoop": 9.0},
    },
    "goblin": {
        "what": "Small, stooped and wiry, with knotted joints, big hands and bare feet, in rags.",
        "proportions": {"height": 1150.0, "headSize": 1.3, "neckLength": 0.55, "torsoLength": 0.95, "legLength": 0.68, "armLength": 1.14, "shoulderWidth": 1.05, "handSize": 1.5, "footSize": 1.45},
        "physique": {"muscle": 0.6, "belly": 0.35, "chest": 0.95, "knots": 1.0},
        "outfit": {"wear": "tunic", "feet": "bare", "cuffs": "wraps", "top": "#6e5a39", "under": "#6b3a28", "trousers": "#4a3b2a", "boots": "#7d7053", "belt": "#2e2115",
                   "sleeves": 0.3, "hem": 0.35, "flare": 1.0, "legs": 0.55, "loose": 0.4, "ragged": 26.0, "worn": 0.95},
        "motion": {"stoop": 20.0, "bounce": 1.25, "swing": 1.2},
    },
    "alien": {
        "what": "Long-limbed and thin, three toes and all, in a sleek suit.",
        "proportions": {"height": 1720.0, "headSize": 1.12, "neckLength": 1.15, "neckGirth": 0.85, "legLength": 1.08, "armLength": 1.12, "shoulderWidth": 0.84, "hipWidth": 0.86, "handSize": 1.12, "girth": 0.86},
        "physique": {"muscle": 0.35, "chest": 0.9, "waist": 0.84, "toes": 3},
        "outfit": {"wear": "suit", "feet": "soft", "cuffs": "none", "top": "#39465c", "under": "#1c222e", "trousers": "#39465c", "boots": "#1c222e", "belt": "#7d8794", "bootTop": 0.5, "worn": 0.0},
        "motion": {"bounce": 0.6, "tempo": 0.9, "sway": 0.7},
    },
}

OUTFIT = {"wear": "tunic", "feet": "soft", "cuffs": "none", "fabric": "cloth", "top": "#4d5440", "under": "#aaa69d", "trousers": "#3a3f48", "boots": "#5a3620", "belt": "#332116",
          "sleeves": 0.5, "hem": 0.4, "flare": 1.0, "legs": 1.0, "loose": 0.2, "bootTop": 0.5, "ragged": 0.0, "beltWidth": 40.0, "worn": 0.4}


def resolve(spec):
    """The recipe parameters on top of the chosen style's own: what was asked wins over what the style suggests."""
    spec = dict(spec or {})
    name = spec.get("style") or "realistic"
    if name not in LOOKS:
        raise SystemExit(f"There is no style called {name!r}. There are: {', '.join(LOOKS)}. For a drawn or cartoon style, make the character from a sheet instead.")
    look, out = LOOKS[name], {**spec, "style": name}
    for key, first in (("proportions", {}), ("physique", {}), ("outfit", OUTFIT), ("hair", {}), ("motion", {}), ("face", {}), ("skin", {})):
        out[key] = {**first, **look.get(key, {}), **(spec.get(key) or {})}
    return out
