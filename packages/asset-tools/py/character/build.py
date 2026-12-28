# SPDX-License-Identifier: GPL-3.0-or-later
"""The whole character: a worn head, a body in the chosen style, hair, one skeleton, weights and clips.

Bodies are shaped in millimetres with the floor at the origin, Y up, facing +Z and the character's left at +X, then turned
into Blender's axes (metres, Z up, facing -Y). Everything is bound on the base proportions or built directly on the
asked ones, so every style and shape ends up with the same bones, clips and face shape names."""

import bpy
import numpy as np

from . import anim
from . import body as body_maker
from . import cloth
from . import geometry as g
from . import hair
from . import head_join
from . import loft
from . import looks
from . import proportions
from . import scene
from . import simplify
from . import skeleton as sk
from . import textures

CLIPS = ("idle", "walk", "run")
NO_OUTLINE = ("eyes", "eye corners", "mouth", "brows", "lashes")


def to_blender(points, is_offset=False):
    return np.stack([points[:, 0], -points[:, 2], points[:, 1]], axis=1) * 0.001


def flat_material(name, roughness, coat=0.0, shading=None, colour=None):
    """A material that takes its colour from the vertices (or one flat `colour`)."""
    mat = scene.material(name, roughness=roughness, coat=coat, double=False, shading=shading, colour=colour)
    if colour is None:
        tree = mat.node_tree
        node = tree.nodes.new("ShaderNodeVertexColor")
        node.layer_name = "Col"
        tree.links.new(node.outputs["Color"], tree.nodes["Principled BSDF"].inputs["Base Color"])
    return mat


def set_colours(obj, corners):
    linear = np.where(corners <= 0.04045, corners / 12.92, ((corners + 0.055) / 1.055) ** 2.4)
    data = np.ones((len(linear), 4), np.float32)
    data[:, :3] = linear
    attribute = obj.data.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
    attribute.data.foreach_set("color", data.ravel())


def facet_colours(part):
    """One colour for every face, read from the part's own painted texture, so a faceted style carries flat tones and
    no skin detail. Returns a colour a corner, or None for a part that needs its texture (cut-outs, or none at all)."""
    tree = part.material.node_tree
    shader = tree.nodes["Principled BSDF"]
    links = shader.inputs["Base Color"].links
    if shader.inputs["Alpha"].links or not links or links[0].from_node.type != "TEX_IMAGE":
        return None
    image = links[0].from_node.image
    width, height = image.size
    pixels = np.empty(width * height * 4, np.float32)
    image.pixels.foreach_get(pixels)
    pixels = pixels.reshape(height, width, 4)
    corners = []
    for face, uvs in zip(part.faces, part.uvs):
        # the middle and three points towards the corners, so one dark speck does not colour a whole facet
        middle = uvs.mean(axis=0)
        spots = np.concatenate([middle[None], (uvs + middle) / 2])
        x = np.clip((spots[:, 0] % 1) * width, 0, width - 1).astype(int)
        y = np.clip((spots[:, 1] % 1) * height, 0, height - 1).astype(int)
        corners.append(np.tile(np.median(pixels[y, x, :3], axis=0), (len(face), 1)))
    return np.concatenate(corners)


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


def add_outline(obj, rig, thickness, material):
    """An ink line: the same mesh a little larger and inside out, so only its far side shows round the edges. It carries
    the same weights and face shapes."""
    shell = obj.copy()
    shell.data = obj.data.copy()
    shell.name = f"{obj.name} outline"
    bpy.context.scene.collection.objects.link(shell)
    mesh = shell.data
    count = len(mesh.vertices)
    normals = np.empty(count * 3, np.float32)
    mesh.vertex_normals.foreach_get("vector", normals)
    for block in mesh.shape_keys.key_blocks if mesh.shape_keys else [None]:
        data = block.data if block else mesh.vertices
        co = np.empty(count * 3, np.float32)
        data.foreach_get("co", co)
        data.foreach_set("co", co + normals * thickness * 0.001)
    if mesh.shape_keys:
        mesh.vertices.foreach_set("co", _basis(mesh))
    mesh.flip_normals()
    mesh.materials.clear()
    mesh.materials.append(material)
    while mesh.color_attributes:
        mesh.color_attributes.remove(mesh.color_attributes[0])
    shell.parent = rig
    return shell


def _basis(mesh):
    co = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.shape_keys.key_blocks[0].data.foreach_get("co", co)
    return co


