# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Renders a GLB in a neutral studio from the asked angles.
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import mathutils  # noqa: E402

import tw_common  # noqa: E402
import tw_look  # noqa: E402

# (degrees round from the front, towards the model's left; degrees above the ground)
ANGLES = {
    "front": (0, 8),
    "front-left": (38, 16),
    "left": (90, 5),
    "rear-left": (142, 16),
    "rear": (180, 8),
    "rear-right": (218, 16),
    "right": (270, 5),
    "front-right": (322, 16),
    "top": (90, 89.5),
    "low-front": (28, 3),
}

job = tw_common.job()
meshes = tw_common.load_glb(job["model"])
scene = bpy.context.scene
lo, hi = tw_common.world_bounds(meshes)
centre = (lo + hi) / 2
reach = max(hi - lo)

if not job.get("clay") and not job.get("backfaces"):
    tw_look.materials()
    tw_look.outlines(meshes)

if job.get("clay"):
    clay = bpy.data.materials.new("clay")
    clay.use_nodes = True
    bsdf = clay.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.5, 0.5, 0.5, 1)
    bsdf.inputs["Roughness"].default_value = 0.38
    for o in meshes:
        for i in range(len(o.data.materials)):
            o.data.materials[i] = clay

if job.get("backfaces"):
    # faces seen from behind glow red: a game draws only fronts, so red there would be a hole in the game
    probe = bpy.data.materials.new("backfaces")
    probe.use_nodes = True
    tree = probe.node_tree
    tree.nodes.clear()
    geometry = tree.nodes.new("ShaderNodeNewGeometry")
    grey = tree.nodes.new("ShaderNodeBsdfDiffuse")
    grey.inputs["Color"].default_value = (0.35, 0.35, 0.35, 1)
    red = tree.nodes.new("ShaderNodeEmission")
    red.inputs["Color"].default_value = (1, 0, 0, 1)
    mix = tree.nodes.new("ShaderNodeMixShader")
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(geometry.outputs["Backfacing"], mix.inputs["Fac"])
    tree.links.new(grey.outputs["BSDF"], mix.inputs[1])
    tree.links.new(red.outputs["Emission"], mix.inputs[2])
    tree.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    two_sided = {m.name for o in meshes for m in o.data.materials if m and not m.use_backface_culling}
    for o in meshes:
        for i, m in enumerate(o.data.materials):
            # double-sided and see-through materials are meant to be seen from behind
            if m and m.name not in two_sided:
                o.data.materials[i] = probe

# the sky: light above, darker at the horizon, so shiny surfaces show their shape
world = bpy.data.worlds.new("studio")
scene.world = world
world.use_nodes = True
nodes, links = world.node_tree.nodes, world.node_tree.links
coords = nodes.new("ShaderNodeTexCoord")
split = nodes.new("ShaderNodeSeparateXYZ")
ramp = nodes.new("ShaderNodeValToRGB")
links.new(coords.outputs["Generated"], split.inputs[0])
links.new(split.outputs["Z"], ramp.inputs["Fac"])
stops = ramp.color_ramp.elements
stops[0].position, stops[0].color = 0.0, (0.16, 0.16, 0.17, 1)
stops[1].position, stops[1].color = 1.0, (0.75, 0.8, 0.9, 1)
for position, colour in ((0.04, (0.3, 0.3, 0.31, 1)), (0.1, (0.95, 0.95, 0.95, 1)), (0.4, (0.45, 0.48, 0.55, 1))):
    stop = ramp.color_ramp.elements.new(position)
    stop.color = colour
links.new(ramp.outputs["Color"], nodes["Background"].inputs["Color"])
nodes["Background"].inputs["Strength"].default_value = 0.75


def sun(azimuth, elevation, strength, angle):
    light = bpy.data.lights.new("sun", "SUN")
    light.energy = strength
    light.angle = math.radians(angle)
    o = bpy.data.objects.new("sun", light)
    scene.collection.objects.link(o)
    o.rotation_euler = direction(azimuth, elevation).to_track_quat("Z", "Y").to_euler()


def direction(azimuth, elevation):
    a, e = math.radians(azimuth), math.radians(elevation)
    return mathutils.Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))


