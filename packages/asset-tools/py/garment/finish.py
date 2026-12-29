# SPDX-License-Identifier: GPL-3.0-or-later
"""From fallen cloth to a mesh a game can wear: fewer triangles, a texture layout by pattern pieces, the folds kept in a normal map, hems with a
thickness, weights from the body."""

import heapq

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc

from character import geometry as g
from character import sdf
from character.body import _boundary, reduce

from .hang import from_blender, mesh, to_blender


def loops(faces):
    """The open edges, one list of corners per opening."""
    near = {}
    for a, b in _boundary(faces):
        near.setdefault(a, []).append(b)
        near.setdefault(b, []).append(a)
    out, seen = [], set()
    for start in near:
        if start in seen:
            continue
        todo, ring = [start], []
        seen.add(start)
        while todo:
            v = todo.pop()
            ring.append(v)
            for o in near[v]:
                if o not in seen:
                    seen.add(o)
                    todo.append(o)
        out.append(ring)
    return out


def walk(verts, faces, starts, limit=130.0):
    """How far every corner is from some of them, along the cloth."""
    near = [[] for _ in verts]
    for f in faces:
        for i in range(len(f)):  # across a quad too, or a slanting way counts too long
            for j in range(i + 1, len(f)):
                a, b = f[i], f[j]
                near[a].append(b), near[b].append(a)
    out = np.full(len(verts), limit)
    queue = [(0.0, int(v)) for v in starts]
    out[list(starts)] = 0
    heapq.heapify(queue)
    while queue:
        d, v = heapq.heappop(queue)
        if d > out[v]:
            continue
        for o in near[v]:
            e = d + float(np.linalg.norm(verts[v] - verts[o]))
            if e < out[o]:
                out[o] = e
                heapq.heappush(queue, (e, o))
    return out


class Nearest:
    """Values of one mesh's corners, read where another mesh lies."""

    def __init__(self, verts, faces):
        self.verts, self.faces = verts, [list(map(int, f)) for f in faces]
        self.tree = BVHTree.FromPolygons(verts.tolist(), self.faces)

    def read(self, points, *values, facing=None, reach=40.0):
        """`facing`: which way the mesh at each point looks. Where a sleeve lies against the trunk the nearest cloth can be the other one's."""
        out = [np.zeros((len(points),) + v.shape[1:]) for v in values]
        for i, p in enumerate(points):
            at, n, f, _ = self.tree.find_nearest(p)
            if facing is not None and n.dot(facing[i].tolist()) < 0.2:
                alike = [hit for hit in self.tree.find_nearest_range(p, reach) if hit[1].dot(facing[i].tolist()) > 0.4]
                if alike:
                    at, _, f, _ = min(alike, key=lambda hit: hit[3])
            ids = self.faces[f]
            w = np.array(poly_3d_calc([self.verts[j].tolist() for j in ids], at))
            for o, v in zip(out, values):
                o[i] = w @ v[ids]
        return out


def held(points, figure, skin_verts, allowed, smooth, faces, skin=None):
    """The bones each corner of the cloth hangs on: those of the skin beside it while the limbs are apart."""
    w, = Nearest(skin_verts, figure.tris if skin is None else skin).read(points, figure.weights)
    body, own = figure.body, np.array([n in allowed for n in figure.body.bones])
    for i, n in enumerate(body.bones):
        if own[i]:
            continue
        up = body.joints[i]
        while up in body.up and body.nodes[up]["name"] not in allowed:  # what hangs on a finger hangs on the arm's last bone that counts
            up = body.up[up]
        if body.nodes[up]["name"] in allowed:
            w[:, body.index[body.nodes[up]["name"]]] += w[:, i]
        w[:, i] = 0
    lost = np.nonzero(w.sum(1) < 0.05)[0]  # above all of them: the nearest that counts
    if len(lost):
        at = np.stack([figure.head[n] for n in np.array(body.bones)[own]])
        w[lost, np.nonzero(own)[0][np.linalg.norm(points[lost, None] - at[None], axis=2).argmin(1)]] = 1
    w /= w.sum(1, keepdims=True)
    return four(sdf.smooth(w, sdf.neighbours(faces, len(points)), smooth, 0.5) if smooth else w)


def four(w):
    w = w.copy()
    w[w < np.sort(w, 1)[:, -4:-3]] = 0
    w[w < 0.01] = 0
    return w / w.sum(1, keepdims=True)


def finer(faces, *values):
    """The same mesh with every face in four, rounded (Catmull-Clark): each of `values` is something its corners have, three numbers at a time."""
    out, new = [], None
    for v in values:
        ob = mesh("finer", v * 1.0, faces)
        m = ob.modifiers.new("s", "SUBSURF")
        m.levels, m.render_levels, m.boundary_smooth = 1, 1, "ALL"
        done = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        co = np.empty(len(done.vertices) * 3, np.float32)
        done.vertices.foreach_get("co", co)
        out.append(from_blender(co.reshape(-1, 3)).astype(float))
        if new is None:
            new = [list(p.vertices) for p in done.polygons]
        data = ob.data
        bpy.data.objects.remove(ob)
        bpy.data.meshes.remove(data)
        bpy.data.meshes.remove(done)
    return new, *out


