# SPDX-License-Identifier: GPL-3.0-or-later
"""The generated person's work inside Blender (the rest of it is gen3d/person.py). The job's "step":

    thin      a raw generated body becomes one a game can bend: far fewer triangles, a texture layout, weights
    finish    the stored parts become a GLB through the engine's own hand-over (face.contract.Character, face.blender.put)
    reshape   the face sliders of a finished one turned (face/reshape.py)"""

import json
import sys
import tempfile
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
import tw_common


def alone(ob):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob


def corners(ob):
    v = np.empty(len(ob.data.vertices) * 3)
    ob.data.vertices.foreach_get("co", v)
    return v.reshape(-1, 3)


def collapse(work, triangles):
    """Fewer triangles on the scan itself, purely by its shape: a graded weight spreads them evenly and loses the folds."""
    m = work.modifiers.new("thin", "DECIMATE")
    m.ratio, m.use_collapse_triangulate = min(triangles / len(work.data.polygons), 1), True
    bpy.ops.object.modifier_apply(modifier=m.name)
    bm = bmesh.new()
    bm.from_mesh(work.data)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(work.data)
    bm.free()


def layout(work):
    """Unfolded where it turns sharply, cut where a piece would lie over itself, packed."""
    import uvs

    alone(work)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=np.radians(62), island_margin=0.0015, area_weight=0.6, correct_aspect=True, scale_to_bounds=False, rotate_method="AXIS_ALIGNED")
    bpy.ops.object.mode_set(mode="OBJECT")
    uvs.unfold(work.data)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, margin=0.0015, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")


def weights(work, bones):
    """How the bones hold it: bone heat, then smoothed; {bone: weight per corner}."""
    me = work.data
    rig = bpy.data.objects.new("rig", bpy.data.armatures.new("rig"))
    bpy.context.scene.collection.objects.link(rig)
    alone(rig)
    bpy.ops.object.mode_set(mode="EDIT")
    to = lambda p: Vector((p[0], -p[2], p[1])) * 0.001  # noqa: E731
    for name, (a, b, parent) in bones.items():
        bone = rig.data.edit_bones.new(name)
        bone.head, bone.tail = to(a), to(b)
        bone.use_deform = name not in ("jaw", "leftEye", "rightEye")
        if parent:
            bone.parent = rig.data.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    work.select_set(True)
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    names = [g.name for g in work.vertex_groups]
    w = np.zeros((len(me.vertices), len(names)))
    for vert in me.vertices:
        for g in vert.groups:
            w[vert.index, g.group] = g.weight
    e = np.empty(len(me.edges) * 2, int)
    me.edges.foreach_get("vertices", e)
    e = np.concatenate([e.reshape(-1, 2), e.reshape(-1, 2)[:, ::-1]])
    count = np.maximum(np.bincount(e[:, 0], minlength=len(w)), 1)[:, None]
    spread = lambda x: np.stack([np.bincount(e[:, 0], x[e[:, 1], k], len(w)) for k in range(x.shape[1])], 1) / count  # noqa: E731
    bare = w.sum(1) < 1e-4
    for _ in range(200):  # what no bone reached takes its neighbours' weights
        if not bare.any():
            break
        w[bare] = spread(w)[bare]
        bare = w.sum(1) < 1e-4
    if bare.all():
        raise SystemExit("The bones could not be tied to this body.")
    w[bare, names.index("hips")] = 1
    for _ in range(3):
        w = 0.5 * w + 0.5 * spread(w)
    w /= w.sum(1, keepdims=True)
    return {"weight:" + n: w[:, i].astype(np.float32) for i, n in enumerate(names)}


def thin(given):
    job = json.loads(Path(given["part"]).read_text())
    if job.get("hand"):
        hand(job["hand"])
    tw_common.empty_scene()
    bpy.ops.wm.ply_import(filepath=job["scan"])
    work = bpy.context.selected_objects[0]
    work.rotation_euler = (0, 0, 0)
    v = corners(work)
    work.data.vertices.foreach_set("co", (np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1) * 0.001).ravel().astype(np.float32))  # Blender's metres, Z up, facing -Y
    work.data.update()
    alone(work)
    collapse(work, job["triangles"])
    layout(work)
    held = weights(work, job["bones"])
    return {"triangles": keep(work, job["out"], held)}


