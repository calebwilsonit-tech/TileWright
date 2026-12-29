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


def hang(verts, faces, body, body_faces, still, settle, cloth, pinned=None, log=print):
    """`body(k)`: the skin with the limbs `k` (1..0) of the way apart. `cloth`: the solver's settings. Returns the fallen corners."""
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
        t = np.clip((f - 4) / max(still - 4, 1), 0, 1)
        wall.data.vertices.foreach_set("co", to_blender(body(1 - t * t * (3 - 2 * t))).ravel())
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
