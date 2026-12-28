# SPDX-License-Identifier: GPL-3.0-or-later
"""Wearing a head. The face recipe (py/face) makes the head with its 52 shapes; this takes what it made as plain parts in
millimetres, seats the bottom of its neck where the body's neck begins, and reports its joints and scalp.

The head is used only through the face recipe's public calls: face.build.make (objects, a five-bone skeleton and
landmarks), face.settings.resolve, and face.mesh.build and face.skin.hair_cover for where hair grows."""

import json

import bpy
import mathutils
import numpy as np

from face import build as face_build
from face import mesh as face_mesh
from face import skin as face_skin
from face.settings import resolve as face_resolve

from . import geometry as g

NECK_BASE = np.array([0.0, 1464.0, -8.0])  # where the bottom ring of the neck sits on the base body


def from_blender(points):
    return np.stack([points[..., 0], points[..., 2], -points[..., 1]], axis=-1) * 1000


def read_object(obj, names):
    """A Blender mesh as a part: vertices, faces, texture corners, shape offsets and a weight table over `names`."""
    mesh = obj.data
    matrix = np.array(obj.matrix_world)
    count = len(mesh.vertices)

    def points(source):
        co = np.empty(count * 3, np.float32)
        source.foreach_get("co", co)
        return from_blender(co.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3])

    verts = points(mesh.vertices)
    faces = [list(p.vertices) for p in mesh.polygons]
    uv = np.zeros(len(mesh.loops) * 2, np.float32)
    if mesh.uv_layers:
        mesh.uv_layers.active.uv.foreach_get("vector", uv)
    uv = uv.reshape(-1, 2)
    part = g.Part(obj.name, verts, faces, [uv[list(p.loop_indices)] for p in mesh.polygons])
    if mesh.shape_keys:
        rest = points(mesh.shape_keys.key_blocks[0].data)
        part.morphs = {k.name: points(k.data) - rest for k in mesh.shape_keys.key_blocks[1:]}
    weights = np.zeros((count, len(names)))
    columns = {group.index: names.index(group.name) for group in obj.vertex_groups if group.name in names}
    for v in mesh.vertices:
        for entry in v.groups:
            if entry.group in columns:
                weights[v.index, columns[entry.group]] = entry.weight
    part.weights = weights
    part.material = mesh.materials[0]
    return part


def wear(args, folder, names):
    """Make the head `args` ask for. Returns (parts by name, joints, facts)."""
    made = face_build.make(dict(args), folder=folder)
    armature = made["skeleton"]
    world = np.array(armature.matrix_world)
    ring = from_blender(np.array(made["landmarks"]["neckRing"]))
    centre = (ring.max(axis=0) + ring.min(axis=0)) / 2
    shift = NECK_BASE - centre
    joints = {}
    for bone in armature.data.bones:
        ends = [from_blender(world[:3, :3] @ np.array(p) + world[:3, 3]) + shift for p in (bone.head_local, bone.tail_local)]
        joints[bone.name] = (ends[0], ends[1])
    parts = {}
    for obj in made["objects"]:
        part = read_object(obj, names)
        part.verts = part.verts + shift
        parts[obj.name] = part
        bpy.data.objects.remove(obj)
    bpy.data.objects.remove(armature)

    f, look = face_resolve(args.get("style"), args.get("face"), args.get("skin"))
    pos, _, _, _, info = face_mesh.build(f)
    scalp = face_skin.hair_cover(pos) * (info["region"] == "skin")
    facts = {
        "ring": ring + shift,
        "crown": float(parts["face"].verts[:, 1].max()),
        "eyes": (joints["leftEye"][0] + joints["rightEye"][0]) / 2,
        "scalp": np.asarray(scalp, float),
        "skin": look,
        "face": f,
        "checks": made["checks"].get("wrong", []),
    }
    return parts, joints, facts
