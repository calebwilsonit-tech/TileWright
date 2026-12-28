# SPDX-License-Identifier: GPL-3.0-or-later
"""The whole character: a measured head, a body and clothes to its measure, hair, one skeleton, weights and clips.

Bodies are shaped in millimetres with the floor at the origin, Y up, facing +Z and the character's left at +X, then turned
into Blender's axes (metres, Z up, facing -Y). Everything is bound on the base proportions or built directly on the
asked ones, so every style and shape ends up with the same bones, clips and face shape names."""

import json

import bpy
import numpy as np

from face import motion, moves

from . import cloth
from . import fabric
from . import garments
from . import geometry as g
from . import hair
from . import head_join
from . import looks
from . import proportions
from . import scene
from . import skeleton as sk
from . import textures

CLIPS = ("idle", "walk", "run")


def to_blender(points, is_offset=False):
    return np.stack([points[:, 0], -points[:, 2], points[:, 1]], axis=1) * 0.001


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


def dress(maker, outfit, skin, folder, size, seed):
    """The clothes, the hands and whatever else shows below the neck, painted. Returns [(part, material)]."""
    sets, half = [], max(512, size // 2)  # (name, parts, how to paint them, texture size, material options)

    def add(name, parts, painter, pixels, **options):
        sets.append((name, parts, painter, pixels, {"double": True, **options}))

    def fabric_set(name, parts, colour, kind, pixels, along=None, worn=None):
        add(name, parts, lambda ao: fabric.paint(parts, ao, outfit[colour], kind, seed, pixels, outfit["worn"] if worn is None else worn, along), pixels)

    both, wear, feet = ("left", "right"), outfit["wear"], outfit["feet"]
    flesh = [maker.hand(side) for side in both]
    boot_top = maker.boot_top(outfit["bootTop"]) if feet == "soft" else 0.0
    ends = 1.0  # how far down the leg cloth goes
    if wear == "jacket":
        jacket, shirt, collar = maker.jacket(), maker.shirt(), maker.collar()
        jeans, belt = maker.jeans(tucked=boot_top), maker.belt()
        add("jacket", [jacket], lambda ao: cloth.jacket(jacket, maker, outfit["top"], ao[0], seed, half), half)
        add("shirt", [shirt], lambda ao: cloth.shirt(shirt, maker, outfit["under"], ao[0], seed, half // 2), half // 2)
        add("collar", [collar], lambda ao: cloth.collar(collar, maker, outfit["top"], ao[0], seed, half // 4), half // 4)
        add("jeans", [jeans], lambda ao: cloth.jeans(jeans, maker, outfit["trousers"], ao[0], seed, half), half)
        add("belt", [belt], lambda ao: cloth.belt(belt, maker, outfit["belt"], ao[0], seed, half // 2), half // 2)
    else:
        suit = wear == "suit"
        reach = 1.0 if suit else outfit["sleeves"]
        ends = 1.0 if suit else outfit["legs"]
        # where a hand joins its arm there is always something round the wrist, and a long sleeve ends inside it
        cuffs = "suit" if suit else "wraps" if outfit["cuffs"] == "none" and reach < 0.9 else outfit["cuffs"]
        start = {"none": 1.0, "suit": 0.9, "wraps": 0.7, "leather": 0.68}[cuffs]
        reach = min(reach, start + 0.06)
        if suit:
            top = maker.top("suit", sleeves=reach, hem=-0.12, ease=4.0, flare=0.0, belted=False, folds=0.18)
            legs = maker.trousers(1.0, 5.0, 0.0, 0.0, boot_top, folds=0.25)
        else:
            top = maker.top("tunic", sleeves=reach, hem=outfit["hem"], flare=outfit["flare"], ragged=outfit["ragged"])
            legs = maker.trousers(ends, 8.0, outfit["loose"], outfit["ragged"] if feet == "bare" else 0.0, boot_top)
        kind = "suit" if suit else outfit["fabric"]
        fabric_set("top", [top], "top", kind, half)
        fabric_set("trousers", [legs], "trousers", "suit" if suit else "cloth", half)
        fabric_set("cowl", [maker.cowl(0.62 if suit else 1.0, smooth=suit)], "under", "suit" if suit else "cloth", half // 2)
        belt = maker.strap(wide=26.0 if suit else outfit["beltWidth"], buckle=not suit)
        add("belt", [belt], lambda ao: fabric.strap(belt, ao[0], outfit["belt"], seed, half // 2), half // 2)
        if cuffs != "none":
            bands = [maker.sleeve("cuff", side, start, 1.02, 5.0 if cuffs == "wraps" else 8.0) for side in both]
            along = [maker.arm_coords(p.verts, side)[0] for p, side in zip(bands, both)]
            fabric_set("cuffs", bands, "under" if suit else "boots", cuffs, half // 2, along)
        if reach < start:
            flesh += [maker.bare_arm(side, reach) for side in both]
    if feet == "laced":
        boots = [maker.boot(side) for side in both]
        laces = [maker.laces(boot, side) for boot, side in zip(boots, both)]
        add("boots", boots + laces, lambda ao: cloth.boots(boots, laces, maker, outfit["boots"], ao, seed, half), half)
    elif feet == "soft":
        boots = [maker.soft_boot(side, outfit["bootTop"]) for side in both]
        fabric_set("boots", boots, "boots", "leather", half)
        if ends * 775 < 880 - boot_top - 30:
            flesh += [maker.bare_foot(side, max(ends - 0.08, 0.0)) for side in both]
    else:
        flesh += [maker.bare_foot(side, max(ends * 0.92 - 0.1, 0.0)) for side in both]
    hands, bare = flesh[:2], flesh[2:]
    add("hands", hands, lambda ao: cloth.hands(hands, maker, skin, ao, seed, half), half, ior=1.4, shading="skin")
    if bare:
        add("body_skin", bare, lambda ao: fabric.skin(bare, ao, skin, seed, half, maker.flesh.how["knots"]), half, ior=1.4, shading="skin")

    everything = [p for _, parts, *_ in sets for p in parts]
    verts = np.concatenate([p.verts for p in everything])
    faces, offset = [], 0
    for p in everything:
        faces += [[v + offset for v in f] for f in p.faces]
        offset += len(p.verts)
    shade = iter(np.split(g.occlusion(verts, faces, 75.0, 28, seed=seed), np.cumsum([len(p.verts) for p in everything])[:-1]))
    out = []
    for name, parts, painter, _, options in sets:
        albedo, normal, orm = painter([next(shade) for _ in parts])
        made = scene.material(name, textures.save(folder, f"{name}_albedo", albedo), textures.save(folder, f"{name}_normal", normal, colour=False, quality=94),
                              textures.save(folder, f"{name}_orm", orm, colour=False), **options)
        out += [(p, made) for p in parts]
    return out


def make_hair(spec, worn, facts, seed, folder):
    """The hair asked for, in body millimetres and bound to the head, with its material; or None."""
    settings = spec["hair"]
    style = settings["style"]
    if style in ("bald", "crop"):
        return None  # the face recipe's own cropped hair, or none
    face = worn["face"]
    origin = facts["eyes"] * (1, 1, 0) + (0, 0, facts["ring"][:, 2].mean() + 96)
    verts = face.verts - origin
    faces = [[f[0], f[i], f[i + 1]] for f in face.faces for i in range(1, len(f) - 1)]
    density = facts["scalp"]
    inland = density.copy()
    pairs = np.array([(f[i], f[(i + 1) % 3]) for f in faces for i in range(3)])
    pairs = np.concatenate([pairs, pairs[:, ::-1]])
    for _ in range(8):
        total = np.zeros(len(inland))
        np.add.at(total, pairs[:, 0], inland[pairs[:, 1]])
        inland = total / np.maximum(np.bincount(pairs[:, 0], minlength=len(inland)), 1)
    part = hair.build(verts, faces, settings, seed, density, inland)
    if part is None:
        return None
    part.verts = part.verts + origin
    part.name = "hair"
    atlas, bump = textures.strand_atlas(1024, settings["color"], seed)
    return part, scene.material("hair", textures.save(folder, "hair_cards", atlas, kind="png"), textures.save(folder, "hair_bump", bump, colour=False),
                                roughness=0.58, alpha=0.32, double=True, ior=1.55, shading="hair")


def build(spec, folder, seed=1, size=None, clips=CLIPS):
    """Make the character in the open Blender scene. Returns (armature, mesh objects, facts about what was made, every setting as used).

    `spec` is the recipe's only input: style, proportions, physique, face, skin, hair, outfit and motion."""
    spec = looks.resolve(spec)
    seed = int(spec.get("seed", seed))
    size = int(size or spec.get("textureSize") or 2048)

    # --- the head
    hair_asked, skin_asked = spec["hair"], dict(spec["skin"])
    hair_asked.setdefault("style", "crop")
    if hair_asked["style"] == "bald":
        skin_asked.update(hairCount=0, scalp=0)
    elif hair_asked["style"] != "crop":  # the head's own close crop lies under it, so a parting shows roots and not a bald line
        skin_asked = {"hairCount": 6000, "hairLength": 9, **skin_asked}
    if "color" in hair_asked:
        skin_asked["hairColor"] = hair_asked["color"]
    head = spec.get("faceStyle") or spec["style"]
    base = sk.Skeleton()
    worn, joints, facts = head_join.wear({"style": head, "face": spec["face"], "skin": skin_asked, "textureSize": size, "seed": seed}, folder, base.names)
    base.fit_head(joints, facts["crown"])
    hair_asked.setdefault("color", facts["skin"]["hairColor"])
    pieces = [(part, part.material) for part in worn.values()]
    made_hair = make_hair(spec, worn, facts, seed, folder)
    if made_hair:
        made_hair[0].weights = base.rigid("head", len(made_hair[0].verts))
        pieces.append(made_hair)

    # --- the body, made on the base skeleton and then carried to the asked proportions with everything else
    maker = garments.Wardrobe(base, spec["physique"], seed)
    maker.neck = float(np.ptp(facts["ring"][:, 0]) / 2)
    pieces += dress(maker, spec["outfit"], facts["skin"], folder, size, seed)
    shape = proportions.Proportions(base, spec["proportions"])
    skeleton = shape.skeleton
    for part, _ in pieces:
        shape.apply(part)

    # --- Blender objects: one mesh to a material
    rig = armature(skeleton)
    groups = {}
    for part, material in pieces:
        groups.setdefault(material.name, (material, []))[1].append(part)
    objects, triangles = {}, {}
    for name, (material, parts) in groups.items():
        part = scene.merge(name, parts) if len(parts) > 1 else parts[0]
        label = parts[0].name if len(parts) == 1 else name
        part.name = label
        obj = scene.mesh_object(part, material, to_blender)
        obj.name = label
        if part.morphs:
            scene.add_shapes(obj, part, list(part.morphs), to_blender)
        bind(obj, rig, skeleton, part.weights)
        objects[name if name in ("top", "trousers", "jacket", "jeans", "body_skin") else label] = obj
        triangles[label] = part.triangles()

    # --- its clips, for its own legs and its own width
    girth = float(shape.settings["girth"])
    reach = np.linalg.norm(skeleton.head["leftHand"] - skeleton.head["leftUpperArm"])
    stout = maker.flesh.how["belly"] * 40 + max(0.0, maker.flesh.how["chest"] - 1) * 120 + max(0.0, maker.flesh.how["muscle"] - 1) * 22
    over = (215 + stout) * girth * shape.settings["hipWidth"] * skeleton.height / 1800 - abs(skeleton.head["leftUpperArm"][0])
    flare = max(0.0, float(np.degrees(np.arcsin(np.clip(over / reach, -1, 1)))) - 5)
    style = {"flare": flare, "narrow": min(0.95, 0.72 + max(0.0, girth - 1) * 1.6), **spec["motion"]}
    speeds = motion.add(rig, style, clips)
    rig["tw_speeds"] = json.dumps(speeds)
    made = list(objects.values())
    legs = objects.get("trousers") or objects.get("jeans")
    checks = list(facts["checks"])
    moved = moves.check(rig, made, speeds, unders=[objects["body_skin"]] if "body_skin" in objects else [], over=legs) if "walk" in clips else {"wrong": []}
    checks += moved.pop("wrong")
    facts_out = {
        "style": spec["style"],
        "faceStyle": head,
        "height": skeleton.height / 1000,
        "triangles": int(sum(triangles.values())),
        "trianglesByMesh": triangles,
        "bones": len(skeleton.names),
        "blendshapes": sorted({k.name for o in made if o.data.shape_keys for k in o.data.shape_keys.key_blocks if k.name != "Basis"}),
        "clips": list(clips),
        "speeds": speeds,
        **moved,
        "wrong": checks,
    }
    settings = {**spec, "seed": seed, "textureSize": size, "faceStyle": head, "proportions": {**proportions.DEFAULTS, **spec["proportions"]},
                "physique": maker.flesh.how, "face": facts["face"], "skin": facts["skin"], "motion": {**motion.STYLE, **spec["motion"]}}
    return rig, made, facts_out, settings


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
        export_cameras=False,
        export_lights=False,
    )