def layout(verts, faces, panel, up, margin=0.004):
    """Unfold by pattern pieces. `panel`: which piece each face belongs to; `up`: a height that should run up the picture."""
    ob = mesh("layout", verts, faces)
    me = ob.data
    label = {}
    for i, p in enumerate(me.polygons):
        for k in p.edge_keys:
            label.setdefault(k, []).append(panel[i])
    for e in me.edges:
        e.use_seam = len(set(label[e.key])) > 1
    for o in bpy.context.selected_objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    me.uv_layers.new()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(method="ANGLE_BASED", margin=0.001)
    bpy.ops.uv.minimize_stretch(iterations=40)
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, margin=margin, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = np.zeros(len(me.loops) * 2, np.float32)
    me.uv_layers.active.uv.foreach_get("vector", uv)
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    uv = uv.reshape(-1, 2).astype(float)
    at, out = 0, []
    for f in faces:
        out.append(uv[at : at + len(f)])
        at += len(f)
    return out


def folds(low, uvs, faces, high, high_faces, size, reach=14.0):
    """The normals of the fallen cloth, seen from the mesh with fewer triangles: (size, size, 3), 0..1."""
    src, dst = mesh("high", high, high_faces), mesh("low", low, faces)
    for ob in (src, dst):
        ob.data.shade_smooth()
    layer = dst.data.uv_layers.new()
    layer.uv.foreach_set("vector", np.concatenate(uvs).astype(np.float32).ravel())
    m = bpy.data.materials.new("bake")
    m.use_nodes = True
    img = bpy.data.images.new("bake", size, size, float_buffer=True, is_data=True)
    node = m.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = img
    m.node_tree.nodes.active = node
    dst.data.materials.append(m)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device, scene.cycles.samples = "CPU", 1
    for o in bpy.context.selected_objects:
        o.select_set(False)
    src.select_set(True)
    dst.select_set(True)
    bpy.context.view_layer.objects.active = dst
    bpy.ops.object.bake(type="NORMAL", use_selected_to_active=True, cage_extrusion=reach * 0.001, max_ray_distance=reach * 0.002, margin=10, normal_space="TANGENT")
    out = np.empty(size * size * 4, np.float32)
    img.pixels.foreach_get(out)
    for ob in (src, dst):
        me = ob.data
        bpy.data.objects.remove(ob)
        bpy.data.meshes.remove(me)
    bpy.data.images.remove(img)
    bpy.data.materials.remove(m)
    out = out.reshape(size, size, 4)[..., :3].copy()
    out[out[..., 2] < 0.62] = (0.5, 0.5, 1.0)  # where nothing was met, or another fold's far side: turned inwards it would shine like a mirror
    return out


def together(a, b):
    """Two normal maps in one: the weave of `b` lies on the folds of `a`."""
    a, b = a * 2 - 1, b * 2 - 1
    n = np.concatenate([a[..., :2] + b[..., :2], a[..., 2:] * b[..., 2:]], -1)
    return (n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6) * 0.5 + 0.5).astype(np.float32)


def turned(verts, faces, uvs, near, thick, wide):
    """Every opening gets a hem: the cloth goes round its edge and `wide` millimetres back inside. `near`: how far each corner is from an edge.
    Returns also which old corner each new one came from."""
    normals = g.vertex_normals(verts, faces)
    edges = _boundary(faces)
    of = {}
    for f, u in zip(faces, uvs):
        for v, t in zip(f, u):
            of.setdefault(v, t)
    band = [i for i, f in enumerate(faces) if min(near[v] for v in f) < wide]
    ids = sorted({v for i in band for v in faces[i]} | {v for e in edges for v in e})
    new = {v: len(verts) + i for i, v in enumerate(ids)}
    inner = verts[ids] - normals[ids] * thick
    out_faces = list(faces) + [[new[v] for v in faces[i]][::-1] for i in band] + [[b, a, new[a], new[b]] for a, b in edges]
    out_uvs = list(uvs) + [np.asarray(uvs[i])[::-1] for i in band] + [np.array([of[b], of[a], of[a], of[b]]) for a, b in edges]
    return np.vstack([verts, inner]), out_faces, out_uvs, np.concatenate([np.arange(len(verts)), ids]).astype(int)


def shade(verts, faces, around_verts, around_faces, reach=45.0, rays=24):
    """How open each corner of the cloth lies, among its own folds and the body."""
    v = np.vstack([verts, around_verts])
    f = [list(q) for q in faces] + (np.asarray(around_faces) + len(verts)).tolist()
    return g.occlusion(v, f, reach, rays, range(len(verts)))[: len(verts)]


__all__ = ["finer", "loops", "walk", "Nearest", "held", "four", "layout", "folds", "together", "turned", "shade", "reduce", "to_blender"]
