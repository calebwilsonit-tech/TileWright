# SPDX-License-Identifier: GPL-3.0-or-later
"""The whole character: head, body, clothes, skeleton, skin weights, textures and clips, as Blender objects.

Everything is shaped in millimetres with the floor at the origin, Y up, facing +Z and the character's left at +X, then
turned into Blender's axes (metres, Z up, facing -Y)."""

import bpy
import numpy as np

from . import anim
from . import body as body_maker
from . import cloth
from . import face
from . import faceshapes as fs
from . import geometry as g
from . import scene
from . import skeleton as sk

S = lambda a, b, x: g.smoothstep(a, b, x)  # noqa: E731

OUTFIT = {"jacket": "#4d5440", "shirt": "#aaa69d", "jeans": "#2a3a58", "boots": "#5a3620", "belt": "#332116"}
CLIPS = ("idle", "walk", "run")


def to_blender(points, is_offset=False):
    return np.stack([points[:, 0], -points[:, 2], points[:, 1]], axis=1) * 0.001


def head_weights(skeleton, groups):
    """Bind everything on the head, still in head space: the jaw by how far each point follows it, the neck below."""
    index = skeleton.index
    for name, pieces in groups.items():
        for part in pieces:
            count = len(part.verts)
            if name == "eyes":
                part.weights = skeleton.rigid(part.bone, count)
                continue
            y = part.verts[:, 1]
            jaw = np.clip(getattr(part, "jaw", np.zeros(count)), 0, 1)
            skin = name == "skin"
            neck = S(-80, -160, y) if skin else np.zeros(count)
            upper = S(-170, -212, y) * 0.6 if skin else np.zeros(count)
            rest = (1 - neck) * (1 - upper)
            w = skeleton.weights(count)
            w[:, index["upperChest"]] = upper
            w[:, index["neck"]] = neck * (1 - upper)
            w[:, index["jaw"]] = rest * jaw
            w[:, index["head"]] = rest * (1 - jaw)
            part.weights = w


def body_occlusion(parts, seed):
    verts = np.concatenate([p.verts for p in parts])
    faces, offset = [], 0
    for p in parts:
        faces += [[v + offset for v in f] for f in p.faces]
        offset += len(p.verts)
    value = g.occlusion(verts, faces, 75.0, 28, seed=seed)
    return np.split(value, np.cumsum([len(p.verts) for p in parts])[:-1])


def armature(skeleton):
    data = bpy.data.armatures.new("skeleton")
    obj = bpy.data.objects.new("character", data)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    for name in skeleton.names:
        bone = data.edit_bones.new(name)
        bone.head = to_blender(skeleton.head[name][None])[0]
        bone.tail = to_blender(skeleton.tail[name][None])[0]
        parent = skeleton.parent[name]
        if parent:
            bone.parent = data.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


def bind(obj, rig, skeleton, weights):
    """Vertex groups from a (verts, bones) table, four bones a vertex at most."""
    weights = np.asarray(weights)
    top = np.argsort(-weights, axis=1)[:, :4]
    value = np.take_along_axis(weights, top, axis=1)
    value[value < 0.004] = 0
    value /= np.maximum(value.sum(axis=1, keepdims=True), 1e-9)
    value = np.round(value, 3)
    for bone in np.unique(top[value > 0]):
        group = obj.vertex_groups.new(name=skeleton.names[bone])
        rows, cols = np.nonzero((top == bone) & (value > 0))
        for w in np.unique(value[rows, cols]):
            group.add([int(v) for v in rows[value[rows, cols] == w]], float(w), "REPLACE")
    obj.modifiers.new("skeleton", "ARMATURE").object = rig
    obj.parent = rig