def sculpted_body(skeleton, outfit, skin, folder, size, seed):
    """The realistic clothes and hands, painted. Returns [(part, material)]."""
    maker = body_maker.Body(skeleton, seed)
    jacket, shirt, collar, jeans, belt = maker.jacket(), maker.shirt(), maker.collar(), maker.jeans(), maker.belt()
    boots = [maker.boot(side) for side in ("left", "right")]
    laces = [maker.laces(boot, side) for boot, side in zip(boots, ("left", "right"))]
    hands = [maker.hand(side) for side in ("left", "right")]
    everything = [jacket, shirt, collar, jeans, belt, *boots, *laces, *hands]
    verts = np.concatenate([p.verts for p in everything])
    faces, offset = [], 0
    for p in everything:
        faces += [[v + offset for v in f] for f in p.faces]
        offset += len(p.verts)
    value = g.occlusion(verts, faces, 75.0, 28, seed=seed)
    ao = dict(zip((p.name for p in everything), np.split(value, np.cumsum([len(p.verts) for p in everything])[:-1])))
    half = max(512, size // 2)

    def material(name, painted, **options):
        albedo, normal, orm = painted
        return scene.material(
            name,
            textures.save(folder, f"{name}_albedo", albedo),
            textures.save(folder, f"{name}_normal", normal, colour=False, quality=94),
            textures.save(folder, f"{name}_orm", orm, colour=False),
            **options,
        )

    out = [
        (jacket, material("jacket", cloth.jacket(jacket, maker, outfit["top"], ao["jacket"], seed, half), double=True)),
        (shirt, material("shirt", cloth.shirt(shirt, maker, outfit["under"], ao["shirt"], seed, half // 2), double=True)),
        (collar, material("collar", cloth.collar(collar, maker, outfit["top"], ao["collar"], seed, half // 4), double=True)),
        (jeans, material("jeans", cloth.jeans(jeans, maker, outfit["trousers"], ao["jeans"], seed, half), double=True)),
        (belt, material("belt", cloth.belt(belt, maker, outfit["belt"], ao["belt"], seed, half // 2))),
    ]
    boot = material("boots", cloth.boots(boots, laces, maker, outfit["boots"], [ao[p.name] for p in boots + laces], seed, half), double=True)
    flesh = material("body_skin", cloth.hands(hands, maker, skin, [ao[p.name] for p in hands], seed, half), ior=1.4, shading="skin")
    return out + [(p, boot) for p in boots + laces] + [(p, flesh) for p in hands]


def make_hair(spec, look, worn, facts, seed, folder):
    """The hair asked for, in body millimetres and bound to the head, with its material; or None."""
    settings = spec["hair"]
    style = settings["style"]
    if style in ("bald", "none") or (style == "crop" and look["hair"] == "cards"):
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
    if look["hair"] == "cards":
        part = hair.build(verts, faces, settings, seed, density, inland)
    else:
        part = hair.solid(verts, face.faces, density, settings, seed)
    if part is None:
        return None
    part.verts = part.verts + origin
    part.name = "hair"
    colour = settings["color"]
    if look["hair"] == "cards":
        atlas, bump = textures.strand_atlas(1024, colour, seed)
        material = scene.material("hair", textures.save(folder, "hair_cards", atlas, kind="png"), textures.save(folder, "hair_bump", bump, colour=False),
                                  roughness=0.58, alpha=0.32, double=True, ior=1.55, shading="hair")
    else:
        material = scene.material("hair", colour=colour, roughness=max(0.45, look["surface"]["roughness"] - 0.1), double=True, shading=look["surface"]["shading"])
    return part, material


def build(spec, folder, seed=1, size=None, clips=CLIPS):
    """Make the character in the open Blender scene. Returns (armature, mesh objects, facts about what was made).

    `spec` is the recipe's only input: style, proportions, face, skin, hair and outfit."""
    spec, look = looks.resolve(spec)
    seed = int(spec.get("seed", seed))
    size = int(size or spec.get("textureSize") or (2048 if look["body"] == "sculpted" else 256 if look["surface"]["flat"] else 1024))
    surface = look.get("surface", {"flat": False, "outline": 0.0, "shading": None})
    facets = look.get("facets")

    # --- the head
    skin_asked = dict(spec["skin"])
    hair_asked = spec["hair"]
    hair_asked.setdefault("style", look.get("hairStyle") or ("crop" if look["hair"] == "cards" else "short" if look["hair"] == "solid" else "none"))
    own_crop = hair_asked["style"] == "crop" and look["hair"] == "cards"
    skin_asked["hairCount"] = int(skin_asked.get("hairCount", 8000)) if own_crop else 0
    if "color" in hair_asked:
        skin_asked["hairColor"] = hair_asked["color"]
    if facets:  # few thick strands, or they would outweigh the whole body
        skin_asked.update({"lashLength": 0.0, "browDensity": 0.12, "hairWidth": 4.0})
    face_style = spec.get("faceStyle") or look["face"]
    base = sk.Skeleton()
    worn, joints, facts = head_join.wear({"style": face_style, "face": spec["face"], "skin": skin_asked, "textureSize": size, "seed": seed}, folder, base.names)
    base.fit_head(joints, facts["crown"])
    hair_asked.setdefault("color", facts["skin"]["hairColor"])
    made_hair = None if look["hair"] == "none" else make_hair(spec, look, worn, facts, seed, folder)
    if made_hair:
        made_hair[0].weights = base.rigid("head", len(made_hair[0].verts))
    if facets:
        for name, part in worn.items():
            simplify.simplify(part, max(60, int(part.triangles() * facets)) if name in ("face", "eyes", "mouth") else part.triangles())
        worn.pop("eye corners", None)

    shape = proportions.Proportions(base, spec["proportions"])
    skeleton = shape.skeleton

    # --- every part, on the asked proportions
    pieces = []  # (part, material, corner colours or None)
    for name, part in worn.items():
        shape.apply(part)
        corners = facet_colours(part) if surface["flat"] and name in ("face", "mouth") else None
        if corners is None:
            if surface["shading"] and part.material.name.startswith("skin"):
                part.material["tilewrightShading"] = surface["shading"]
            pieces.append((part, part.material, None))
        else:
            pieces.append((part, flat_material(f"head_{name}", surface["roughness"], surface["coat"], surface["shading"]), corners))
    if made_hair:
        shape.apply(made_hair[0])
        pieces.append((made_hair[0], made_hair[1], None))

    skin_tone = facts["skin"]["tone"]
    if look["body"] == "sculpted":
        for part, material in sculpted_body(base, spec["outfit"], {**facts["skin"]}, folder, size, seed):
            shape.apply(part)
            pieces.append((part, material, None))
    else:
        ring = np.concatenate([facts["ring"]])
        weights = base.rigid("neck", len(ring))
        neck = g.Part("ring", ring, [], [])
        neck.weights = weights
        shape.apply(neck)
        lo, hi = neck.verts.min(axis=0), neck.verts.max(axis=0)
        maker = loft.Lofter(skeleton, look, ((hi[0] - lo[0]) / 2, (hi[2] - lo[2]) / 2, (lo + hi) / 2), seed, float(shape.settings["girth"]))
        colours = {**spec["outfit"], "skin": skin_tone, "sole": "#1d1712"}
        materials = {}
        for part in maker.build():
            key = "skin" if part.name == "skin" else "cloth"
            if key not in materials:
                materials[key] = flat_material(f"body_{key}", surface["roughness"], surface["coat"], surface["shading"])
            corners = loft.paint(part, skeleton.height, surface, colours[part.name], seed)
            part.name = f"body_{part.name}"
            pieces.append((part, materials[key], corners))

    # --- Blender objects: one mesh to a material
    rig = armature(skeleton)
    groups = {}
    for part, material, corners in pieces:
        groups.setdefault(material.name, (material, []))[1].append((part, corners))
    objects, triangles = [], {}
    for name, (material, members) in groups.items():
        parts = [p for p, _ in members]
        part = scene.merge(name, parts) if len(parts) > 1 else parts[0]
        label = parts[0].name if len(parts) == 1 else name
        part.name = label
        obj = scene.mesh_object(part, material, to_blender)
        obj.name = label
        if members[0][1] is not None:
            set_colours(obj, np.concatenate([c for _, c in members]))
        if surface["flat"]:
            obj.data.polygons.foreach_set("use_smooth", np.zeros(len(obj.data.polygons), dtype=bool))
        if part.morphs:
            scene.add_shapes(obj, part, list(part.morphs), to_blender)
        bind(obj, rig, skeleton, part.weights)
        objects.append(obj)
        triangles[label] = part.triangles()
    if surface["outline"]:
        ink = scene.material("outline", colour="#000000", roughness=1.0, shading="outline")
        for obj in list(objects):
            if not obj.name.startswith(NO_OUTLINE):
                objects.append(add_outline(obj, rig, surface["outline"] * skeleton.height / 1300, ink))
                triangles[objects[-1].name] = triangles[obj.name]

    pace = shape.leg()
    girth = float(shape.settings["girth"])
    reach = np.linalg.norm(skeleton.head["leftHand"] - skeleton.head["leftUpperArm"])
    over = 215 * girth * shape.settings["hipWidth"] * skeleton.height / 1800 - abs(skeleton.head["leftUpperArm"][0])
    flare = max(0.0, float(np.degrees(np.arcsin(np.clip(over / reach, -1, 1)))) - 5)
    anim.add(rig, clips, pace=pace, flare=flare, narrow=min(0.95, 0.72 + max(0.0, girth - 1) * 1.6), stoop=float(look.get("stoop", 0.0)))
    facts_out = {
        "style": spec["style"],
        "faceStyle": face_style,
        "height": skeleton.height / 1000,
        "triangles": int(sum(triangles.values())),
        "trianglesByMesh": triangles,
        "bones": len(skeleton.names),
        "blendshapes": sorted({k.name for o in objects if o.data.shape_keys for k in o.data.shape_keys.key_blocks if k.name != "Basis"}),
        "clips": list(clips),
        "walkSpeed": round(1.15 * float(np.sqrt(pace)), 3),
        "faceChecks": facts["checks"],
    }
    settings = {**spec, "seed": seed, "textureSize": size, "faceStyle": face_style, "proportions": {**proportions.DEFAULTS, **spec["proportions"]},
                "face": facts["face"], "skin": facts["skin"]}
    return rig, objects, facts_out, settings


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
