# SPDX-License-Identifier: GPL-3.0-or-later
"""Puts a finished Character into Blender: meshes with their face shapes, materials, bones. It knows nothing of how any of them is made."""

import os

import bpy
import numpy as np

from .contract import ARKIT, LOOK


def _picture(folder, name, data, colour):
    h, w = data.shape[:2]
    rgba = np.concatenate([data, np.ones((h, w, 1), np.float32)], axis=2).astype(np.float32)
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = os.path.join(folder, name + (".jpg" if colour else ".png"))
    img.file_format = "JPEG" if colour else "PNG"
    img.save(quality=93) if colour else img.save()
    path = img.filepath_raw
    bpy.data.images.remove(img)
    img = bpy.data.images.load(path)
    img.name = name
    img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    img.pack()
    return img


def _hex(linear):
    c = np.clip(np.asarray(linear, float), 0, 1)
    c = np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)
    return "#" + "".join(f"{round(float(v) * 255):02x}" for v in c)


def _material(name, look, folder):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = not look.two_sided
    tree = m.node_tree
    b = tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*look.colour, 1)
    b.inputs["Roughness"].default_value = look.rough
    b.inputs["Metallic"].default_value = look.metal
    b.inputs["IOR"].default_value = look.ior
    if look.coat:
        b.inputs["Coat Weight"].default_value = look.coat
        b.inputs["Coat Roughness"].default_value = 0.02
    if look.glow:
        b.inputs["Emission Color"].default_value = (*look.colour, 1)
        b.inputs["Emission Strength"].default_value = look.glow
    # What glTF has no words for goes in the material's extras, for renderers that can show it: the engine, and render_model.
    if look.subsurface:
        m["tw_subsurface"] = look.subsurface
    if look.shading == "hair":
        m["tilewrightShading"] = "hair"
    if look.shading == "hair" or (look.shading == "pbr" and look.subsurface):
        m["tw_look"] = LOOK
    if look.shading not in ("pbr", "hair"):
        m["tw_shading"] = look.shading
        if look.shading == "toon":
            m["tw_bands"] = int(look.bands)
            m["tw_shade"] = _hex(look.shade)
    if look.outline:
        m["tw_outline"] = look.outline * 0.001
        m["tw_ink"] = _hex(look.ink)
    pictures = {k: _picture(folder, f"{name.replace(' ', '-')}-{k}", d, k == "colour") for k, d in (look.pictures or {}).items() if d is not None}

    def image(key):
        n = tree.nodes.new("ShaderNodeTexImage")
        n.image = pictures[key]
        return n

    if "colour" in pictures:
        tree.links.new(image("colour").outputs["Color"], b.inputs["Base Color"])
    if "surface" in pictures:
        split = tree.nodes.new("ShaderNodeSeparateColor")
        tree.links.new(image("surface").outputs["Color"], split.inputs["Color"])
        tree.links.new(split.outputs["Green"], b.inputs["Roughness"])
        tree.links.new(split.outputs["Blue"], b.inputs["Metallic"])
        group = bpy.data.node_groups.get("glTF Material Output")
        if group is None:
            group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
            group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        node = tree.nodes.new("ShaderNodeGroup")
        node.node_tree = group
        tree.links.new(split.outputs["Red"], node.inputs["Occlusion"])
    if "normal" in pictures:
        nm = tree.nodes.new("ShaderNodeNormalMap")
        tree.links.new(image("normal").outputs["Color"], nm.inputs["Color"])
        tree.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    return m


def occlusion(verts, faces, normals, reach=26.0, rays=40):
    """How much of the sky each of the first len(normals) vertices sees, 0..1."""
    from mathutils.bvhtree import BVHTree

    tree = BVHTree.FromPolygons(verts.tolist(), faces)
    rng = np.random.default_rng(5)
    a, b = (np.arange(rays) + rng.random(rays)) / rays, rng.random(rays)
    r, turn = np.sqrt(a), 2 * np.pi * b
    local = np.stack([r * np.cos(turn), r * np.sin(turn), np.sqrt(1 - a)], axis=1)
    out = np.ones(len(normals))
    cast = tree.ray_cast
    for i, n in enumerate(normals):
        t = np.cross(n, (0, 1, 0) if abs(n[1]) < 0.9 else (1, 0, 0))
        t /= np.linalg.norm(t) or 1
        start = (verts[i] + n * 0.12).tolist()
        shut = 0.0
        for d in (local @ np.stack([t, np.cross(n, t), n])).tolist():
            hit = cast(start, d, reach)[3]
            if hit is not None:
                shut += 1 - hit / reach
        out[i] = 1 - shut / rays
    return out