def keep(work, out, held):
    me, co = work.data, corners(work)
    uv, faces, count = np.empty(len(me.loops) * 2, np.float32), np.empty(len(me.loops), int), np.empty(len(me.polygons), int)
    me.uv_layers.active.uv.foreach_get("vector", uv)
    me.loops.foreach_get("vertex_index", faces)
    me.polygons.foreach_get("loop_total", count)
    np.savez(out, verts=np.stack([co[:, 0], co[:, 2], -co[:, 1]], 1) * 1000, faces=faces, count=count, tex=uv.reshape(-1, 2).astype(float), **held)
    return len(count)


def hand(job):
    """The sculpted hand (gen3d/hands.py: x along it, z out of the palm) with few triangles, unfolded in two halves, back and palm, cut along the
    sides of the fingers."""
    tw_common.empty_scene()
    bpy.ops.wm.ply_import(filepath=job["scan"])
    work = bpy.context.selected_objects[0]
    v = corners(work)
    work.data.vertices.foreach_set("co", (np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1) * 0.001).ravel().astype(np.float32))
    alone(work)
    # the arm's end carries no detail; finger tips and joints do
    g = work.vertex_groups.new(name="thin")
    x = v[:, 0]
    for low, high, much in ((-1e9, -12, 1.0), (-12, 85, 0.75), (85, 1e9, 0.35)):
        g.add(np.nonzero((x > low) & (x <= high))[0].tolist(), much, "REPLACE")
    m = work.modifiers.new("thin", "DECIMATE")
    m.ratio, m.vertex_group, m.vertex_group_factor, m.use_collapse_triangulate = job["triangles"] / len(work.data.polygons), "thin", 1.0, True
    bpy.ops.object.modifier_apply(modifier=m.name)
    work.vertex_groups.clear()
    me = work.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.faces.ensure_lookup_table()
    bm.normal_update()
    up = np.array([-f.normal.y for f in bm.faces])  # Blender's -Y is the palm's side
    near = [[o.index for e in f.edges for o in e.link_faces if o is not f] for f in bm.faces]
    for _ in range(6):
        up = np.array([0.5 * u + 0.5 * np.mean(up[n]) if n else u for u, n in zip(up, near)])
    palm = up > 0
    for want in (True, False):  # scraps of one half within the other join it
        seen = np.zeros(len(palm), bool)
        groups = []
        for i in range(len(palm)):
            if seen[i] or palm[i] != want:
                continue
            group, todo = [], [i]
            seen[i] = True
            while todo:
                q = todo.pop()
                group.append(q)
                for o in near[q]:
                    if not seen[o] and palm[o] == want:
                        seen[o] = True
                        todo.append(o)
            groups.append(group)
        for group in sorted(groups, key=len)[:-1]:
            palm[group] = not want
    for e in bm.edges:
        e.seam = len(e.link_faces) == 2 and bool(palm[e.link_faces[0].index] != palm[e.link_faces[1].index])
    bm.to_mesh(me)
    bm.free()
    alone(work)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(method="ANGLE_BASED", margin=0.004)
    bpy.ops.uv.minimize_stretch(iterations=60)
    bpy.ops.object.mode_set(mode="OBJECT")
    import uvs

    uvs.unfold(me)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, margin=0.004, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")
    return keep(work, job["out"], {})


