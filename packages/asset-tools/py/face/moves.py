# SPDX-License-Identifier: GPL-3.0-or-later
"""Does a finished character move well? Plays its walk on the finished meshes and measures, in Blender: how far anything goes through the
floor, how far a foot that carries it slides, and how much of what lies under its clothes comes out of them."""

import json

import bpy
import mathutils
import numpy as np
from mathutils.bvhtree import BVHTree

from . import motion

MOMENTS = 12
DEEP = 0.012  # of its height: how far something may dip into the floor in passing


def _verts(ob, graph):
    done = ob.evaluated_get(graph)
    mesh = done.data
    out = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get("co", out)
    world = np.array(ob.matrix_world)
    return out.reshape(-1, 3) @ world[:3, :3].T + world[:3, 3]


def _inside(points, tree):
    """Which points are inside a closed shape: a line to the side goes through it an odd number of times."""
    way, out = mathutils.Vector((0.9701, 0.2425, 0.0)), np.zeros(len(points), bool)
    for i, p in enumerate(points):
        at, hits = mathutils.Vector(p), 0
        for _ in range(12):
            hit = tree.ray_cast(at, way)
            if hit[0] is None:
                break
            hits += 1
            at = hit[0] + way * 1e-5
        out[i] = hits % 2
    return out


def check(skeleton, objects, speeds, clip="walk", unders=(), over=None):
    """`unders`: objects that may lie under `over`, the clothes. Returns {"floor": mm, "slide": mm, "through": share, "wrong": [...]}."""
    track = next((t for t in skeleton.animation_data.nla_tracks if t.name == clip), None)
    if track is None:
        return {"wrong": []}
    data, scene = skeleton.animation_data, bpy.context.scene
    before = data.use_nla
    height = max((ob.matrix_world @ mathutils.Vector(c)).z for ob in objects for c in ob.bound_box)
    first = np.concatenate([_verts(ob, bpy.context.evaluated_depsgraph_get()) for ob in objects])
    ground = float(first[:, 2].min())
    faces = [list(p.vertices) for p in over.data.polygons] if over else []
    hidden = {}
    if over:
        graph = bpy.context.evaluated_depsgraph_get()
        whole = _verts(over, graph)
        tree, edges = BVHTree.FromPolygons(whole.tolist(), faces), {}
        for f in faces:
            for a, b in zip(f, f[1:] + f[:1]):
                edges[min(a, b), max(a, b)] = edges.get((min(a, b), max(a, b)), 0) + 1
        rim = whole[sorted({v for e, n in edges.items() if n == 1 for v in e})]
        for ob in unders:
            v = _verts(ob, graph)
            pick = np.linspace(0, len(v) - 1, min(len(v), 500)).astype(int)
            pick = pick[_inside(v[pick], tree)]
            if len(pick) and len(rim):  # what stands in an opening may well come out of it
                pick = pick[np.min(np.linalg.norm(v[pick][:, None] - rim[None], axis=2), axis=1) > 0.045 * height]
            if len(pick) >= 12:  # a point or two is a line that slipped through an opening
                hidden[ob] = pick
    data.use_nla, action = False, track.strips[0].action
    data.action = action
    if data.action_slot is None:
        data.action_slot = data.action_suitable_slots[0]
    start, end = action.frame_range
    low, out, feet = 0.0, [], []
    for i in range(MOMENTS):
        scene.frame_set(int(start + (end - start) * i / MOMENTS))
        graph = bpy.context.evaluated_depsgraph_get()
        low = min(low, min(float(_verts(ob, graph)[:, 2].min()) for ob in objects) - ground)
        if hidden:
            tree = BVHTree.FromPolygons(_verts(over, graph).tolist(), faces)
            for ob, pick in hidden.items():
                v = _verts(ob, graph)[pick]
                away = [0.0 if inside else (tree.find_nearest(mathutils.Vector(p))[3] or 0.0) for p, inside in zip(v, _inside(v, tree))]
                out.append(float((np.array(away) > 0.006 * height).mean()))
    if "leftFoot" in skeleton.pose.bones:
        # where the ball of each foot is while it is flat on the ground: it has to go back exactly as fast as the character goes forward
        steps = int(end - start)
        for side in ("left", "right"):
            path = []
            for f in range(steps):
                scene.frame_set(int(start) + f)
                b = skeleton.pose.bones[f"{side}Toes"]
                path.append([*(skeleton.matrix_world @ b.head)])
            path = np.array(path)
            down = path[:, 2] < path[:, 2].min() + 0.002 * height
            both = down & np.roll(down, -1)
            step = (np.roll(path, -1, axis=0) - path)[both][:, 1]
            want = speeds.get(clip, 0) / scene.render.fps
            if len(step):
                feet.append(float(np.abs(step - want).max()))
    scene.frame_set(int(start))
    data.action = None
    data.use_nla = before
    for bone in skeleton.pose.bones:
        bone.rotation_quaternion, bone.location = mathutils.Quaternion(), (0, 0, 0)
    bpy.context.view_layer.update()
    res = {"height": height * 1000, "throughFloor": round(-low * 1000, 1), "footSlide": round(max(feet, default=0) * 1000, 1), "throughClothes": round(max(out, default=0), 3), "wrong": []}
    if -low > DEEP * height:
        res["wrong"].append(f"in its {clip} something goes {-low * 1000:.0f} mm through the floor")
    if max(feet, default=0) > 0.006 * height:
        res["wrong"].append(f"its feet slide by {max(feet) * 1000:.0f} mm a frame in its {clip}")
    if max(out, default=0) > 0.06:
        res["wrong"].append(f"in its {clip} {max(out):.0%} of what lies under its clothes comes out through them")
    return res


def animate(skeleton, objects, style, clips=("idle", "walk", "run"), unders=(), over=None):
    """Give a character its clips and try its walk out. Feet that are rounder or longer than their bones say would dig into the floor when they
    roll from heel to toe: those roll less. Returns (speeds, what was measured)."""
    style = {**motion.STYLE, **(style or {})}
    for _ in range(4):
        speeds = motion.add(skeleton, style, clips)
        found = check(skeleton, objects, speeds, unders=unders, over=over)
        height = found.pop("height", 0)
        if found.get("throughFloor", 0) <= DEEP * height:
            break
        style["roll"] *= 0.6
        motion.clear(skeleton)
    else:
        speeds = motion.add(skeleton, style, clips)
    skeleton["tw_speeds"] = json.dumps(speeds)
    return speeds, found
