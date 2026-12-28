# SPDX-License-Identifier: GPL-3.0-or-later
"""Turning the recipe's meshes and textures into Blender objects and materials, ready to render or export."""

import bpy
import numpy as np

from . import geometry as g
from . import textures


def _socket(node, name):
    return node.inputs[name] if name in node.inputs else None


def material(name, base=None, normal=None, orm=None, roughness=0.5, colour=None, alpha=None, coat=0.0, ior=1.45, double=False, normal_strength=1.0, shading=None):
    """A glTF-shaped material. `alpha` is "blend", a cut-off number, or None for opaque."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = not double
    tree = mat.node_tree
    bsdf = tree.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["IOR"].default_value = ior
    if coat:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.03
    if colour:
        bsdf.inputs["Base Color"].default_value = (*textures.linear(colour), 1)

    def image(img, label):
        node = tree.nodes.new("ShaderNodeTexImage")
        node.image = img
        node.label = label
        return node

    if base is not None:
        node = image(base, "base")
        tree.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha == "blend":
            tree.links.new(node.outputs["Alpha"], bsdf.inputs["Alpha"])
        elif alpha is not None:
            cut = tree.nodes.new("ShaderNodeMath")
            cut.operation = "GREATER_THAN"
            cut.inputs[1].default_value = float(alpha)
            tree.links.new(node.outputs["Alpha"], cut.inputs[0])
            tree.links.new(cut.outputs[0], bsdf.inputs["Alpha"])
    if normal is not None:
        node = image(normal, "normal")
        bump = tree.nodes.new("ShaderNodeNormalMap")
        bump.inputs["Strength"].default_value = normal_strength
        tree.links.new(node.outputs["Color"], bump.inputs["Color"])
        tree.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    if orm is not None:
        node = image(orm, "orm")
        split = tree.nodes.new("ShaderNodeSeparateColor")
        tree.links.new(node.outputs["Color"], split.inputs["Color"])
        tree.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
        tree.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
        group = bpy.data.node_groups.get("glTF Material Output")
        if group is None:
            group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
            group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        out = tree.nodes.new("ShaderNodeGroup")
        out.node_tree = group
        tree.links.new(split.outputs["Red"], out.inputs["Occlusion"])
    if shading:
        mat["tilewrightShading"] = shading
    if alpha is not None:
        mat.surface_render_method = "BLENDED" if alpha == "blend" else "DITHERED"
    return mat


def mesh_object(part, mat, convert):
    """A Blender object for a part. `convert(points, is_offset)` maps the part's space into Blender's."""
    mesh = bpy.data.meshes.new(part.name)
    mesh.from_pydata([tuple(v) for v in convert(part.verts, False)], [], [list(map(int, f)) for f in part.faces])
    layer = mesh.uv_layers.new(name="UVMap")
    flat = np.concatenate(part.uvs).astype(np.float32).ravel()
    layer.uv.foreach_set("vector", flat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.materials.append(mat)
    normals = part.normals if part.normals is not None else None
    if normals is not None:
        turned = convert(normals, True)
        turned /= np.maximum(np.linalg.norm(turned, axis=1, keepdims=True), 1e-9)
        mesh.normals_split_custom_set_from_vertices([tuple(n) for n in turned])
    obj = bpy.data.objects.new(part.name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def add_shapes(obj, part, names, convert):
    """Shape keys for every name in `names` (zero where the part does not move), so merged meshes agree."""
    basis = obj.shape_key_add(name="Basis", from_mix=False)
    rest = convert(part.verts, False)
    for name in names:
        key = obj.shape_key_add(name=name, from_mix=False)
        offset = part.morphs.get(name)
        points = rest if offset is None else rest + convert(offset, True)
        key.data.foreach_set("co", points.astype(np.float32).ravel())
        key.value = 0.0
    basis.interpolation = "KEY_LINEAR"


def merge(name, pieces):
    """Several parts that share a material as one, with the union of their shapes."""
    verts, faces, uvs, jaw, offset = [], [], [], [], 0
    names = sorted({n for p in pieces for n in p.morphs})
    for p in pieces:
        verts.append(p.verts)
        faces += [[v + offset for v in f] for f in p.faces]
        uvs += p.uvs
        jaw.append(getattr(p, "jaw", np.zeros(len(p.verts))))
        offset += len(p.verts)
    out = g.Part(name, np.concatenate(verts), faces, uvs)
    out.jaw = np.concatenate(jaw)
    out.morphs = {n: np.concatenate([p.morphs.get(n, np.zeros((len(p.verts), 3))) for p in pieces]) for n in names}
    if any(p.normals is not None for p in pieces):
        out.normals = np.concatenate([p.normals if p.normals is not None else g.vertex_normals(p.verts, p.faces) for p in pieces])
    if all(p.weights is not None for p in pieces):
        out.weights = np.concatenate([p.weights for p in pieces])
    return out


def head_materials(groups, info, spec, folder, size, seed, extra_skin=()):
    """Paint every texture the head (and any `extra_skin` parts sharing its atlas) needs; {group: material}."""
    skin_spec, hair_spec = spec.get("skin", {}), spec.get("hair", {})
    hair_colour = hair_spec.get("color", "#2f211a")
    paint_spec = {**skin_spec, "hairColor": hair_colour}
    albedo, normal, orm = textures.skin(groups["skin"] + list(extra_skin), paint_spec, size, seed, info["ex"])
    out = {
        "skin": material(
            "skin",
            textures.save(folder, "skin_albedo", albedo),
            textures.save(folder, "skin_normal", normal, colour=False, quality=94),
            textures.save(folder, "skin_orm", orm, colour=False),
            ior=1.4,
            shading="skin",
        )
    }
    iris = textures.eye(min(size, 1024), spec.get("eyeColor", "#4a3020"), seed, 0.3)
    out["eyes"] = material("eyes", textures.save(folder, "eye_albedo", iris, quality=94), roughness=0.12, coat=0.6, ior=1.38)
    colour, bump, rough = textures.mouth(512, seed)
    out["mouth"] = material(
        "mouth",
        textures.save(folder, "mouth_albedo", colour),
        textures.save(folder, "mouth_normal", bump, colour=False),
        textures.save(folder, "mouth_orm", rough, colour=False),
    )
    strands, strand_normal = textures.strand_atlas(1024, hair_colour, seed)
    strand_image = textures.save(folder, "hair_cards", strands, kind="png")
    out["hair"] = material("hair", strand_image, textures.save(folder, "hair_normal", strand_normal, colour=False), roughness=0.58, alpha=0.32, double=True, ior=1.55, shading="hair")
    out["brows"] = material("brows", strand_image, roughness=0.55, alpha=0.25, double=True, shading="hair")
    lashes = textures.lash_strip(512, 128, hair_colour, seed)
    out["lashes"] = material("lashes", textures.save(folder, "lashes", lashes, kind="png"), roughness=0.55, alpha="blend", double=True, shading="hair")
    return out
