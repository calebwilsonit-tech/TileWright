# SPDX-License-Identifier: GPL-3.0-or-later
"""Art styles. A style is data: which head recipe it wears, its body proportions, how the body is constructed (the
painted, sculpted garments or a lofted mesh with its own ring and side counts), its hair, its materials and shading.
Every style has the same skeleton, clips and face shape names. A new style is a new entry here.

A style's "face" is one of the face recipe's own heads, or one of HEADS (heads.json): settings laid over the realistic head."""

import json
import os

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "heads.json"), encoding="utf-8") as _file:
    HEADS = json.load(_file)

# radii are millimetres on a 1.8 m body; the recipe scales them with the body
LOOKS = {
    "realistic": {
        "what": "A measured adult in sculpted, painted clothes.",
        "face": "realistic",
        "body": "sculpted",
        "proportions": {},
        "hair": "cards",
        "outfit": {"top": "#4d5440", "under": "#aaa69d", "trousers": "#2a3a58", "boots": "#5a3620", "belt": "#332116"},
    },
    "stylised": {
        "what": "Animated-film proportions: a slim waist, long legs, smooth fitted forms and soft colour gradients.",
        "face": "stylised",
        "body": "lofted",
        "proportions": {"height": 1650.0, "headSize": 1.06, "neckLength": 0.95, "neckGirth": 0.85, "legLength": 1.1, "shoulderWidth": 0.82,
                        "hipWidth": 1.06, "handSize": 0.92, "footSize": 0.92, "girth": 0.9},
        "hair": "solid",
        "hairStyle": "bob",
        "outfit": {"top": "#2f7f86", "under": "#f1e3cf", "trousers": "#4a3b63", "boots": "#7a3f2c", "belt": "#c9973f"},
        "loft": {"sides": 20, "rings": 4, "finger": 10, "power": 2.2, "waist": 0.76, "chest": 0.94, "depth": 0.62,
                 "arm": (47, 36, 27, 31, 21), "leg": (86, 52, 56, 36), "hand": (31, 13, 9.0), "foot": (48, 74, 250), "bootTop": 0.62,
                 "sleeve": 0.55, "collar": True, "flare": 1.0},
        "surface": {"flat": False, "outline": 0.0, "shading": None, "roughness": 0.55, "coat": 0.0, "gradient": 0.22, "mottle": 0.03},
    },
    "cartoon": {
        "what": "Big head, short body, chunky rounded limbs, huge shoes, flat colour and an ink outline.",
        "face": "cartoon",
        "body": "lofted",
        "proportions": {"height": 1300.0, "headSize": 1.3, "neckLength": 0.5, "torsoLength": 0.8, "legLength": 0.62, "armLength": 0.8,
                        "shoulderWidth": 0.8, "handSize": 1.5, "footSize": 1.3, "girth": 1.15},
        "hair": "solid",
        "outfit": {"top": "#e2553f", "under": "#fbe7a1", "trousers": "#2f5f9e", "boots": "#6b3b22", "belt": "#2b2118"},
        "loft": {"sides": 14, "rings": 3, "finger": 10, "power": 2.0, "waist": 1.08, "chest": 1.0, "depth": 0.8,
                 "arm": (50, 45, 39, 46, 30), "leg": (92, 68, 70, 60), "hand": (44, 22, 14.5), "foot": (78, 120, 300), "bootTop": 0.86,
                 "sleeve": 0.42, "collar": True, "flare": 1.25},
        "surface": {"flat": False, "outline": 4.5, "shading": "toon", "roughness": 0.95, "coat": 0.0, "gradient": 0.06, "mottle": 0.0},
    },
    "goblin": {
        "what": "A caricature creature: stooped and wiry with knotted joints, huge hands and bare feet, rough mottled cloth.",
        "face": "goblin",
        "body": "lofted",
        "proportions": {"height": 1150.0, "headSize": 1.12, "neckLength": 0.55, "torsoLength": 0.9, "legLength": 0.66, "armLength": 1.14,
                        "shoulderWidth": 1.08, "handSize": 1.55, "footSize": 1.4, "girth": 0.95},
        "stoop": 20.0,  # degrees the back is bent in every clip
        "hair": "none",
        "outfit": {"top": "#6e5a39", "under": "#8a7a52", "trousers": "#4a3b2a", "boots": "#8a9a5c", "belt": "#2e2115"},
        "loft": {"sides": 8, "rings": 3, "finger": 6, "power": 1.8, "waist": 0.86, "chest": 1.12, "depth": 0.85,
                 "arm": (44, 26, 34, 40, 22), "leg": (70, 50, 40, 30), "hand": (40, 18, 11.5), "foot": (54, 62, 235), "bootTop": 0.0,
                 "sleeve": 0.28, "collar": False, "flare": 1.0, "knots": 0.18, "ragged": 34.0},
        "surface": {"flat": False, "outline": 0.0, "shading": None, "roughness": 0.85, "coat": 0.0, "gradient": 0.18, "mottle": 0.22},
    },
    "lowpoly": {
        "what": "Chunky faceted forms from few polygons, one flat tone to each face.",
        "face": "realistic",
        "body": "lofted",
        "proportions": {"height": 1700.0, "headSize": 1.12, "handSize": 1.25, "footSize": 1.15, "girth": 1.05},
        "hair": "solid",
        "facets": 0.05,  # share of the head's triangles kept
        "outfit": {"top": "#3f7d4a", "under": "#d8d2bf", "trousers": "#3c4f86", "boots": "#7b4a27", "belt": "#2d2016"},
        "loft": {"sides": 6, "rings": 1, "finger": 4, "power": 2.0, "waist": 0.86, "chest": 1.0, "depth": 0.66,
                 "arm": (58, 47, 36, 42, 27), "leg": (92, 60, 66, 46), "hand": (40, 18, 11.5), "foot": (60, 96, 275), "bootTop": 0.8,
                 "sleeve": 0.55, "collar": False, "flare": 1.0},
        "surface": {"flat": True, "outline": 0.0, "shading": None, "roughness": 0.9, "coat": 0.0, "gradient": 0.08, "mottle": 0.14},
    },
}


def resolve(spec):
    """The recipe parameters on top of the chosen style's own: what was asked wins over what the style suggests."""
    spec = dict(spec or {})
    name = spec.get("style") or "realistic"
    if name not in LOOKS:
        raise SystemExit(f"There is no style called {name!r}. There are: {', '.join(LOOKS)}.")
    look = LOOKS[name]
    out = {**spec, "style": name}
    out["proportions"] = {**look["proportions"], **(spec.get("proportions") or {})}
    out["outfit"] = {**look["outfit"], **(spec.get("outfit") or {})}
    for key in ("face", "skin", "hair"):
        out[key] = dict(spec.get(key) or {})
    return out, look
