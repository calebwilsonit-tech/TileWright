# SPDX-License-Identifier: GPL-3.0-or-later
"""Engine recipes for the Generate panel. Prompts and drawing paths are data only."""
import math
from pathlib import Path
import re
import sys
from types import SimpleNamespace

import bmesh
import bpy
from mathutils import Matrix
from mathutils.kdtree import KDTree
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


def import_body(source):
    # Import first so Blender builds its complete glTF material node group before the face uses its occlusion input.
    meshes = tw_common.load_glb(source)
    if not meshes:
        raise ValueError("The generated body is empty.")
    for obj in meshes:
        obj.data = obj.data.copy() if obj.data.users > 1 else obj.data
        obj.data.transform(obj.matrix_world.copy())
        obj.parent = None
        obj.matrix_world = Matrix.Identity(4)
        for collection in list(obj.users_collection):
            collection.objects.unlink(obj)
    for empty in list(bpy.context.scene.objects):
        bpy.data.objects.remove(empty, do_unlink=True)
    return meshes


def bind_scan(meshes, rig, made):
    """Keep the engine face and animated rig. Transfer the clothing and limb weights onto the generated A-pose."""
    body = [obj for obj in made if min(v.co.z for v in obj.data.vertices) < 1.38 and not obj.data.shape_keys]
    if not body:
        raise ValueError("Cannot find the template body")
    names = list(rig.data.bones.keys())
    tree = KDTree(sum(len(o.data.vertices) for o in body))
    samples = []
    for obj in body:
        for v in obj.data.vertices:
            tree.insert(v.co, len(samples))
            samples.append([(names.index(obj.vertex_groups[g.group].name), g.weight) for g in v.groups])
        bpy.data.objects.remove(obj, do_unlink=True)
    tree.balance()
    low = min(v.co.z for obj in meshes for v in obj.data.vertices)
    height = max(v.co.z for obj in meshes for v in obj.data.vertices) - low
    if height <= 0:
        raise ValueError("The generated body has no height.")
    for obj in meshes:
        bpy.context.scene.collection.objects.link(obj)
        mesh = obj.data
        mesh.transform(Matrix.Scale(1.8 / height, 4) @ Matrix.Translation((0, 0, -low)))
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.bisect_plane(bm, geom=list(bm.verts) + list(bm.edges) + list(bm.faces),
                               plane_co=(0, 0, 1.49), plane_no=(0, 0, 1), clear_outer=True)
        # Turn the cut edge in under the engine neck. Its base is at 1.452 m, centred on y = 8 mm.
        for v in bm.verts:
            if v.co.z > 1.45:
                x, y = v.co.x, v.co.y - 0.008
                blend = min(1.0, (v.co.z - 1.45) / 0.04)
                factor = 1 - blend * (1 - min(1.0, 0.032 / max(math.hypot(x, y), 1e-6)))
                v.co.x, v.co.y = x * factor, 0.008 + y * factor
        bm.to_mesh(mesh)
        bm.free()
        if not len(mesh.vertices):
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        weights = np.zeros((len(mesh.vertices), len(names)))
        for v in mesh.vertices:
            for _, index, distance in tree.find_n(v.co, 6):
                for bone, weight in samples[index]:
                    weights[v.index, bone] += weight / (0.002 + distance) ** 2
            if v.co.z > 1.45:
                blend = min(1.0, (v.co.z - 1.45) / 0.04)
                total = weights[v.index].sum()
                weights[v.index] *= 1 - blend
                weights[v.index, names.index("neck")] += blend * total
        build.bind(obj, rig, SimpleNamespace(names=names), weights)
        obj.name = "Generated body"


def character(job, words, colour, profile):
    style = next((w for w in words if w in looks.LOOKS), "realistic")
    spec = {"style": style, "seed": job.get("seed", 1), "textureSize": 1024}
    if colour:
        spec["outfit"] = {"top": colour}
    if "bald" in words:
        spec["hair"] = {"style": "bald"}
    if job.get("scan"):
        # The generated body and the template must share their reference height and shoulder positions.
        spec.update(style="realistic", faceStyle=style)
    elif profile:
        spec["proportions"] = {"girth": float(np.clip(np.median(profile) * 6, 0.85, 1.18))}
    meshes = import_body(job["scan"]) if job.get("scan") else None
    rig, made, facts, _ = build.build(spec, job["outDir"])
    if meshes:
        bind_scan(meshes, rig, made)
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
    obj = bpy.data.objects.new(job["name"], mesh)
    bpy.context.scene.collection.objects.link(obj)
    material = bpy.data.materials.new("Glaze")
    colour = colour or "#508987"
    material.diffuse_color = [*(np.array(list(bytes.fromhex(colour[1:]))) / 255) ** 2.2, 1]
    material.roughness = 0.28
    mesh.materials.append(material)
    for p in mesh.polygons[:-2]:
        p.use_smooth = True
    bpy.ops.export_scene.gltf(filepath=job["glb"], export_format="GLB")


job = tw_common.job()
tw_common.empty_scene()
(character if job["kind"] == "character" else vessel)(job, *reference(job))
tw_common.write_json(job["report"], tw_common.model_report(job["glb"]))
