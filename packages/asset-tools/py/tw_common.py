# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender (bpy is GPL), as a separate program from the engine. Shared by the model, check and render jobs.
"""Loading a GLB into an empty scene and measuring it. Coordinates in reports are glTF's: Y up, metres."""

import json
import sys

import bmesh
import bpy
import mathutils


def job():
    """The job the engine wrote for this run: the JSON file named after "--"."""
    with open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8") as f:
        return json.load(f)


def empty_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def to_gltf(v):
    """Blender is Z up; glTF is Y up."""
    return [round(v[0], 4) + 0.0, round(v[2], 4) + 0.0, round(-v[1], 4) + 0.0]  # + 0.0: no "-0"


def load_glb(path):
    empty_scene()
    bpy.ops.import_scene.gltf(filepath=path, disable_bone_shape=True)
    bpy.context.view_layer.update()
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def picture(path, biggest=2048):
    """A picture file as (height, width, 3) sRGB, row 0 at the top. What is see-through is white; a big one is made smaller."""
    import numpy as np

    img = bpy.data.images.load(path)
    img.colorspace_settings.name = "Non-Color"
    w, h = img.size
    if not w or not h:
        raise SystemExit("That file is not a picture Blender can read.")
    if max(w, h) > biggest:
        s = biggest / max(w, h)
        img.scale(max(1, round(w * s)), max(1, round(h * s)))
        w, h = img.size
    data = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(data)
    bpy.data.images.remove(img)
    data = data.reshape(h, w, 4)[::-1].astype(float)
    return data[..., :3] * data[..., 3:] + (1 - data[..., 3:])


def world_bounds(objects):
    lo = mathutils.Vector((1e9, 1e9, 1e9))
    hi = -lo
    for o in objects:
        for v in o.data.vertices:
            p = o.matrix_world @ v.co
            lo = mathutils.Vector(map(min, lo, p))
            hi = mathutils.Vector(map(max, hi, p))
    return lo, hi


def material_report(mat):
    out = {"name": mat.name, "textures": []}
    if not mat.use_nodes:
        return out
    for node in mat.node_tree.nodes:
        if node.type == "TEX_IMAGE" and node.image:
            out["textures"].append({"name": node.image.name, "size": list(node.image.size)})
        if node.type == "BSDF_PRINCIPLED":
            for key, socket in (("metallic", "Metallic"), ("roughness", "Roughness"), ("alpha", "Alpha"), ("clearcoat", "Coat Weight")):
                s = node.inputs.get(socket)
                if s is not None and not s.is_linked:
                    out[key] = round(s.default_value, 3)
            base = node.inputs.get("Base Color")
            if base is not None and not base.is_linked:
                out["color"] = [round(c, 3) for c in base.default_value[:3]]
    return out


# The vertex and face counts of Blender's untouched primitives: a model made of these is shapes glued together.
PRIMITIVES = {(8, 6): "cube", (8, 12): "cube", (64, 34): "cylinder", (482, 512): "UV sphere", (33, 32): "cone", (42, 80): "ico sphere", (4, 1): "plane"}


def mesh_report(obj):
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    triangles = sum(len(f.verts) - 2 for f in bm.faces)
    # glTF splits vertices where UVs or normals change; weld them again so only real holes count
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    out = {
        "name": obj.name,
        "origin": to_gltf(obj.matrix_world.translation),
        "triangles": triangles,
        "vertices": len(bm.verts),
        "openEdges": sum(1 for e in bm.edges if len(e.link_faces) == 1),
        "nonManifoldEdges": sum(1 for e in bm.edges if len(e.link_faces) > 2),
        "looseEdges": sum(1 for e in bm.edges if not e.link_faces),
        "looseVertices": sum(1 for v in bm.verts if not v.link_edges),
        "degenerateFaces": sum(1 for f in bm.faces if f.calc_area() < 1e-10),
        "uvLayers": len(mesh.uv_layers),
        "materials": [m.name for m in mesh.materials if m],
    }
    shape = PRIMITIVES.get((len(bm.verts), len(bm.faces)))
    if shape:
        out["looksLikePrimitive"] = shape
    bm.free()
    return out


def model_report(path, max_triangles=None):
    meshes = load_glb(path)
    if not meshes:
        return {"objects": [], "materials": [], "totals": {"triangles": 0}, "warnings": ["The file has no meshes."]}
    objects = [mesh_report(o) for o in meshes]
    lo, hi = world_bounds(meshes)
    size = hi - lo
    used = {m.name: m for o in meshes for m in o.data.materials if m}
    totals = {k: sum(o[k] for o in objects) for k in ("triangles", "openEdges", "nonManifoldEdges", "looseEdges", "looseVertices", "degenerateFaces")}
    totals["objects"] = len(objects)
    totals["materials"] = len(used)
    warnings = []
    for o in objects:
        if not o["materials"]:
            warnings.append(f'{o["name"]}: no material.')
        if not o["uvLayers"]:
            warnings.append(f'{o["name"]}: no UVs, so textures cannot be put on it.')
        if o["nonManifoldEdges"]:
            warnings.append(f'{o["name"]}: {o["nonManifoldEdges"]} edges are shared by more than two faces.')
        if o["degenerateFaces"]:
            warnings.append(f'{o["name"]}: {o["degenerateFaces"]} faces have no area.')
    pulled = [o.name for o in meshes if o.data.shape_keys and any(k.value > 0.001 for k in o.data.shape_keys.key_blocks[1:])]
    if pulled:
        warnings.append(f'{", ".join(pulled[:6])}: the file starts with face shapes already pulled. Set every shape key\'s value to 0 before exporting.')
    primitives = [o["name"] for o in objects if "looksLikePrimitive" in o]
    if primitives and len(primitives) * 2 >= len(objects):
        warnings.append("Most objects are untouched primitives (" + ", ".join(primitives[:6]) + "): model real forms instead of gluing shapes together.")
    if max_triangles and totals["triangles"] > max_triangles:
        warnings.append(f'{totals["triangles"]} triangles is over the budget of {max_triangles}.')
    return {
        "objects": objects,
        "materials": [material_report(m) for m in used.values()],
        "totals": totals,
        "size": [round(size.x, 3), round(size.z, 3), round(size.y, 3)],
        "min": to_gltf((lo.x, hi.y, lo.z)),
        "warnings": warnings,
    }


def write_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)