def build(spec, folder, seed=1, size=2048, clips=CLIPS):
    """Make the character in the open Blender scene. Returns (armature, mesh objects, facts about what was made)."""
    spec = dict(spec or {})
    seed = int(seed)
    groups, info = face.build(spec, seed)
    skeleton = sk.Skeleton(spec.get("body"), info["ex"])
    outfit = {**OUTFIT, **spec.get("outfit", {})}
    skin_spec = spec.get("skin", {})

    # the head is painted in its own space, then set on the shoulders
    materials = scene.head_materials(groups, info, spec, folder, size, seed)
    head_weights(skeleton, groups)
    for part in groups["skin"]:
        # the bottom of any head's neck is drawn down inside the collar, so no gap shows at the join
        part.verts[:, 1] -= S(-188, -205, part.verts[:, 1]) * 34
    for pieces in groups.values():
        for part in pieces:
            part.verts = part.verts + skeleton.head_offset

    maker = body_maker.Body(skeleton, seed)
    jacket, shirt, collar, jeans, belt = maker.jacket(), maker.shirt(), maker.collar(), maker.jeans(), maker.belt()
    boots = [maker.boot(side) for side in ("left", "right")]
    laces = [maker.laces(boot, side) for boot, side in zip(boots, ("left", "right"))]
    hands = [maker.hand(side) for side in ("left", "right")]
    everything = [jacket, shirt, collar, jeans, belt, *boots, *laces, *hands]
    ao = dict(zip((p.name for p in everything), body_occlusion(everything, seed)))

    half = max(512, size // 2)

    def cloth_material(name, painted, **options):
        albedo, normal, orm = painted
        return scene.material(
            name,
            cloth.textures.save(folder, f"{name}_albedo", albedo),
            cloth.textures.save(folder, f"{name}_normal", normal, colour=False, quality=94),
            cloth.textures.save(folder, f"{name}_orm", orm, colour=False),
            **options,
        )

    materials["jacket"] = cloth_material("jacket", cloth.jacket(jacket, maker, outfit["jacket"], ao["jacket"], seed, half), double=True)
    materials["shirt"] = cloth_material("shirt", cloth.shirt(shirt, maker, outfit["shirt"], ao["shirt"], seed, half // 2), double=True)
    materials["collar"] = cloth_material("collar", cloth.collar(collar, maker, outfit["jacket"], ao["collar"], seed, half // 4), double=True)
    materials["jeans"] = cloth_material("jeans", cloth.jeans(jeans, maker, outfit["jeans"], ao["jeans"], seed, half), double=True)
    materials["belt"] = cloth_material("belt", cloth.belt(belt, maker, outfit["belt"], ao["belt"], seed, half // 2))
    painted = cloth.boots(boots, laces, maker, outfit["boots"], [ao[p.name] for p in boots + laces], seed, half)
    materials["boots"] = cloth_material("boots", painted, double=True)
    painted = cloth.hands(hands, maker, skin_spec, [ao[p.name] for p in hands], seed, half)
    materials["body_skin"] = cloth_material("body_skin", painted, ior=1.4, shading="skin")

    pieces = {name: parts for name, parts in groups.items()}
    pieces.update({"jacket": [jacket], "shirt": [shirt], "collar": [collar], "jeans": [jeans], "belt": [belt], "boots": boots + laces, "body_skin": hands})

    rig = armature(skeleton)
    objects, triangles = [], {}
    for name, parts in pieces.items():
        part = scene.merge(name, parts) if len(parts) > 1 else parts[0]
        part.name = name
        obj = scene.mesh_object(part, materials[name], to_blender)
        obj.name = name
        if part.morphs:
            names = [n for n in fs.ARKIT if n in part.morphs] if name != "skin" else list(fs.ARKIT)
            scene.add_shapes(obj, part, names, to_blender)
        bind(obj, rig, skeleton, part.weights)
        objects.append(obj)
        triangles[name] = part.triangles()
    anim.add(rig, clips)
    facts = {
        "height": skeleton.height / 1000,
        "triangles": int(sum(triangles.values())),
        "trianglesByMaterial": triangles,
        "bones": len(skeleton.names),
        "blendshapes": sorted({k.name for o in objects if o.data.shape_keys for k in o.data.shape_keys.key_blocks if k.name != "Basis"}),
        "clips": list(clips),
    }
    return rig, objects, facts


def export(path):
    """Write the scene as a GLB that keeps the skeleton, the face shapes and the clips."""
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_apply=False,
        export_yup=True,
        export_skins=True,
        export_influence_nb=4,
        export_morph=True,
        export_morph_normal=True,
        export_animations=True,
        export_animation_mode="NLA_TRACKS",
        export_force_sampling=True,
        export_extras=True,
        export_image_format="AUTO",
    )