sun(35, 48, 2.6, 8)
sun(285, 30, 0.9, 30)
sun(165, 40, 1.6, 12)

floor_mesh = bpy.data.meshes.new("floor")
size = reach * 30
floor_mesh.from_pydata([(-size, -size, lo.z), (size, -size, lo.z), (size, size, lo.z), (-size, size, lo.z)], [], [(0, 1, 2, 3)])
floor = bpy.data.objects.new("floor", floor_mesh)
scene.collection.objects.link(floor)
grey = bpy.data.materials.new("floor")
grey.use_nodes = True
grey.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.19, 0.19, 0.2, 1)
grey.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.85
floor_mesh.materials.append(grey)

camera_data = bpy.data.cameras.new("camera")
camera_data.lens = 75
camera_data.sensor_fit = "HORIZONTAL"
camera = bpy.data.objects.new("camera", camera_data)
scene.collection.objects.link(camera)
scene.camera = camera

width, height = job.get("width", 1280), job.get("height", 800)
scene.render.resolution_x, scene.render.resolution_y = width, height
scene.render.engine = "CYCLES"
scene.cycles.samples = job.get("samples", 64)
scene.cycles.transparent_max_bounces = 64  # hair is many cards deep; after the usual 8 it would turn black
scene.cycles.use_denoising = True
scene.render.use_persistent_data = True
scene.view_settings.view_transform = "Khronos PBR Neutral"
device = tw_look.graphics_card(scene)

# a close-up frames a ball round one point (given in the model's own Y-up coordinates) instead of the whole model
closeup = job.get("closeup")
if closeup:
    x, y, z = closeup["at"]
    centre = mathutils.Vector((x, -z, y))
    r = closeup["radius"]
    box_lo, box_hi = centre - mathutils.Vector((r, r, r)) * 0.62, centre + mathutils.Vector((r, r, r)) * 0.62
else:
    box_lo, box_hi = lo, hi
corners = [mathutils.Vector((x, y, z)) - centre for x in (box_lo.x, box_hi.x) for y in (box_lo.y, box_hi.y) for z in (box_lo.z, box_hi.z)]
half_w = camera_data.sensor_width / 2 / camera_data.lens
half_h = half_w * height / width
made = []
poses = job.get("poses") or {"": {}}


def play(clip):
    """Puts every skeleton on one of the model's own clips. Returns its first and last frame."""
    found = None
    for o in scene.objects:
        data = o.animation_data
        if o.type != "ARMATURE" or not data:
            continue
        for track in data.nla_tracks:
            for strip in track.strips:
                if strip.action and clip in (track.name, strip.name, strip.action.name):
                    found = strip.action
        if found:
            data.use_nla = False
            data.action = found
            if data.action_slot is None:
                data.action_slot = data.action_suitable_slots[0]
    if not found:
        raise SystemExit(f"This model has no clip called {clip!r}. It has: {', '.join(sorted(a.name for a in bpy.data.actions)) or 'none'}.")
    return found.frame_range


moments = [None]
if job.get("clip"):
    first, last = play(job["clip"])
    count = job.get("moments") or 6
    moments = [first + (last - first) * i / count for i in range(count)]
for name in job["angles"]:
    azimuth, elevation = ANGLES[name]
    away = direction(azimuth, elevation)
    turn = (-away).to_track_quat("-Z", "Y")
    right = turn @ mathutils.Vector((1, 0, 0))
    up = turn @ mathutils.Vector((0, 1, 0))
    # just far enough back that every corner of the box is in the picture
    distance = max(max(abs(c.dot(right)) / half_w, abs(c.dot(up)) / half_h) + c.dot(away) for c in corners) * job.get("margin", 1.04)
    camera.location = centre + away * distance
    camera.rotation_euler = turn.to_euler()
    for face, weights in poses.items():
        tw_look.pose(meshes, weights)
        for i, frame in enumerate(moments):
            file = "-".join(str(part) for part in (name, face, i + 1 if frame is not None else "") if part != "")
            if frame is not None:
                scene.frame_set(int(frame), subframe=frame % 1)
            scene.render.filepath = os.path.join(job["outDir"], file + ".png")
            bpy.ops.render.render(write_still=True)
            made.append(file)

tw_common.write_json(job["report"], {"angles": made, "device": device})
