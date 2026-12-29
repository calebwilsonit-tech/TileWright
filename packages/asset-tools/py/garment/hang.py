# SPDX-License-Identifier: GPL-3.0-or-later
"""Letting a cut garment fall onto the body: Blender's cloth solver, while the body lowers its arms and closes its legs."""

import bpy
import numpy as np


def to_blender(p):
    return (np.stack([p[:, 0], -p[:, 2], p[:, 1]], 1) * 0.001).astype(np.float32)


def from_blender(p):
    return np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1) * 1000.0


def mesh(name, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata(to_blender(np.asarray(verts, float)).tolist(), [], [list(map(int, f)) for f in faces])
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def _curves(data):
    """The animation curves of a data-block, in the layers Blender keeps them in."""
    action = data.animation_data.action
    return [c for layer in action.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]


def hang(verts, faces, body, body_faces, still, settle, cloth, pinned=None, along=None, log=print):
    """`body(k)`: the skin with the limbs `k` (1..0) of the way apart. `cloth`: the solver's settings. `pinned`: how firmly each corner is led, 1 is
    held fast; `along(k)`: where it is led to, or it stays where it was cut. Returns the fallen corners."""
    scene = bpy.context.scene
    wall = mesh("body", body(1.0), body_faces)
    wall.modifiers.new("hit", "COLLISION")
    c = wall.collision
    c.thickness_outer, c.thickness_inner, c.cloth_friction, c.damping = cloth["gap"] * 0.001, 0.02, cloth.get("friction", 12.0), 0.8
    ob = mesh("cloth", verts, faces)
    if pinned is not None:
        group = ob.vertex_groups.new(name="pin")
        for i in np.nonzero(pinned > 0.01)[0]:
            group.add([int(i)], float(pinned[i]), "REPLACE")
    down = lambda f: 1 - (lambda t: t * t * (3 - 2 * t))(np.clip((f - 4) / max(still - 4, 1), 0, 1))  # noqa: E731
    if along is not None:
        ob.shape_key_add(name="cut", from_mix=False)
        stops = np.linspace(4, still, 8)
        for i, f in enumerate(stops[1:], 1):
            key = ob.shape_key_add(name=f"at {i}", from_mix=False)
            key.data.foreach_set("co", to_blender(along(down(f))).ravel())
            for at, value in ((stops[i - 1], 0.0), (f, 1.0), *(((stops[i + 1], 0.0),) if i + 1 < len(stops) else ())):
                key.value = value
                key.keyframe_insert("value", frame=float(at))
        for curve in _curves(ob.data.shape_keys):
            for k in curve.keyframe_points:
                k.interpolation = "LINEAR"
    m = ob.modifiers.new("cloth", "CLOTH")
    s = m.settings
    s.quality, s.mass, s.air_damping = cloth.get("steps", 8), cloth["mass"], cloth.get("air", 1.5)
    s.tension_stiffness = s.compression_stiffness = cloth["tension"]
    s.shear_stiffness, s.bending_stiffness = cloth.get("shear", cloth["tension"] * 0.4), cloth["bend"]
    s.tension_damping = s.compression_damping = s.shear_damping = cloth.get("damp", 5.0)
    s.shrink_min = -cloth.get("loose", 0.0)
    if pinned is not None:
        s.vertex_group_mass, s.pin_stiffness = "pin", 1.0
    k = m.collision_settings
    k.collision_quality, k.distance_min, k.use_self_collision = cloth.get("care", 3), 0.001, cloth.get("own", False)
    if k.use_self_collision:
        k.self_distance_min = 0.0015
    last = still + settle
    m.point_cache.frame_start, m.point_cache.frame_end = 1, last
    scene.frame_start, scene.frame_end = 1, last
    for f in range(1, last + 1):
        wall.data.vertices.foreach_set("co", to_blender(body(down(f))).ravel())
        wall.data.update()
        scene.frame_set(f)
    done = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    out = np.empty(len(done.vertices) * 3, np.float32)
    done.vertices.foreach_get("co", out)
    out = from_blender(out.reshape(-1, 3))
    for o in (wall, ob):
        data = o.data
        bpy.data.objects.remove(o)
        bpy.data.meshes.remove(data)
    return out.astype(float)
