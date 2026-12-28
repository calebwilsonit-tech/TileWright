# SPDX-License-Identifier: GPL-3.0-or-later
"""Shows what a GLB's materials say in their extras (see face/blender.py): light under skin, bands of light, no light, ink outlines. The
engine reads the same words (packages/runtime/src/render3d/looks3d.ts)."""

import bpy
import mathutils

KEY = (0.42, -0.72, 0.56)  # where the toon light comes from


def _linear(code):
    c = [int(code[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c]


def _emission(tree, colour_from, colour):
    out = next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL")
    glow = tree.nodes.new("ShaderNodeEmission")
    if colour_from:
        tree.links.new(colour_from, glow.inputs["Color"])
    else:
        glow.inputs["Color"].default_value = colour
    tree.links.new(glow.outputs[0], out.inputs["Surface"])
    return glow


def materials(force=None):
    """`force`: draw everything in this one way, whatever it asks for."""
    for m in list(bpy.data.materials):
        skin = m.node_tree and m.node_tree.nodes.get("Principled BSDF")
        if not skin:
            continue
        depth = m.get("tw_subsurface")
        if depth:
            skin.subsurface_method = "BURLEY"
            skin.inputs["Subsurface Weight"].default_value = depth
            skin.inputs["Subsurface Radius"].default_value = (1, 0.36, 0.19)
            skin.inputs["Subsurface Scale"].default_value = 0.0022
        kind = force or m.get("tw_shading")
        if kind not in ("toon", "unlit"):
            continue
        tree = m.node_tree
        base = skin.inputs["Base Color"]
        source, colour = (base.links[0].from_socket if base.links else None), tuple(base.default_value)
        if kind == "unlit":
            _emission(tree, source, colour)
            continue
        geometry, dot = tree.nodes.new("ShaderNodeNewGeometry"), tree.nodes.new("ShaderNodeVectorMath")
        dot.operation = "DOT_PRODUCT"
        size = sum(v * v for v in KEY) ** 0.5
        dot.inputs[1].default_value = [v / size for v in KEY]
        tree.links.new(geometry.outputs["Normal"], dot.inputs[0])
        half = tree.nodes.new("ShaderNodeMath")
        half.operation = "MULTIPLY_ADD"
        half.inputs[1].default_value = half.inputs[2].default_value = 0.5
        tree.links.new(dot.outputs["Value"], half.inputs[0])
        ramp = tree.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.interpolation = "CONSTANT"
        bands, dark = max(2, int(m.get("tw_bands", 2))), _linear(m.get("tw_shade", "#a59ab8"))
        stops = ramp.color_ramp.elements
        while len(stops) < bands:
            stops.new(0.5)
        for i in range(bands):
            t = i / (bands - 1)
            stops[i].position = 0 if i == 0 else 0.5 + 0.42 * (i - 1) / max(bands - 1, 1)
            stops[i].color = (*[d + (1 - d) * t for d in dark], 1)
        tree.links.new(half.outputs[0], ramp.inputs["Fac"])
        mix = tree.nodes.new("ShaderNodeMix")
        mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
        mix.inputs["Factor"].default_value = 1
        a, b = [s for s in mix.inputs if s.name in ("A", "B") and s.type == "RGBA"]
        if source:
            tree.links.new(source, a)
        else:
            a.default_value = colour
        tree.links.new(ramp.outputs["Color"], b)
        _emission(tree, next(s for s in mix.outputs if s.type == "RGBA"), None)


def outlines(objects, plain=None):
    """An ink line round every object whose material asks for one: the shape again, a little bigger and inside out."""
    inks = {}
    for o in objects:
        m = o.data.materials[0] if len(o.data.materials) else None
        width = m.get("tw_outline") if m else None
        if not width:
            continue
        code = m.get("tw_ink", "#000000")
        if code not in inks:
            ink = bpy.data.materials.new("ink line")
            ink.use_nodes = True
            tree = ink.node_tree
            glow = _emission(tree, None, (*_linear(code), 1))
            clear, mix, geometry = tree.nodes.new("ShaderNodeBsdfTransparent"), tree.nodes.new("ShaderNodeMixShader"), tree.nodes.new("ShaderNodeNewGeometry")
            tree.links.new(geometry.outputs["Backfacing"], mix.inputs[0])
            tree.links.new(glow.outputs[0], mix.inputs[1])
            tree.links.new(clear.outputs[0], mix.inputs[2])
            tree.links.new(mix.outputs[0], next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
            inks[code] = ink
        slot = len(o.data.materials)
        o.data.materials.append(inks[code])
        hull = o.modifiers.new("outline", "SOLIDIFY")
        hull.thickness, hull.offset = width, 1.0
        hull.use_rim, hull.use_flip_normals = False, True
        hull.material_offset = slot


def pose(objects, weights):
    """Set face shapes; a name without Left or Right sets both."""
    for o in objects:
        keys = o.data.shape_keys
        for key in keys.key_blocks[1:] if keys else ():
            key.value = float(weights.get(key.name, weights.get(key.name.removesuffix("Left").removesuffix("Right"), 0.0)))


def graphics_card(scene):
    """Render on the graphics card when there is one that Cycles can use; says what it is."""
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI"):
        try:
            prefs.compute_device_type = kind
        except TypeError:
            continue
        prefs.refresh_devices()
        if any(d.type == kind for d in prefs.devices):
            for d in prefs.devices:
                d.use = d.type == kind
            scene.cycles.device = "GPU"
            return kind
    return "CPU"


def studio():
    """Plain daylight for a model that asks for real light."""
    scene = bpy.context.scene
    world = bpy.data.worlds.new("studio")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.8, 0.84, 0.9, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.55
    light = bpy.data.lights.new("sun", "SUN")
    light.energy, light.angle = 2.6, 0.2
    o = bpy.data.objects.new("sun", light)
    scene.collection.objects.link(o)
    o.rotation_euler = mathutils.Vector(KEY).to_track_quat("Z", "Y").to_euler()
