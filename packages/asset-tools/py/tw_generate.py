# SPDX-License-Identifier: GPL-3.0-or-later
"""Engine recipes for the Generate panel. Prompts and drawing paths are data only."""
import math
from pathlib import Path
import re
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import tw_common
from character import build, looks

COLOURS = {"red": "#b83b37", "blue": "#36589b", "yellow": "#efb649", "green": "#38765a", "gold": "#bb8334",
           "purple": "#784995", "white": "#e2dfdc", "black": "#252632", "pink": "#e68c92", "orange": "#d06630"}


def reference(job):
    words = re.findall("[a-z]+", job.get("prompt", "").lower())
    colour = next((COLOURS[w] for w in words if w in COLOURS), None)
    profile = None
    if job.get("drawing"):
        rgb = tw_common.picture(job["drawing"], 512)
        background = np.median(np.concatenate((rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1])), axis=0)
        mask = np.linalg.norm(rgb - background, axis=2) > 0.12
        y, x = np.where(mask)
        if not len(y):
            raise ValueError("The reference needs a visible subject against the background.")
        colour = "#" + bytes(np.clip(np.median(rgb[mask], axis=0) * 255, 0, 255).astype(np.uint8)).hex()
        profile = []
        for row in np.linspace(y.min(), y.max(), 48).astype(int):
            at = np.where(mask[row])[0]
            profile.append(max(0.01, (np.ptp(at) + 1) / (2 * (np.ptp(y) + 1))) if len(at) else 0.01)
    return words, colour, profile


def character(job, words, colour, profile):
    style = next((w for w in words if w in looks.LOOKS), "realistic")
    spec = {"style": style, "seed": job.get("seed", 1), "textureSize": 1024}
    if colour:
        spec["outfit"] = {"top": colour}
    if "bald" in words:
        spec["hair"] = {"style": "bald"}
    if profile:
        spec["proportions"] = {"girth": float(np.clip(np.median(profile) * 6, 0.85, 1.18))}
    _, _, facts, _ = build.build(spec, job["outDir"])
    if len(facts["blendshapes"]) != 52 or facts["bones"] != 55:
        raise ValueError("Incomplete character rig")
    build.export(job["glb"])


def vessel(job, words, colour, profile):
    """A surface of revolution from the drawing's widths, or a turned profile selected by name."""
    if not profile or words:
        profile = [0.28, 0.29, 0.27, 0.34, 0.39, 0.4, 0.37, 0.3, 0.19, 0.16, 0.16, 0.23, 0.23]
        if "bottle" in words:
            profile = [0.22, 0.24, 0.24, 0.24, 0.24, 0.23, 0.18, 0.09, 0.08, 0.08, 0.1, 0.1]
        elif "pot" in words or "planter" in words:
            profile = [0.32, 0.35, 0.38, 0.41, 0.44, 0.47, 0.52, 0.52]
    height = job.get("height", 1)
    count = 48
    rings = [(r, i / (len(profile) - 1)) for i, r in enumerate(profile)]
    rings += [(max(0.004, r - 0.025), z) for r, z in reversed(rings) if z > 0.05]
    verts = [(height * r * math.cos(a * math.tau / count), height * r * math.sin(a * math.tau / count), height * z)
             for r, z in rings for a in range(count)]
    faces = [(i + a, i + (a + 1) % count, i + count + (a + 1) % count, i + count + a)
             for i in range(0, len(verts) - count, count) for a in range(count)]
    faces += [tuple(reversed(range(count))), tuple(range(len(verts)-count, len(verts)))]
    mesh = bpy.data.meshes.new("Turned profile")
    mesh.from_pydata(verts, [], faces)
    uv = mesh.uv_layers.new(name="UVMap").uv
    for poly in mesh.polygons:
        for loop_idx in poly.loop_indices:
            v = mesh.vertices[mesh.loops[loop_idx].vertex_index].co
            u = (math.atan2(v.y, v.x) / math.tau) % 1.0
            uv[loop_idx].vector = (u, v.z / max(height, 1e-6))
    obj = bpy.data.objects.new(job["name"], mesh)
    bpy.context.scene.collection.objects.link(obj)
    material = bpy.data.materials.new("Glaze")
    material.use_nodes = True
    colour = colour or "#508987"
    linear = [*(np.array(list(bytes.fromhex(colour[1:]))) / 255) ** 2.2, 1]
    bsdf = material.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = linear
    bsdf.inputs["Roughness"].default_value = 0.28
    mesh.materials.append(material)
    for p in mesh.polygons[:-2]:
        p.use_smooth = True
    bpy.ops.export_scene.gltf(filepath=job["glb"], export_format="GLB")


job = tw_common.job()
tw_common.empty_scene()
if job["kind"] == "vegetation":
    import foliage

    foliage.build_procedural_vegetation(job["glb"], job.get("prompt", ""), int(job.get("seed", 1)), job.get("height"))
else:
    (character if job["kind"] == "character" else vessel)(job, *reference(job))
tw_common.write_json(job["report"], tw_common.model_report(job["glb"]))
