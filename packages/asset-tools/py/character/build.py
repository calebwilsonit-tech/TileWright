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
from . import hair
from . import head
from . import proportions
from . import scene
from . import simplify
from . import skeleton as sk
from . import style
from . import textures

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


def lighten(groups, polygons):
    """The style's share of triangles for everything on the head, keeping each face shape."""
    floors = {"skin": 2600, "eyes": 340, "mouth": 220, "hair": 900, "brows": 80}
    for name, pieces in groups.items():
        for i, part in enumerate(pieces):
            floor = 320 if name == "skin" and i else floors.get(name, 200)
            if name != "lashes":
                simplify.simplify(part, max(floor, int(part.triangles() * polygons)))


def solid_hair_and_brows(groups, info, spec, materials):
    """Swap the strand cards for sculpted shapes in one flat colour."""
    verts, faces = info["verts"], info["faces"]
    hair_spec = spec["hair"]
    colour = hair_spec.get("color", "#2f211a")
    look = textures.LOOK
    rgb = style.paint_over(np.tile(textures.srgb(colour), (1, 1, 1)), 1, look["saturation"])[0, 0]
    colour = "#" + "".join(f"{int(round(float(c) * 255)):02x}" for c in rgb)
    groups.pop("hair", None)
    density = hair.scalp(verts, float(hair_spec.get("recede", 0.0)))
    shell = style.solid_hair(verts, faces, density, hair_spec, 1)
    if shell is not None:
        groups["hair"] = [shell]
        materials["hair"] = scene.material("hair", colour=colour, roughness=0.55, double=True)
    mask = textures.brow_mask(verts, spec["skin"])
    groups["brows"] = [style.solid_brows(verts, faces, mask, info["shapes"])]
    materials["brows"] = scene.material("brows", colour=colour, roughness=0.6, double=True)


def build(spec, folder, seed=1, size=None, clips=CLIPS):
    """Make the character in the open Blender scene. Returns (armature, mesh objects, facts about what was made).

    `spec` is the recipe's only input: a style, body proportions, face and skin settings, hair and outfit."""
    spec = style.resolve(spec)
    seed = int(spec.get("seed", seed))
    render = spec["render"]
    size = int(size or render["textureSize"])
    textures.LOOK.update(detail=float(render["detail"]), saturation=float(render["saturation"]))
    polygons = float(render["polygons"])

    groups, info = face.build(spec, seed)
    base = sk.Skeleton(info["ex"])
    shape = proportions.Proportions(base, spec["proportions"])
    outfit = {**OUTFIT, **spec["outfit"]}

    # the head is painted in its own space, then set on the shoulders
    materials = scene.head_materials(groups, info, spec, folder, size, seed)
    if render["hair"] == "solid":
        solid_hair_and_brows(groups, info, spec, materials)
    if not render["lashes"]:
        groups.pop("lashes", None)
    style.features([p for pieces in groups.values() for p in pieces], spec, info["ex"])
    style.soften(groups["skin"][0], render["smoothing"], info["ex"])
    head_weights(base, groups)
    for part in groups["skin"]:
        # the bottom of any head's neck is drawn down inside the collar, so no gap shows at the join
        part.verts[:, 1] -= S(-188, -205, part.verts[:, 1]) * 34
    if polygons < 1:
        lighten(groups, polygons)
    for pieces in groups.values():
        for part in pieces:
            part.verts = part.verts + base.head_offset

    maker = body_maker.Body(base, seed, polygons)
    jacket, shirt, collar, jeans, belt = maker.jacket(), maker.shirt(), maker.collar(), maker.jeans(), maker.belt()
    boots = [maker.boot(side) for side in ("left", "right")]
    laces = [maker.laces(boot, side) for boot, side in zip(boots, ("left", "right"))] if polygons > 0.2 else []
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
    painted = cloth.hands(hands, maker, spec["skin"], [ao[p.name] for p in hands], seed, half)
    materials["body_skin"] = cloth_material("body_skin", painted, ior=1.4, shading="skin")

    pieces = dict(groups)
    pieces.update({"jacket": [jacket], "shirt": [shirt], "collar": [collar], "jeans": [jeans], "belt": [belt], "boots": boots + laces, "body_skin": hands})

    for parts in pieces.values():
        for part in parts:
            shape.apply(part)  # everything is painted and bound; now it takes the asked proportions
    skeleton = shape.skeleton
    rig = armature(skeleton)
    objects, triangles = [], {}
    for name, parts in pieces.items():
        part = scene.merge(name, parts) if len(parts) > 1 else parts[0]
        part.name = name
        if render["flat"]:
            part.normals = None
        obj = scene.mesh_object(part, materials[name], to_blender)
        obj.name = name
        if render["flat"]:
            obj.data.polygons.foreach_set("use_smooth", np.zeros(len(obj.data.polygons), dtype=bool))
        if part.morphs:
            names = [n for n in fs.ARKIT if n in part.morphs] if name != "skin" else list(fs.ARKIT)
            scene.add_shapes(obj, part, names, to_blender)
        bind(obj, rig, skeleton, part.weights)
        objects.append(obj)
        triangles[name] = part.triangles()

    pace = shape.leg()
    girth = float(shape.settings["girth"])
    reach = np.linalg.norm(skeleton.head["leftHand"] - skeleton.head["leftUpperArm"])
    over = 215 * girth * shape.settings["hipWidth"] * skeleton.height / 1800 - abs(skeleton.head["leftUpperArm"][0])
    flare = max(0.0, float(np.degrees(np.arcsin(np.clip(over / reach, -1, 1)))) - 5)
    anim.add(rig, clips, pace=pace, flare=flare, narrow=min(0.95, 0.72 + max(0.0, girth - 1) * 1.6))
    facts = {
        "style": spec["style"],
        "height": skeleton.height / 1000,
        "triangles": int(sum(triangles.values())),
        "trianglesByMaterial": triangles,
        "bones": len(skeleton.names),
        "blendshapes": sorted({k.name for o in objects if o.data.shape_keys for k in o.data.shape_keys.key_blocks if k.name != "Basis"}),
        "clips": list(clips),
        "walkSpeed": round(1.15 * float(np.sqrt(pace)), 3),
    }
    return rig, objects, facts


def settings_used(spec):
    """Every setting a resolved recipe ran with, filled in, so an editor can show what the model has now."""
    skin = {"tone": "#bd8b72", "lipColor": "#a8655a", "stubble": 0.3, "freckles": 0.15, "moles": 0.7, "redness": 1.0, "browThickness": 1.0}
    hair_defaults = {"style": "short", "color": "#2f211a", "length": 1.0, "volume": 1.0, "recede": 0.0}
    return {
        **spec,
        "eyeColor": spec.get("eyeColor", "#4a3020"),
        "eyeSize": spec.get("eyeSize", 1.0),
        "noseSize": spec.get("noseSize", 1.0),
        "earSize": spec.get("earSize", 1.0),
        "proportions": {**proportions.DEFAULTS, **spec["proportions"]},
        "face": head.face_settings(spec["face"]),
        "skin": {**skin, **spec["skin"]},
        "hair": {**hair_defaults, **spec["hair"]},
        "outfit": {**OUTFIT, **spec["outfit"]},
    }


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
