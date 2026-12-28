# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Reads a drawing, or compares a model with the drawing it was made from.
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import mathutils  # noqa: E402
import numpy as np  # noqa: E402

import tw_common  # noqa: E402
import tw_look  # noqa: E402
from face.drawn import compare, trace  # noqa: E402

BIGGEST = 2048


def load(path):
    """A picture file as (height, width, 3) sRGB, row 0 at the top; see-through is white."""
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = "Non-Color"
    w, h = img.size
    if not w or not h:
        raise SystemExit("That file is not a picture Blender can read.")
    if max(w, h) > BIGGEST:
        s = BIGGEST / max(w, h)
        img.scale(max(1, round(w * s)), max(1, round(h * s)))
        w, h = img.size
    data = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(data)
    bpy.data.images.remove(img)
    data = data.reshape(h, w, 4)[::-1].astype(float)
    return data[..., :3] * data[..., 3:] + (1 - data[..., 3:]), data[..., 3]


def save(path, data):
    h, w = data.shape[:2]
    img = bpy.data.images.new("out", w, h, alpha=False)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(np.concatenate([data[::-1], np.ones((h, w, 1))], axis=2).astype(np.float32).ravel())
    img.filepath_raw, img.file_format = path, "PNG"
    img.save()
    bpy.data.images.remove(img)


def look(width, height, frame, view, folder, name):
    """The model as the drawing sees it: no perspective, and pixel for pixel where the sheet put it."""
    skeleton = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
    if "tw_marks" not in skeleton:
        raise SystemExit("This model was not made by make_character.")
    marks = json.loads(skeleton["tw_marks"])
    zero, hundred = mathutils.Vector(marks["zero"]), mathutils.Vector(marks["hundred"])
    unit = (hundred - zero).length / 100
    size = 100 / (frame["chin"][1] - frame["crown"][1])  # hundredths for each of the drawing's pixels
    w, h = frame["width"], frame["height"]
    yaw, pitch = math.radians(view.get("yaw", 0)), math.radians(view.get("pitch", 0))
    away = mathutils.Vector((math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), math.sin(pitch)))
    turn = away.to_track_quat("Z", "Y")
    x = (w / 2 - (frame["chin"][0] + frame["crown"][0]) / 2) * size * unit
    y = (frame["chin"][1] - h / 2) * size * unit
    scene = bpy.context.scene
    data = bpy.data.cameras.new("drawing")
    data.type, data.ortho_scale = "ORTHO", max(w, h) * size * unit
    data.clip_end = 1000
    camera = bpy.data.objects.new("drawing", data)
    scene.collection.objects.link(camera)
    camera.location = zero + turn @ mathutils.Vector((x, y, 0)) + away * 50 * unit * 10
    camera.rotation_euler = turn.to_euler()
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.render.film_transparent = True
    scene.render.filepath = os.path.join(folder, name + ".png")
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"
    scene.render.engine = "CYCLES"
    scene.cycles.samples, scene.cycles.use_denoising = 24, True
    tw_look.graphics_card(scene)
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(scene.render.filepath)
    img.colorspace_settings.name = "Non-Color"
    out = np.empty(width * height * 4, np.float32)
    img.pixels.foreach_get(out)
    bpy.data.images.remove(img)
    out = out.reshape(height, width, 4)[::-1].astype(float)
    return out[..., :3], out[..., 3]


def main():
    job = tw_common.job()
    tw_common.empty_scene()
    picture, _ = load(job["drawing"])
    found, whole, back, scale = trace.read(picture, limit=int(job.get("colours") or 12))
    os.makedirs(job["outDir"], exist_ok=True)
    if not job.get("model"):
        save(os.path.join(job["outDir"], "regions.png"), trace.numbered(picture, found, whole, back, scale))
        tw_common.write_json(job["report"], found)
        return
    frame = {**job["frame"], "width": whole.shape[1] * scale, "height": whole.shape[0] * scale}
    h, w = whole.shape
    shots = {}
    for kind in ("unlit", None):
        meshes = tw_common.load_glb(job["model"])
        tw_look.pose(meshes, job.get("expression") or {})
        tw_look.materials(kind)
        tw_look.outlines(meshes)
        if kind is None:
            tw_look.studio()
        shots[kind] = look(w, h, frame, job.get("view") or {}, job["outDir"], "model")
    numbers, sheet = compare.compare(picture, found, whole, back, scale, shots["unlit"][0], shots[None][1], shots[None][0], frame)
    save(os.path.join(job["outDir"], "compare.png"), sheet)
    tw_common.write_json(job["report"], numbers)


main()
