# SPDX-License-Identifier: GPL-3.0-or-later
"""How a garment is drawn. It takes after whoever wears it: what their materials say (toon steps, ink, flat colour), whether they are made of big flat
faces, and, if somebody names a style or gives a drawing, what those say. Realistic is only one of the answers."""

import colorsys

import numpy as np

KINDS = ("realistic", "toon", "flat", "smooth", "facets")
# how much of real cloth is left: `cell` the size of its smallest fold, `stiff` how it resists small folds, `calm` rounds of smoothing afterwards,
# `share` of the triangles, `size` of the picture
CLOTH = {
    "realistic": dict(cell=10.0, stiff=1.0, calm=1, share=1.0, size=1.0),
    "smooth": dict(cell=13.0, stiff=5.0, calm=6, share=0.55, size=0.5),
    "toon": dict(cell=13.0, stiff=5.0, calm=6, share=0.55, size=0.5),
    "flat": dict(cell=13.0, stiff=5.0, calm=6, share=0.55, size=0.5),
    "facets": dict(cell=18.0, stiff=12.0, calm=2, share=0.07, size=0.25),
}


def rgb(hex_colour):
    return np.array([int(hex_colour[i : i + 2], 16) / 255 for i in (1, 3, 5)])


def to_hex(c):
    return "#" + "".join(f"{round(float(v) * 255):02x}" for v in np.clip(c, 0, 1))


class Style:
    def __init__(self, kind="realistic", rough=None, bands=2, shade="#cdb9cc", outline=0.0, ink="#2f2030", limits=None, passes=(), palette=(), said=""):
        self.kind, self.rough, self.bands, self.shade, self.outline, self.ink = kind, rough, bands, shade, outline, ink
        self.limits, self.passes, self.palette, self.said = limits or {}, list(passes), list(palette), said

    @property
    def real(self):
        return self.kind == "realistic"

    @property
    def cloth(self):
        return CLOTH[self.kind]

    def extras(self):
        """What the engine's own shading reads from a material (looks3d.ts)."""
        out = {}
        if self.kind == "toon":
            out |= {"tw_shading": "toon", "tw_bands": int(self.bands), "tw_shade": self.shade}
        if self.kind == "flat":
            out["tw_shading"] = "unlit"
        if self.outline:
            out |= {"tw_outline": round(self.outline * 0.001, 6), "tw_ink": self.ink}
        return out

    def dyed(self, colour, asked):
        """A colour as this style has it. One nobody asked for is taken from the drawing's own; every one stays within the style's limits."""
        c = rgb(colour)
        if self.palette and not asked:
            mine = np.array([rgb(p) for p in self.palette])
            c = mine[np.argmin(((mine - c) ** 2 @ np.array([2.0, 4.0, 3.0])))]
        h, s, v = colorsys.rgb_to_hsv(*c)
        if "saturation" in self.limits:
            s = np.clip(s, *self.limits["saturation"])
        if "value" in self.limits:
            v = np.clip(v, *self.limits["value"])
        c = np.array(colorsys.hsv_to_rgb(h, s, v))
        if "towards" in self.limits:
            c += (rgb(self.limits["towards"]) - c) * float(self.limits.get("lean", 0.05))
        return to_hex(c)


def of_wearer(body, figure):
    """The style of a character, read off its own file."""
    j = body.file.json
    best, most, flat, total = None, 0, 0, 0
    for n in j["nodes"]:
        if "mesh" not in n or n.get("name", "").startswith(("ink", "eye", "mouth", "teeth", "lash", "brow", "hair", "lid", "tongue")):
            continue
        for p in j["meshes"][n["mesh"]]["primitives"]:
            m = j["materials"][p["material"]] if "material" in p else {}
            tris = body.file.read(p["indices"]).reshape(-1, 3).astype(int)
            v, normal = body.file.read(p["attributes"]["POSITION"]).astype(float), body.file.read(p["attributes"]["NORMAL"]).astype(float)
            up = np.cross(v[tris[:, 1]] - v[tris[:, 0]], v[tris[:, 2]] - v[tris[:, 0]])
            area = np.linalg.norm(up, axis=1)
            up /= np.maximum(area, 1e-12)[:, None]
            flat += float(area[(np.einsum("tkx,tx->tk", normal[tris], up) > 0.995).all(1)].sum())
            total += float(area.sum())
            size = float(area.sum()) * (1.5 if (m.get("extras") or {}).get("tw_outline") else 1)
            if size > most:
                best, most = m, size
    best = best or {}
    e = best.get("extras") or {}
    rough = (best.get("pbrMetallicRoughness") or {}).get("roughnessFactor", 1.0)
    line = dict(outline=float(e.get("tw_outline", 0)) * 1000, ink=e.get("tw_ink", "#2f2030"))
    if e.get("tw_shading") == "toon":
        return Style("toon", rough, e.get("tw_bands", 2), e.get("tw_shade", "#cdb9cc"), said="toon, as its wearer", **line)
    if e.get("tw_shading") == "unlit":
        return Style("flat", rough, said="flat colour, as its wearer", **line)
    if total and flat / total > 0.6 and len(figure.tris) < 12000:
        return Style("facets", 0.85, said="big flat faces, as its wearer", **line)
    if figure.bare or "normalTexture" in best:
        return Style(said="realistic, as its wearer")
    return Style("smooth", rough, said="smooth and plain, as its wearer", **line)


def named(style, sheet, tall):
    """`sheet`: a drawn style's own file. `tall`: how high the head is, in mm: a style's lines are measured in hundredths of it."""
    how = sheet.get("shading") or {}
    kind = "facets" if sheet.get("facets") else {"toon": "toon", "flat": "flat"}.get(how.get("kind"), "smooth")
    palette = sheet.get("palette") or {}
    line = sheet.get("line") or {}
    ink = line.get("colour", "ink")
    style.kind, style.rough = kind, float(how.get("rough", 0.8))
    style.bands, style.shade = int(how.get("bands", 2)), how.get("shade", style.shade)
    style.ink = palette.get(ink, ink if str(ink).startswith("#") else style.ink)
    style.outline = float(line.get("width", 0)) * tall / 100
    style.limits, style.passes = dict(sheet.get("colours") or {}), sheet.get("passes") or []
    if str(style.limits.get("towards", "#")).startswith("#") is False:
        style.limits.pop("towards")
    return style


def drawn(style, found, tall):
    """`found`: what drawn/trace.py read in a drawing: its colours and its line."""
    high = (found["figure"][3] - found["figure"][1]) if found.get("figure") else found["height"]
    style.palette = [p["colour"] for p in found["palette"] if p["area"] > 0.004]
    line = found.get("line")
    if line:
        style.ink = line["colour"]
        style.outline = float(np.clip(line["width"] / high, 0.0008, 0.012)) * tall
    if style.kind in ("realistic", "smooth"):
        style.kind, style.shade = "toon" if line else "smooth", "#cdb9cc"
        style.rough = 0.85
    grain = float(np.clip(found.get("texture", 0) / 40, 0, 0.16))
    style.passes = [{"kind": "brush", "amount": grain, "size": 12}] if grain > 0.02 else []
    style.said += ", coloured and inked like the drawing"
    return style