def strands(looks):
    """Hair ends in single strands: the picture's own fourth channel cuts it out."""
    for name, look in looks.items():
        if not look.pictures or look.pictures.get("alpha") is None:
            continue
        for m in bpy.data.materials:
            links = [k for k in m.node_tree.links if k.to_socket.name == "Base Color" and k.from_node.type == "TEX_IMAGE"] if m.node_tree and m.name.startswith(look.name or name) else []
            for k in links:
                h, w = look.pictures["alpha"].shape[:2]
                img = bpy.data.images.new(f"{m.name}-strands", w, h, alpha=True)
                img.alpha_mode = "CHANNEL_PACKED"
                img.pixels.foreach_set(np.concatenate([look.pictures["colour"], look.pictures["alpha"][..., :1]], 2).astype(np.float32).ravel())
                img.filepath_raw, img.file_format = f"{tempfile.mkdtemp()}/{m.name}.png", "PNG"
                img.save()
                img.pack()
                k.from_node.image = img
                cut = m.node_tree.nodes.new("ShaderNodeMath")
                cut.operation = "ROUND"
                m.node_tree.links.new(k.from_node.outputs["Alpha"], cut.inputs[0])
                m.node_tree.links.new(cut.outputs[0], m.node_tree.nodes["Principled BSDF"].inputs["Alpha"])


def meet(objects, parts, ring, reach=0.045):
    """Light falls alike on both sides of the line where a bare neck goes into the body: there the body leans as the head's skin does,
    and further down more and more as it does itself. `ring`: the body's corners on that line."""
    if not len(ring):
        return
    from mathutils.bvhtree import BVHTree
    from mathutils.interpolate import poly_3d_calc
    from mathutils.kdtree import KDTree

    head, body = (next(ob.data for ob, p in zip(objects, parts) if p.name == name) for name in ("face", "body"))
    faces = [tuple(p.vertices) for p in head.polygons]
    tree = BVHTree.FromPolygons([v.co for v in head.vertices], faces)
    line, lean = KDTree(len(ring)), []
    for n, i in enumerate(ring):
        at, _, face, _ = tree.find_nearest(body.vertices[i].co)
        shares = poly_3d_calc([head.vertices[j].co for j in faces[face]], at)
        lean.append(sum((head.vertices[j].normal * s for j, s in zip(faces[face], shares)), Vector()).normalized())
        line.insert(body.vertices[i].co, n)
    line.balance()
    normals = [v.normal.copy() for v in body.vertices]
    for v in body.vertices:
        near = line.find_n(v.co, 6)
        if near[0][2] >= reach:
            continue
        t = near[0][2] / reach
        much = 1 - t * t * (3 - 2 * t)
        theirs = sum((lean[n] / (d + 1e-4) for _, n, d in near), Vector()).normalized()
        normals[v.index] = (normals[v.index] * (1 - much) + theirs * much).normalized()
    body.normals_split_custom_set_from_vertices(normals)


def finish(job):
    from face import blender, store
    from face.contract import Character

    tw_common.empty_scene()
    bpy.context.scene.render.fps = 30
    parts, looks, about = store.load(job["stored"])
    c = Character(parts, looks, {k: tuple(v) for k, v in about["bones"].items()}, about["marks"], dict(about["checks"]), bottom=about["bottom"], stand=about["stand"], motion=about.get("motion"))
    c.checks.setdefault("wrong", [])
    made = blender.put(c, tempfile.mkdtemp())
    strands(looks)
    meet(made["objects"], parts, about.get("ring") or [])
    for ob, part in zip(made["objects"], parts):  # which corner of its part each of the file's is: the face sliders find them by it
        mine = ob.data.attributes.new("_TW_SOURCE", "FLOAT", "POINT")
        mine.data.foreach_set("value", np.arange(len(part.verts), dtype=np.float32))
    made["skeleton"]["tw_face"] = json.dumps(about["made_from"])
    made["skeleton"]["tw_marks"] = json.dumps(made["landmarks"])
    bpy.ops.export_scene.gltf(filepath=job["glb"], export_format="GLB", export_yup=True, export_skins=True, export_influence_nb=4, export_morph=True, export_morph_normal=True, export_animations=True, export_animation_mode="NLA_TRACKS", export_force_sampling=True, export_extras=True, export_attributes=True, export_image_format="AUTO")
    return {"triangles": made["triangles"], "speeds": made["speeds"], "wrong": made["checks"]["wrong"]}


if __name__ == "__main__":
    given = tw_common.job()
    if given["step"] == "reshape":
        from face.reshape import reshape

        found = reshape(given)
    else:
        found = {"thin": thin, "finish": finish}[given["step"]](given)
    tw_common.write_json(given["report"], found)