class Place:
    """From the character's millimetres (Y up, facing +Z) to Blender's metres (Z up, facing -Y)."""

    def __init__(self, eyes):
        self.eyes = np.asarray(eyes, float)

    def __call__(self, p):
        p = np.asarray(p, float)
        return np.stack([p[..., 0], -p[..., 2], p[..., 1]], axis=-1) * 0.001 + self.eyes

    def way(self, d):
        d = np.asarray(d, float)
        return np.stack([d[..., 0], -d[..., 2], d[..., 1]], axis=-1) * 0.001


def _object(part, place, materials, collection, still):
    me = bpy.data.meshes.new(part.name)
    me.from_pydata(place(part.verts).tolist(), [], part.faces)
    layer = me.uv_layers.new(name="UVMap")
    layer.data.foreach_set("uv", np.concatenate(part.tex).astype(np.float32).ravel())
    me.materials.append(materials[part.material])
    me.shade_flat() if part.flat else me.shade_smooth()
    ob = bpy.data.objects.new(part.name, me)
    collection.objects.link(ob)
    named = [n for n in ARKIT if n in part.shapes and np.abs(part.shapes[n]).max() > still]
    if named:
        ob.shape_key_add(name="Basis", from_mix=False)
        for name in named:
            d = part.shapes[name]
            d = np.where(np.linalg.norm(d, axis=1, keepdims=True) > still, d, 0)
            key = ob.shape_key_add(name=name, from_mix=False)
            key.data.foreach_set("co", (place(part.verts) + place.way(d)).astype(np.float32).ravel())
            key.slider_min, key.slider_max = 0, 1
            key.value = 0  # Blender starts a new key at 1, and a GLB keeps that: every game would open on a face pulling them all
    for bone, w in (part.weights or {"head": np.ones(len(part.verts))}).items():
        if w.max() <= 0.001:
            continue
        g = ob.vertex_groups.new(name=bone)
        level = np.round(w, 3)
        for value in np.unique(level[level > 0.001]):
            g.add(np.nonzero(level == value)[0].tolist(), float(value), "REPLACE")
    return ob


def _bones(place, bones, armature, collection):
    if armature is None:
        data = bpy.data.armatures.new("skeleton")
        armature = bpy.data.objects.new("skeleton", data)
        collection.objects.link(armature)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode="EDIT")
    have = armature.data.edit_bones
    back = np.array(armature.matrix_world.inverted())
    world = lambda p: (back @ np.append(place(np.array(p, float)), 1))[:3]  # noqa: E731
    for name, (head, tail, parent) in bones.items():
        if name in have:
            continue
        bone = have.new(name)
        bone.head, bone.tail = world(head), world(tail)
        if parent and parent in have:
            bone.parent = have[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    return armature


def put(character, folder=None, armature=None, collection=None, eyes_at=None):
    """Make the objects. With an `armature`, the character's head joins that skeleton, using the bones it already has."""
    folder = folder or bpy.app.tempdir
    collection = collection or bpy.context.scene.collection
    centre = character.marks["leftEye"]
    if eyes_at is None:
        eyes_at = (0.0, 0.0, 0.0) if armature else (0.0, character.stand, 0.001 * (centre[1] - character.bottom))
    place = Place(np.asarray(eyes_at, float) - Place((0, 0, 0))((0, centre[1], centre[2])))
    materials = {k: _material(look.name or k, look, folder) for k, look in character.looks.items() if any(p.material == k for p in character.parts)}
    skeleton = _bones(place, character.bones, armature, collection)
    objects = [_object(p, place, materials, collection, character.still) for p in character.parts]
    for ob in objects:
        ob.parent = skeleton
        ob.matrix_parent_inverse = skeleton.matrix_world.inverted()
        ob.modifiers.new("skeleton", "ARMATURE").object = skeleton
    speeds = {}
    if character.motion is not None and armature is None:
        from . import moves

        over = next((o for o, p in zip(objects, character.parts) if (p.names() == "torso").any()), None)
        unders = [o for o, p in zip(objects, character.parts) if o is not over and (p.names() == "limb").any()]
        speeds, moved = moves.animate(skeleton, objects, character.motion, unders=unders, over=over)
        character.checks["wrong"] = character.checks["wrong"] + moved.pop("wrong")
        character.checks.update(moved)
    landmarks = {k: np.round(place(np.asarray(v, float)), 6).tolist() for k, v in character.marks.items()}
    return {"objects": objects, "skeleton": skeleton, "landmarks": landmarks, "triangles": {p.name: p.triangles() for p in character.parts}, "checks": character.checks, "speeds": speeds}
