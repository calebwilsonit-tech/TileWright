# SPDX-License-Identifier: GPL-3.0-or-later
"""Puts the face together as Blender objects: meshes with the 52 shapes, painted materials, and the head's bones.

`make()` stands alone, or joins a character: give it the armature and it uses that skeleton's neck, head, jaw, leftEye and rightEye
bones (adding the ones that are missing) and puts the face where the head bone's eyes are."""

import json
import os
import time

import bpy
import numpy as np

from . import checks, hairs, mesh, parts, shapes, skin
from .maths import smoothstep
from .settings import resolve
from .style import Style

BONES = ("neck", "head", "jaw", "leftEye", "rightEye")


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


def _material(name, pictures=None, colour=(0.5, 0.5, 0.5), rough=0.5, coat=0.0, ior=1.45, two_sided=False, normal=1.0, subsurface=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = not two_sided
    tree = m.node_tree
    b = tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*colour, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = 0
    b.inputs["IOR"].default_value = ior
    if coat:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.02
    if subsurface:
        # glTF has no word for light under skin: the material says so in its extras, for renderers that can show it
        m["tw_subsurface"] = subsurface
    if pictures:
        base, bump, orm = pictures
        def image(img):
            n = tree.nodes.new("ShaderNodeTexImage")
            n.image = img
            return n
        tree.links.new(image(base).outputs["Color"], b.inputs["Base Color"])
        split = tree.nodes.new("ShaderNodeSeparateColor")
        tree.links.new(image(orm).outputs["Color"], split.inputs["Color"])
        tree.links.new(split.outputs["Green"], b.inputs["Roughness"])
        tree.links.new(split.outputs["Blue"], b.inputs["Metallic"])
        group = bpy.data.node_groups.get("glTF Material Output")
        if group is None:
            group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
            group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        node = tree.nodes.new("ShaderNodeGroup")
        node.node_tree = group
        tree.links.new(split.outputs["Red"], node.inputs["Occlusion"])
        nm = tree.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal
        tree.links.new(image(bump).outputs["Color"], nm.inputs["Color"])
        tree.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    return m


def _occlusion(verts, faces, normals, reach=26.0, rays=40):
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
    """From the head's millimetres (Y up, facing +Z) to Blender's metres (Z up, facing -Y)."""

    def __init__(self, eyes):
        self.eyes = np.asarray(eyes, float)

    def __call__(self, p):
        p = np.asarray(p, float)
        return np.stack([p[..., 0], -p[..., 2], p[..., 1]], axis=-1) * 0.001 + self.eyes

    def way(self, d):
        d = np.asarray(d, float)
        return np.stack([d[..., 0], -d[..., 2], d[..., 1]], axis=-1) * 0.001


def _object(part, place, materials, collection, still=0.015):
    me = bpy.data.meshes.new(part.name)
    me.from_pydata(place(part.verts).tolist(), [], part.faces)
    layer = me.uv_layers.new(name="UVMap")
    layer.data.foreach_set("uv", np.concatenate(part.tex).astype(np.float32).ravel())
    me.materials.append(materials[part.material])
    me.shade_smooth()
    ob = bpy.data.objects.new(part.name, me)
    collection.objects.link(ob)
    named = [n for n in shapes.ARKIT if n in part.shapes and np.abs(part.shapes[n]).max() > still]
    if named:
        ob.shape_key_add(name="Basis", from_mix=False)
        for name in named:
            d = part.shapes[name]
            d = np.where(np.linalg.norm(d, axis=1, keepdims=True) > still, d, 0)
            key = ob.shape_key_add(name=name, from_mix=False)
            key.data.foreach_set("co", (place(part.verts) + place.way(d)).astype(np.float32).ravel())
            key.slider_min, key.slider_max = 0, 1
    for bone, w in part.weights.items():
        if w.max() <= 0.001:
            continue
        g = ob.vertex_groups.new(name=bone)
        level = np.round(w, 3)
        for value in np.unique(level[level > 0.001]):
            g.add(np.nonzero(level == value)[0].tolist(), float(value), "REPLACE")
    return ob


def _bones(place, eye, armature, collection, style):
    if armature is None:
        data = bpy.data.armatures.new("skeleton")
        armature = bpy.data.objects.new("skeleton", data)
        collection.objects.link(armature)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode="EDIT")
    have = armature.data.edit_bones
    spots = {
        "neck": (style((0, -186, -92)), style((0, -70, -78)), None),
        "head": (style((0, -70, -78)), style((0, 112, -74)), "neck"),
        "jaw": (style(shapes.JAW_PIVOT), style((0, -112, 6)), "head"),
        "leftEye": (tuple(eye), tuple(eye + (0, 0, 24)), "head"),
        "rightEye": (tuple(eye * (-1, 1, 1)), tuple(eye * (-1, 1, 1) + (0, 0, 24)), "head"),
    }
    back = np.array(armature.matrix_world.inverted())
    world = lambda p: (back @ np.append(place(np.array(p, float)), 1))[:3]  # noqa: E731
    for name in BONES:
        if name in have:
            continue
        head, tail, parent = spots[name]
        bone = have.new(name)
        bone.head, bone.tail = world(head), world(tail)
        if parent and parent in have:
            bone.parent = have[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    return armature


def make(args=None, folder=None, armature=None, collection=None, eyes_at=None):
    """Build the face. `args`: {"style": "realistic", "face": {...}, "skin": {...}, "textureSize": 2048, "seed": 1}: see settings.json.
    Returns the objects, the landmarks and what was measured on the finished head."""
    args = args or {}
    f, look = resolve(args.get("style"), args.get("face"), args.get("skin"))
    size, seed = int(args.get("textureSize", 2048)), int(args.get("seed", 1))
    folder = folder or bpy.app.tempdir
    collection = collection or bpy.context.scene.collection

    clock = [time.time()]

    def lap(what):
        clock.append(time.time())
        print(f"TW: {what}: {clock[-1] - clock[-2]:.1f} s")

    pos, faces, tex, tags, info = mesh.build(f)
    lap("shape")
    moves, jaw = shapes.skin_shapes(pos, faces, tags, info)
    region = info["region"]
    eyes = {s: parts.eyeball(s, info["eye"]) for s in (1, -1)}
    corners = {s: parts.eye_corners(s, info["eye"], info["lids"]) for s in (1, -1)}
    upper, lower, tongue = parts.teeth(True, f["mouthWidth"]), parts.teeth(False, f["mouthWidth"]), parts.tongue()
    shapes.inner_shapes(eyes, corners, upper, lower, tongue, info)

    head = parts.Part("face", pos, faces, tex, "skin")
    head.shapes = moves
    neck = 1 - smoothstep(-150, -100, pos[:, 1] + 0.35 * (pos[:, 2] + 78) * smoothstep(-20, -90, pos[:, 1]) * -1)
    neck = np.clip(neck * (1 - jaw), 0, 1)
    head.weights = {"neck": neck, "jaw": jaw, "head": np.clip(1 - neck - jaw, 0, 1)}
    solid = lambda part, bone: {bone: np.ones(len(part.verts))}  # noqa: E731
    for s, bone in ((1, "leftEye"), (-1, "rightEye")):
        eyes[s].weights, corners[s].weights = solid(eyes[s], bone), solid(corners[s], "head")
    upper.weights, lower.weights, tongue.weights = solid(upper, "head"), solid(lower, "jaw"), solid(tongue, "jaw")
    lap("face shapes")
    lashes = hairs.lashes(pos, faces, tags, moves, info, look) if look["lashLength"] > 0.05 else None
    brows = hairs.brows(hairs.Roots(pos, faces, moves, region == "skin"), info, look) if look["browDensity"] > 0.02 else None
    for part in (lashes, brows):
        if part:
            part.weights = solid(part, "head")
    crop = None
    if look["hairCount"] > 0:
        from .maths import triangles, vertex_normals

        cover = skin.hair_cover(pos) * (region == "skin")
        crop = hairs.crop(pos, faces, moves, vertex_normals(pos, triangles(faces)), cover, look)
        crop.weights = solid(crop, "head")
    eye = parts.join("eyes", [eyes[1], eyes[-1]])
    corner = parts.join("eye corners", [corners[1], corners[-1]])
    mouth = parts.join("mouth", [upper, lower, tongue])

    lap("hairs")
    # --- paint
    from .maths import triangles, vertex_normals

    count = len(pos)
    get = lambda key: np.array([float(t.get(key) or 0) for t in tags])  # noqa: E731
    lip = np.where(region == "lip", smoothstep(-0.05, 0.2, get("t")) * 0.5 + 0.5, np.where((region == "muzzle") & (get("t") > 0.999), 0.5, 0.0))
    ring = get("ring")
    inner = np.where(region == "mouth", smoothstep(0.0, 0.2, get("deep")), np.where(region == "nostril", smoothstep(0.5, 3.0, ring) * 0.9, 0.0))
    everything = np.concatenate([pos, eye.verts])
    ao = _occlusion(everything, faces + [[v + count for v in q] for q in eye.faces], vertex_normals(pos, triangles(faces)))
    lap("occlusion")
    ao = np.where(region == "mouth", np.minimum(ao, 1 - 0.8 * smoothstep(0.2, 0.9, get("deep"))), ao)
    # the closed lips hide each other: open, they are in the light
    ao = np.where(region == "lip", np.maximum(ao, 0.55), ao)
    marks = np.column_stack([ao, lip, get("wet"), np.where(region == "ear", get("pit") * 0.6, 0), inner])
    paint = skin.paint_skin(pos, faces, tex, marks, info, look, size, seed)
    small = max(256, size // 4)
    pictures = {
        "skin": [_picture(folder, f"skin-{n}", d, n == "colour") for n, d in zip(("colour", "normal", "surface"), paint)],
        "eye": [_picture(folder, f"eye-{n}", d, n == "colour") for n, d in zip(("colour", "normal", "surface"), skin.paint_eye(look, small * 2))],
        "mouth": [_picture(folder, f"mouth-{n}", d, n == "colour") for n, d in zip(("colour", "normal", "surface"), skin.paint_mouth(look, small * 2))],
    }
    hair = skin.rgb(look["hairColor"])
    materials = {
        "skin": _material("skin", pictures["skin"], ior=1.40, subsurface=1.0),
        "eye": _material("eye", pictures["eye"], ior=1.376, coat=1.0),
        "mouth": _material("mouth", pictures["mouth"], ior=1.45, coat=0.35, subsurface=0.4),
        "corner": _material("eye corner", colour=(0.62, 0.30, 0.26), rough=0.2, ior=1.4, subsurface=0.6),
        "hair": _material("face hair", colour=tuple(hair * 1.1), rough=0.6, ior=1.5, two_sided=True),
    }

    lap("paint")
    everything_made = [p for p in (head, eye, corner, mouth, brows, lashes, crop) if p]
    # --- the style: everything above was made in one anatomical space, and goes through one map
    style = Style(f, info["eye"])
    for p in everything_made:
        rest = style.ears(p.verts, tags, region) if p is head else p.verts
        if p is eye:
            styled = style.eyeball(rest)
            p.shapes = {n: d * style.eye_scale for n, d in p.shapes.items()}
        else:
            styled = style(rest)
            opening = p.shapes.get("jawOpen")
            p.shapes = {n: style.moved(rest, d, opening if n == "mouthClose" else None) for n, d in p.shapes.items()}
        p.verts = styled
    centre = style.eyeball(info["eye"])
    found = checks.measure(head, {s: (centre * (s, 1, 1), style.eye_scale) for s in (1, -1)}, everything_made, tags, region)
    lap("style and checks")
    if eyes_at is None:
        eyes_at = (0.0, 0.0, 0.0) if armature else (0.0, -0.08, 0.001 * -head.verts[:, 1].min())
    place = Place(np.asarray(eyes_at, float) - Place((0, 0, 0))((0, centre[1], centre[2])))
    skeleton = _bones(place, centre, armature, collection, style)
    skeleton["tw_face"] = json.dumps({"style": args.get("style") or "realistic", "face": f, "skin": look, "seed": seed})
    objects = [_object(p, place, materials, collection) for p in everything_made]
    for ob in objects:
        ob.parent = skeleton
        ob.matrix_parent_inverse = skeleton.matrix_world.inverted()
        ob.modifiers.new("skeleton", "ARMATURE").object = skeleton
    lap("assembly")
    marks_at = {"leftEye": centre, "noseTip": style((0, -37, 43.6)), "mouth": style((0, -71, 27)), "chin": style((0, -119, 10)), "crown": style(info["head"].crown)}
    landmarks = {k: [float(c) for c in place(v)] for k, v in marks_at.items()}
    landmarks["neckRing"] = [[float(c) for c in q] for q in place(head.verts[info["bottom"]])]
    return {"objects": objects, "skeleton": skeleton, "landmarks": landmarks, "triangles": {p.name: p.triangles() for p in everything_made}, "checks": found}
