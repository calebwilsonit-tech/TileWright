"""Fewer triangles for any model, looking the same. Runs in Blender:

    blender -b --factory-startup -P slim_blender.py -- job.json
    job: {"model": "a.glb", "out": "folder", "name": "car", "kind": "vehicle", "use": "hero", "triangles": null, "lods": [1, 0.4, 0.12], "texture": 2048}

    look      which faces can be seen from outside at all; what never can is cheap to give up
    thin      quadric collapse over the whole model at once, so the budget goes where the shape is; separate parts (wheels, doors, lids) stay
              separate and copies of one part stay copies. A part with bones or face shapes keeps them: see `bending`
    leaves    see-through cards are not collapsed: fewer of them, each a little larger
    ribbons   nor is hair made of strips: fewer and wider ones, whole from root to tip, each with the pictures of several (tresses.py)
    under     and the whole hair is painted onto the head under them
    unfold    hard edges are marked, and the new mesh gets its own layout (it never borrows the old one, which is what smears)
    bake      colour, normals, roughness, metal, glow and shade are read off the original onto the new mesh, each part only from itself
    measure   how far the surface is from the original, both ways, and how well the outlines agree from 14 sides"""

import json
import math
import os
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

sys.path.insert(0, str(Path(__file__).parent))
import tresses

# triangles for the whole thing: close to the camera, on screen most of the time, and one of many
PRESETS = {
    "character": {"hero": 60000, "normal": 25000, "background": 8000},
    "creature": {"hero": 50000, "normal": 20000, "background": 6000},
    "vehicle": {"hero": 80000, "normal": 35000, "background": 9000},
    "weapon": {"hero": 20000, "normal": 8000, "background": 1500},
    "prop": {"hero": 12000, "normal": 4000, "background": 800},
    "vegetation": {"hero": 16000, "normal": 6000, "background": 1500},
    "building": {"hero": 50000, "normal": 18000, "background": 4000},
    "terrain": {"hero": 60000, "normal": 25000, "background": 6000},
}
HARD = 38  # degrees: a sharper fold than this is an edge, not a curve


def lap(what):
    print(f"SLIM {what} ({time.time() - START:.0f} s)", flush=True)


def coords(me, attr="co", of="vertices", n=3):
    a = np.empty(len(getattr(me, of)) * n, np.float32)
    getattr(me, of).foreach_get(attr, a)
    return a.reshape(-1, n) if n > 1 else a


def tris(me):
    me.calc_loop_triangles()
    a = np.empty(len(me.loop_triangles) * 3, np.int32)
    me.loop_triangles.foreach_get("vertices", a)
    return a.reshape(-1, 3)


def count(me):
    return sum(len(p.vertices) - 2 for p in me.polygons)


def alone(*obs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[-1]


def see_through(mat):
    if not mat or not mat.use_nodes:
        return None
    b = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not b:
        return None
    if b.inputs["Alpha"].is_linked:
        return "cut" if mat.surface_render_method == "DITHERED" else "blend"
    return "blend" if b.inputs["Alpha"].default_value < 0.999 else None


def corner_colours(me):
    """Ensure every mesh has a node-based Principled BSDF material, wiring vertex colours when present so baking reads them."""
    if not [m for m in me.materials if m]:
        me.materials.clear()
        mat = bpy.data.materials.new("painted" if me.color_attributes else "default")
        mat.use_nodes = True
        me.materials.append(mat)
    for m in me.materials:
        if not m:
            continue
        m.use_nodes = True
        b = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if b and me.color_attributes and not b.inputs["Base Color"].is_linked:
            n = m.node_tree.nodes.new("ShaderNodeVertexColor")
            n.layer_name = me.color_attributes[0].name
            m.node_tree.links.new(n.outputs[0], b.inputs["Base Color"])
            b.inputs["Metallic"].default_value = 0
            b.inputs["Roughness"].default_value = max(b.inputs["Roughness"].default_value, 0.6) if b.inputs["Roughness"].default_value < 1 else 0.75


def sphere(n):
    i = np.arange(n) + 0.5
    y = 1 - 2 * i / n
    r, t = np.sqrt(1 - y * y), math.pi * (1 + 5**0.5) * i
    return np.stack([r * np.cos(t), y, r * np.sin(t)], 1)


def outside(obs):
    """For every mesh, how much of the time each vertex can be seen from outside, 0..1."""
    all_v, all_f, base, spans = [], [], 0, []
    for o in obs:
        if any(see_through(m) for m in o.data.materials):
            continue
        w = np.array(o.matrix_world)
        v = coords(o.data) @ w[:3, :3].T + w[:3, 3]
        all_v.append(v)
        all_f.append(tris(o.data) + base)
        base += len(v)
    if not all_v:
        return {o.name: np.ones(len(o.data.vertices)) for o in obs}
    v, f = np.concatenate(all_v), np.concatenate(all_f)
    tree = BVHTree.FromPolygons(v.tolist(), f.tolist())
    size, total = float(np.linalg.norm(np.ptp(v, 0))), sum(len(o.data.vertices) for o in obs)
    ways = sphere(26)
    out = {}
    for o in obs:
        w = np.array(o.matrix_world)
        me = o.data
        p = coords(me) @ w[:3, :3].T + w[:3, 3]
        n = coords(me, "normal") @ w[:3, :3].T
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        # every corner is tried when the model is of a sane size; a raw scan is sampled, and then nothing counts as never seen
        whole = total <= 300000
        pick = np.arange(len(p)) if whole or len(p) < 9000 else np.random.default_rng(1).choice(len(p), 9000, replace=False)
        seen = np.zeros(len(pick))
        side = np.where(n[pick] @ ways.T > 0, 1, -1) * (np.abs(n[pick] @ ways.T) > 0.05)
        up, down = (p[pick] + n[pick] * size * 2e-4).tolist(), (p[pick] - n[pick] * size * 2e-4).tolist()
        for k, d in enumerate(ways.tolist()):
            for j in np.nonzero(side[:, k])[0]:
                if seen[j] < 5 and tree.ray_cast(up[j] if side[j, k] > 0 else down[j], d, size * 2)[0] is None:
                    seen[j] += 1
        seen = seen / 5
        if not whole:
            seen = np.maximum(seen, 0.1)
        if len(pick) < len(p):
            kd = KDTree(len(pick))
            for j, k in enumerate(pick):
                kd.insert(p[k], j)
            kd.balance()
            seen = np.array([np.mean([seen[j] for _, j, _ in kd.find_n(q, 3)]) for q in p])
        out[o.name] = seen
    return out


def weld(me):
    """Corners split only for the old layout or shading become one again."""
    bm = bmesh.new()
    bm.from_mesh(me)
    size = max((v.co.length for v in bm.verts), default=1)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=size * 2e-6)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=size * 1e-7)
    bm.to_mesh(me)
    bm.free()


def scraps(me, target):
    """Loose pieces too small to be worth their triangles at this budget go, or a hundred blades of grass eat the house."""
    n = len(me.vertices)
    e = np.empty(len(me.edges) * 2, np.int32)
    me.edges.foreach_get("vertices", e)
    e = e.reshape(-1, 2)
    lab = np.arange(n)
    while True:  # every piece takes its lowest corner's number
        low = np.minimum(lab[e[:, 0]], lab[e[:, 1]])
        new = lab.copy()
        np.minimum.at(new, e[:, 0], low)
        np.minimum.at(new, e[:, 1], low)
        new = new[new]
        if (new == lab).all():
            break
        lab = new
    t = tris(me)
    v = coords(me)
    area = np.linalg.norm(np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]]), axis=1)
    per = np.bincount(lab[t[:, 0]], area, n)
    much = np.bincount(lab[t[:, 0]], minlength=n)
    worth = per / per.sum() * target
    drop = (much > 0) & (worth < 5)
    # what is thin but long (an antenna, a pole, a rope) belongs to the outline: the longest stay, for up to a tenth of the budget
    lo, hi = np.full((n, 3), np.inf), np.full((n, 3), -np.inf)
    np.minimum.at(lo, lab, v)
    np.maximum.at(hi, lab, v)
    size = np.linalg.norm(np.where(np.isfinite(hi - lo), hi - lo, 0), axis=1) / np.linalg.norm(np.ptp(v, axis=0))
    long = np.nonzero(drop & (size > 0.05))[0]
    drop[long[np.argsort(-size[long])][: int(target * 0.1 / 12)]] = False
    if not drop.any() or per[drop].sum() > 0.25 * per.sum():  # made of nothing but small pieces: they are the thing itself
        return int((much > 0).sum())
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in np.nonzero(drop[lab])[0]], context="VERTS")
    bm.to_mesh(me)
    bm.free()
    print(f"SLIM {drop.sum()} of {(much > 0).sum()} loose pieces left out, {per[drop].sum() / per.sum() * 100:.1f}% of the surface")
    return int((much > 0).sum() - drop.sum())


def fuse(one, target, pieces):
    """Far away a roof is one shape, not two hundred tiles. When the pieces alone would eat the budget, they are melted into one closed skin
    before the thinning; only for closed surfaces, and every face remembers which part it came from."""
    me = one.data
    e = np.empty(len(me.loops), np.int32)
    me.loops.foreach_get("edge_index", e)
    open_ = (np.bincount(e, minlength=len(me.edges)) == 1).mean()
    # a collapse can close no tunnel: every gap that runs through (under a tile, behind a pipe) keeps its ring of triangles to the end
    tunnels = pieces - (len(me.vertices) - len(me.edges) + len(me.polygons)) / 2 if open_ < 0.005 else 0
    print(f"SLIM {pieces} pieces, {tunnels:.0f} tunnels, {open_ * 100:.2f}% open edges")
    if (pieces + tunnels) * 25 < target or open_ > 0.005:
        return
    v, t = coords(me), tris(me)
    whose = np.empty(len(me.polygons), np.int32)
    me.attributes["whose"].data.foreach_get("value", whose)
    face = np.empty(len(me.loop_triangles), np.int32)
    me.loop_triangles.foreach_get("polygon_index", face)
    tree = BVHTree.FromPolygons(v.tolist(), t.tolist())
    alone(one)
    m = one.modifiers.new("fuse", "REMESH")
    m.mode, m.voxel_size = "VOXEL", float(np.linalg.norm(np.ptp(v, 0))) / min(300, max(110, 4 * math.sqrt(target)))
    bpy.ops.object.modifier_apply(modifier=m.name)
    me = one.data
    # back onto the original surface, where the melting rounded it off
    co, near = coords(me), np.zeros(len(me.vertices), np.int32)
    for i, p in enumerate(co):
        q, _, f, _ = tree.find_nearest(Vector(p))
        co[i], near[i] = q, whose[face[f]]
    me.vertices.foreach_set("co", co.ravel())
    for k in ("whose", "never"):
        if k in me.attributes:
            me.attributes.remove(me.attributes[k])
    first = np.array([p.vertices[0] for p in me.polygons])
    me.attributes.new("whose", "INT", "FACE").data.foreach_set("value", near[first])
    me.attributes.new("never", "INT", "FACE").data.foreach_set("value", np.zeros(len(me.polygons), np.int32))
    one.vertex_groups.clear()
    one.vertex_groups.new(name="seen").add(list(range(len(me.vertices))), 0.12, "REPLACE")
    me.update()
    print(f"SLIM {pieces} pieces melted into one skin of {count(me)} triangles")


def thin(obs, target, seen):
    """One collapse over all parts together: join, mark whose face is whose, collapse, take apart."""
    joined = []
    for k, o in enumerate(obs):
        c = o.copy()
        c.data = o.data.copy()
        c.parent = None
        c.matrix_world = o.matrix_world
        bpy.context.scene.collection.objects.link(c)
        a = c.data.attributes.new("whose", "INT", "FACE")
        a.data.foreach_set("value", np.full(len(c.data.polygons), k, np.int32))
        c.vertex_groups.clear()
        g = c.vertex_groups.new(name="seen")
        s = np.round(seen[o.name], 1)
        for value in np.unique(s):
            g.add(np.nonzero(s == value)[0].tolist(), float(0.12 / (0.12 + 0.88 * value)), "REPLACE")  # Blender thins most where this is high
        gone = seen[o.name] <= 0
        e = np.array([x.vertices[:] for x in c.data.edges])
        if len(e):
            for _ in range(2):  # a margin next to what can be seen
                edge = ~gone[e[:, 0]] | ~gone[e[:, 1]]
                gone[e[edge].ravel()] = False
        never = [int(all(gone[v] for v in f.vertices)) for f in c.data.polygons]
        c.data.attributes.new("never", "INT", "FACE").data.foreach_set("value", never)
        print(f"SLIM {o.name}: {sum(never)} of {len(never)} faces can never be seen")
        weld(c.data)
        joined.append(c)
    alone(*joined)
    if len(joined) > 1:
        bpy.ops.object.join()
    one = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    fuse(one, target, scraps(one.data, target))

    def never():
        a = np.empty(len(one.data.polygons), np.int32)
        one.data.attributes["never"].data.foreach_get("value", a)
        return a

    def shown():
        return sum((len(p.vertices) - 2) for p, x in zip(one.data.polygons, never()) if not x)

    was = coords(one.data)
    size, tree = float(np.linalg.norm(np.ptp(was, 0))), BVHTree.FromPolygons(was.tolist(), tris(one.data).tolist())
    # what is hardly ever seen may be thinned harder (an engine under a bonnet), but that pull can also starve the big plain shapes:
    # both ways are tried, and the one that lies closer to what can be seen is kept
    start, tried = one.data.copy(), []
    much = np.array([0.12 / max(max((g.weight for g in v.groups), default=1.0), 0.05) for v in start.vertices]) if len(was) < 300000 else np.ones(len(was))
    probe = was[much > 0.35]
    probe = probe[:: max(1, len(probe) // 12000)]
    for way in ("even", "seen") if np.ptp(much) > 0.2 else ("even",):
        one.data = start.copy()
        now = shown()
        for _ in range(4):
            if now <= target * 1.02:
                break
            m = one.modifiers.new("thin", "DECIMATE")
            m.ratio = target / now
            if way == "seen":
                m.vertex_group, m.vertex_group_factor = "seen", 1.0
            m.use_collapse_triangulate = True
            bpy.ops.object.modifier_apply(modifier=m.name)
            # a collapse on a thin wire can throw a corner far away: every corner is held to the original surface
            co, held = coords(one.data), 0
            for i, p in enumerate(co):
                q, _, _, d = tree.find_nearest(Vector(p))
                if d > 0.0015 * size:
                    co[i], held = q, held + 1
            one.data.vertices.foreach_set("co", co.ravel())
            one.data.update()
            now = shown()
        near = BVHTree.FromPolygons(coords(one.data).tolist(), tris(one.data).tolist())
        off = float(np.mean([near.find_nearest(Vector(p))[3] for p in probe])) / size * 100
        tried.append((off, way, one.data))
        print(f"SLIM {way}: {now} triangles, what can be seen lies {off:.4f}% off")
    one.data = min(tried, key=lambda x: x[0])[2]
    # what can never be seen goes last, so the thinning never had an open edge to tear at
    bm = bmesh.new()
    bm.from_mesh(one.data)
    layer = bm.faces.layers.int["never"]
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f[layer]], context="FACES")
    bm.to_mesh(one.data)
    bm.free()
    whose = np.empty(len(one.data.polygons), np.int32)
    one.data.attributes["whose"].data.foreach_get("value", whose)
    parts = []
    for k, o in enumerate(obs):
        bm = bmesh.new()
        bm.from_mesh(one.data)
        layer = bm.faces.layers.int["whose"]
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f[layer] != k], context="FACES")
        bmesh.ops.transform(bm, matrix=o.matrix_world.inverted(), verts=bm.verts)
        if o.matrix_world.determinant() < 0:
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
        me = bpy.data.meshes.new(o.data.name)
        bm.to_mesh(me)
        bm.free()
        n = bpy.data.objects.new(o.name, me)
        for mat in one.data.materials:
            me.materials.append(mat)
        bpy.context.scene.collection.objects.link(n)
        n.matrix_world = o.matrix_world
        parts.append(n)
    bpy.data.objects.remove(one)
    return parts


def leaves(o, target):
    """Cards with cut-out pictures: keep every n-th, spread evenly, and let the rest grow so the crown stays as full."""
    c = o.copy()
    c.data = o.data.copy()
    bpy.context.scene.collection.objects.link(c)
    c["slim_way"] = "leaves"
    now = count(c.data)
    if now <= target:
        return c
    bm = bmesh.new()
    bm.from_mesh(c.data)
    size = max((v.co.length for v in bm.verts), default=1)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=size * 1e-6)
    seen, cards = set(), []
    for seed_f in bm.faces:
        if seed_f in seen:
            continue
        seen.add(seed_f)
        stack, card = [seed_f], []
        while stack:
            f = stack.pop()
            card.append(f)
            for e in f.edges:
                for g in e.link_faces:
                    if g not in seen:
                        seen.add(g)
                        stack.append(g)
        cards.append(card)
    if not cards:
        bm.free()
        return c
    keep = max(0.02, target / now)
    middle = np.array([np.mean([f.calc_center_median() for f in c_], axis=0) for c_ in cards])
    bins = np.floor((middle - middle.min(0)) / max(np.ptp(middle, 0).max() / 9, 1e-9))
    order = np.lexsort((middle[:, 2], middle[:, 1], middle[:, 0], bins[:, 0], bins[:, 1], bins[:, 2]))
    chosen, acc = set(), 0.0
    for i in order:  # evenly through space, not in one place
        acc += keep
        if acc >= 1:
            acc -= 1
            chosen.add(i)
    if not chosen and cards:
        chosen.add(order[0])
    grow = min(2.2, 1 / math.sqrt(keep))
    dead = []
    for i, card in enumerate(cards):
        if i not in chosen:
            dead += card
            continue
        verts = {v for f in card for v in f.verts}
        at = Vector(middle[i])
        for v in verts:
            v.co = at + (v.co - at) * grow
    bmesh.ops.delete(bm, geom=dead, context="FACES")
    bm.to_mesh(c.data)
    bm.free()
    for p in c.data.polygons:
        p.use_smooth = True
    if len(c.data.vertices):
        pts = coords(c.data)
        lo, hi = pts.min(0), pts.max(0)
        centre, radii = (lo + hi) * 0.5, np.maximum((hi - lo) * 0.5, 1e-4)
        rel = (pts - centre[None, :]) / radii[None, :]
        rel[:, 2] += 0.35
        vol = rel / np.maximum(np.linalg.norm(rel, axis=1, keepdims=True), 1e-6)
        c.data.update()
        raw_n = coords(c.data, "normal")
        raw_n *= np.where((raw_n * vol).sum(1, keepdims=True) < 0, -1.0, 1.0)
        blended = 0.80 * vol + 0.20 * raw_n
        blended /= np.maximum(np.linalg.norm(blended, axis=1, keepdims=True), 1e-6)
        c.data.normals_split_custom_set_from_vertices(blended.tolist())
    print(f"SLIM {o.name}: {len(cards)} cards -> {len(chosen)}, each x{grow:.2f}")
    return c


def ribbons(o, target, size):
    """Bound hair made of strips two corners wide, each with an upright box of the picture. None if it is anything else."""
    me, target = o.data, max(target, tresses.LEAST)
    if me.shape_keys or not me.uv_layers or not all(see_through(m) for m in me.materials) or count(me) <= target:
        return None
    v, t = coords(me).astype(float), tris(me)
    loops = np.empty(len(me.loops), np.int64)
    me.loops.foreach_get("vertex_index", loops)
    flat = np.empty(len(loops) * 2, np.float32)
    me.uv_layers.active.uv.foreach_get("vector", flat)
    uv = np.zeros((len(v), 2))
    uv[loops] = flat.reshape(-1, 2)
    strip = np.arange(len(v))  # which strip a corner is of: the lowest corner it hangs together with
    while True:
        low = strip.copy()
        np.minimum.at(low, t.ravel(), np.repeat(strip[t].min(1), 3))
        if (low == strip).all():
            break
        strip = low[low]
    order = np.lexsort((uv[:, 0], np.round(uv[:, 1] * 16384), strip))
    cards = [c for c in np.split(order, np.nonzero(np.diff(strip[order]))[0] + 1) if len(c) > 3]
    even = [len(c) % 2 == 0 and np.abs(uv[c[::2], 1] - uv[c[1::2], 1]).max() < 1e-3 and np.ptp(uv[c[::2], 0]) < 1e-3 and np.ptp(uv[c[1::2], 0]) < 1e-3 for c in cards]
    if len(cards) < 200 or np.mean(even) < 0.98:
        return None
    cards = [c.reshape(-1, 2) for c, ok in zip(cards, even) if ok]
    pictures = {}
    for im in {n.image for m in me.materials for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image}:
        a = np.empty(im.size[0] * im.size[1] * 4, np.float32)
        im.pixels.foreach_get(a)
        pictures[im] = a.reshape(im.size[1], im.size[0], 4)
    box = np.array([(uv[c, 1].min(), uv[c, 1].max(), uv[c, 0].min(), uv[c, 0].max()) for c in cards])
    piece = lambda a, b: a[int(b[0] * a.shape[0]) : max(math.ceil(b[1] * a.shape[0]), int(b[0] * a.shape[0]) + 2), int(b[2] * a.shape[1]) : max(math.ceil(b[3] * a.shape[1]), int(b[2] * a.shape[1]) + 2)]  # noqa: E731
    cut = next((a for a in pictures.values() if a[..., 3].min() < 0.5), None)
    if cut is None:
        return None
    # how much hair a strip shows says how likely it stays; an all but empty one goes
    shows = np.array([(piece(cut, b)[..., 3] > 0.5).mean() for b in box])
    cards, box, shows = [c for c, x in zip(cards, shows) if x > 0.08], box[shows > 0.08], shows[shows > 0.08]
    lies, where_from, kin, which, grow = tresses.choose(v, cards, shows, target)
    page = size * 2
    want, spot = tresses.pack(tresses.sizes(v, cards, lies, kin, which), page)
    fresh = {}
    for im, old in pictures.items():
        new = np.tile(old.reshape(-1, 4)[:: 997].mean(0), (page, page, 1)).astype(np.float32)
        new[..., 3] = 0 if old is cut else 1
        for set_, (h, w), (y, x) in zip(kin, want, spot):
            new[y : y + h, x : x + w] = tresses.sheet(old, cut, box, set_, h, w)
        name = f"{im.name}-{page}-packed"
        out = bpy.data.images.new(name, page, page, alpha=True)
        out.colorspace_settings.name, out.alpha_mode = im.colorspace_settings.name, im.alpha_mode
        out.pixels.foreach_set(new.ravel())
        out.update()
        out.pack()
        fresh[im.name] = out
    nv, nf, nt, from_ = [], [], [], []
    for i, (lie, c, set_) in enumerate(zip(lies, where_from, which)):
        (h, w), (y, x) = want[set_], spot[set_]
        left, right = (x / page, (x + w) / page)[:: 1 if i % 2 else -1]  # every other one mirrored: a shared picture is less plain to see
        at, n = len(from_), len(c)
        nv += list(lie.reshape(-1, 3))
        from_ += c.ravel().tolist()
        up = (y + np.linspace(0, h, n)) / page
        nf += [(at + 2 * k, at + 2 * k + 1, at + 2 * k + 3, at + 2 * k + 2) for k in range(n - 1)]
        nt += [q for k in range(n - 1) for q in ((left, up[k]), (right, up[k]), (right, up[k + 1]), (left, up[k + 1]))]
    new = bpy.data.meshes.new(me.name)
    new.from_pydata(np.array(nv).tolist(), [], nf)
    new.uv_layers.new(name="UVMap").uv.foreach_set("vector", np.array(nt, np.float32).ravel())
    # a strip's light side is that of the original
    normal = coords(me, "normal")[from_]
    first = np.array([f[:3] for f in nf])
    p = np.array(nv)
    flip = np.einsum("ij,ij->i", np.cross(p[first[:, 1]] - p[first[:, 0]], p[first[:, 2]] - p[first[:, 0]]), normal[first[:, 0]]) < 0
    if flip.any():
        bm = bmesh.new()
        bm.from_mesh(new)
        bm.faces.ensure_lookup_table()
        bmesh.ops.reverse_faces(bm, faces=[bm.faces[i] for i in np.nonzero(flip)[0]])
        bm.to_mesh(new)
        bm.free()
    for f in new.polygons:
        f.use_smooth = True
    # light falls on them as on one head of hair, not on each by itself: a corner faces the way the old strips round it do
    normal = coords(me, "normal")
    centre = np.array([v[c].mean((0, 1)) for c in cards])
    out = centre - centre.mean(0)
    face_ = np.array([normal[c].mean((0, 1)) for c in cards])
    face_ *= np.where((face_ * out).sum(1) < 0, -1, 1)[:, None]
    soft = face_[tresses.nearest(centre, p, 40)].mean(1)
    soft /= np.linalg.norm(soft, axis=1)[:, None] + 1e-12
    new.normals_split_custom_set_from_vertices(soft.tolist())
    for m in me.materials:
        c = m.copy()
        c.name = f"{m.name}-{page}-packed"
        for q in c.node_tree.nodes:
            if q.type == "TEX_IMAGE" and q.image:
                q.image = fresh[q.image.name]
        new.materials.append(c)
    n = bpy.data.objects.new(o.name, new)
    bpy.context.scene.collection.objects.link(n)
    n.matrix_world = o.matrix_world
    for g in o.vertex_groups:
        n.vertex_groups.new(name=g.name)
    for i, j in enumerate(from_):
        for g in me.vertices[j].groups:
            if g.weight > 0.002:
                n.vertex_groups[g.group].add([i], g.weight, "REPLACE")
    for m in o.modifiers:
        if m.type == "ARMATURE":
            n.modifiers.new("skeleton", "ARMATURE").object = m.object
    n.parent, n.matrix_parent_inverse = o.parent, o.matrix_parent_inverse
    n["slim_way"], n["slim_uv"] = "ribbons", True
    print(f"SLIM {o.name}: {len(cards)} strips -> {len(lies)}, up to x{grow:.2f} as wide, {count(new)} triangles, {len(kin)} pictures on {page}")
    return n, (o.matrix_world, v, uv, cards, cut)


def under(hair, heads):
    """The whole hair painted onto the head it grows on, for what a lighter level's fewer strips leave open. `hair`: from `ribbons`; `heads`: the
    level's own parts, their materials already their own. The one the hair lies closest to is painted."""
    world, v, uv, cards, cut = hair
    v = np.array([world @ Vector(p) for p in v])
    roots = np.concatenate([c[0] for c in cards])
    found = []
    for n in heads:
        me = n.data
        colour = [q for m in me.materials if m and m.node_tree and not see_through(m) for k in m.node_tree.links if k.to_socket.name == "Base Color" for q in [k.from_node] if q.type == "TEX_IMAGE" and q.image]
        if len(colour) != 1 or not me.uv_layers:
            continue
        p = np.array([n.matrix_world @ Vector(q) for q in (coords(me) if not me.shape_keys else [k.co for k in me.shape_keys.key_blocks[0].data])])
        t = tris(me)
        tree = BVHTree.FromPolygons(p.tolist(), t.tolist())
        found.append((float(np.median([tree.find_nearest(Vector(q))[3] for q in v[roots[::20]]])), len(found), n, colour[0], p, t, tree))
    if not found:
        return None
    _, _, n, node, p, t, tree = min(found)
    me = n.data
    corner = np.empty(len(me.loop_triangles) * 3, np.int64)
    me.loop_triangles.foreach_get("loops", corner)
    flat = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers.active.uv.foreach_get("vector", flat)
    layout = flat.reshape(-1, 2)[corner].reshape(-1, 3, 2)
    places, heights, feet = np.zeros((len(v), 2)), np.full(len(v), np.inf), np.zeros((len(v), 3))
    for i in np.unique(np.concatenate([c.ravel() for c in cards])):
        q, _, f, d = tree.find_nearest(Vector(v[i]))
        a, b, c = p[t[f]]
        e1, e2, r = b - a, c - a, np.array(q) - a
        aa, ab, bb, ra, rb = e1 @ e1, e1 @ e2, e2 @ e2, r @ e1, r @ e2
        den = max(aa * bb - ab * ab, 1e-18)
        x, y = (bb * ra - ab * rb) / den, (aa * rb - ab * ra) / den
        places[i], heights[i], feet[i] = np.array([1 - x - y, x, y]) @ layout[f], d, q
    # only where hair grows, not on the brow a lock hangs over
    near = KDTree(len(roots))
    for i, k in enumerate(roots):
        near.insert(v[k], i)
    near.balance()
    head = float(np.ptp(v, 0).max())
    quads = np.concatenate([np.stack([c[:-1, 0], c[:-1, 1], c[1:, 1], c[1:, 0]], 1) for c in cards])
    grows = np.array([heights[i] < 0.07 * head and near.find(feet[i])[2] < 0.04 * head if np.isfinite(heights[i]) else False for i in range(len(v))])
    quads = quads[grows[quads].all(1)]
    if not len(quads):  # hair that stands off the head all over
        return None
    for i, m in enumerate(me.materials):  # its own from here on: the original and the other levels keep theirs
        if m and m.node_tree and node in list(m.node_tree.nodes):
            me.materials[i] = m.copy()
            node = me.materials[i].node_tree.nodes[node.name]
            break
    im = node.image
    a = np.empty(im.size[0] * im.size[1] * 4, np.float32)
    im.pixels.foreach_get(a)
    new = im.copy()
    new.name = im.name + "-hair"
    new.pixels.foreach_set(tresses.scalp(a.reshape(im.size[1], im.size[0], 4), quads, places, heights, uv, cut).ravel())
    new.update()
    new.pack()
    node.image = new
    print(f"SLIM {n.name}: the hair painted onto it, {len(quads)} pieces")
    return n


def pack(parts, margin):
    """Large pieces, tightly packed, by xatlas in its own process (it is not part of Blender). False when it is not there."""
    import subprocess
    import tempfile

    py = os.environ.get("TW_PY", "")
    if not os.path.exists(py):
        return False
    data, size = {}, int(round(6 / margin))
    for o in parts:  # a quad's halves may land in different pieces
        if any(len(p.vertices) > 3 for p in o.data.polygons):
            bm = bmesh.new()
            bm.from_mesh(o.data)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            bm.to_mesh(o.data)
            bm.free()
    for i, o in enumerate(parts):
        w = np.array(o.matrix_world)
        data[f"v{i}"] = coords(o.data) @ w[:3, :3].T
        data[f"t{i}"] = tris(o.data)
    span = max(np.ptp(np.concatenate([data[k] for k in data if k[0] == "v"]), 0).max(), 1e-9)
    for k in data:
        if k[0] == "v":
            data[k] = data[k] / span
    with tempfile.TemporaryDirectory() as t:
        np.savez(t + "/in.npz", size=size, padding=max(2, size // 512), cost=4.0, **data)
        r = subprocess.run([py, "-W", "ignore", str(Path(__file__).parent / "uvpack.py"), t + "/in.npz", t + "/out.npz"], capture_output=True, text=True, env={**os.environ, "PYTHONPATH": ""})
        print("SLIM " + (r.stdout.strip() or r.stderr.strip()[-300:]))
        if r.returncode:
            return False
        got = dict(np.load(t + "/out.npz"))
    for i, o in enumerate(parts):
        me = o.data
        me.calc_loop_triangles()
        at = np.empty(len(me.loop_triangles) * 3, np.int32)
        me.loop_triangles.foreach_get("loops", at)
        uv = np.zeros((len(me.loops), 2), np.float32)
        uv[at] = got[f"uv{i}"].reshape(-1, 2)
        me.uv_layers[0].uv.foreach_set("vector", uv.ravel())
    return True


def unfold(parts, margin):
    """Hard edges marked, cut and unfolded; every part of one picture packed together."""
    import uvs

    for o in parts:
        me = o.data
        while me.uv_layers:
            me.uv_layers.remove(me.uv_layers[0])
        me.uv_layers.new(name="UVMap")
        for p in me.polygons:
            p.use_smooth = True
        me.set_sharp_from_angle(angle=math.radians(HARD))
    if pack(parts, margin):
        return
    alone(*parts)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=margin, area_weight=0.7, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    for o in parts:
        uvs.unfold(o.data)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, margin=margin, shape_method="CONCAVE" if sum(len(o.data.polygons) for o in parts) < 60000 else "AABB")
    bpy.ops.object.mode_set(mode="OBJECT")


SOCKETS = {"colour": "Base Color", "rough": "Roughness", "metal": "Metallic", "glow": "Emission Color"}


class Showing:
    """While open, the original's materials glow with one of their own values, so a bake reads exactly that and no light."""

    def __init__(self, mats, what):
        self.mats, self.what, self.undo = mats, what, []

    def __enter__(self):
        for m in self.mats:
            t = m.node_tree
            b = next((n for n in t.nodes if n.type == "BSDF_PRINCIPLED"), None)
            out = next((n for n in t.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
            if not b or not out:
                continue
            e = t.nodes.new("ShaderNodeEmission")
            s = b.inputs[SOCKETS[self.what]]
            if s.is_linked:
                t.links.new(s.links[0].from_socket, e.inputs["Color"])
            else:
                v = s.default_value
                e.inputs["Color"].default_value = tuple(v) if hasattr(v, "__len__") else (v, v, v, 1)
            if self.what == "glow":
                e.inputs["Strength"].default_value = min(1.0, b.inputs["Emission Strength"].default_value)
            old = out.inputs["Surface"].links[0].from_socket if out.inputs["Surface"].is_linked else None
            t.links.new(e.outputs[0], out.inputs["Surface"])
            self.undo.append((t, e, old, out))

    def __exit__(self, *_):
        for t, e, old, out in self.undo:
            t.nodes.remove(e)
            if old:
                t.links.new(old, out.inputs["Surface"])


def nearest(there, reach=64):
    """For every pixel, which filled pixel is closest (jump flooding): gaps and seams take the paint next to them, never a neighbour's."""
    n = len(there)
    y, x = np.mgrid[0:n, 0:n].astype(np.int32)
    by, bx = np.where(there, y, -(1 << 14)), np.where(there, x, -(1 << 14))
    best = np.where(there, 0, 1 << 30).astype(np.int64)
    step = reach
    while step:
        for dy in (-step, 0, step):
            for dx in (-step, 0, step):
                if dy or dx:
                    to = (slice(max(dy, 0), n + min(dy, 0)), slice(max(dx, 0), n + min(dx, 0)))
                    fr = (slice(max(-dy, 0), n + min(-dy, 0)), slice(max(-dx, 0), n + min(-dx, 0)))
                    cy, cx = by[fr], bx[fr]
                    d = (cy - y[to]).astype(np.int64) ** 2 + (cx - x[to]).astype(np.int64) ** 2
                    win = d < best[to]
                    best[to] = np.where(win, d, best[to])
                    by[to], bx[to] = np.where(win, cy, by[to]), np.where(win, cx, bx[to])
        step //= 2
    ok = by >= 0
    return np.where(ok, by, y), np.where(ok, bx, x)


def placed(me, size):
    """Where each pixel of its picture lies on a mesh, and which pixels do."""
    layer, where, on = me.uv_layers.active.uv, np.zeros((size, size, 3), np.float32), np.zeros((size, size), bool)
    me.calc_loop_triangles()
    p = coords(me)
    for t in me.loop_triangles:
        a, b, c = (np.array(layer[i].vector) * size - 0.5 for i in t.loops)
        lo, hi = np.floor(np.minimum(np.minimum(a, b), c)).astype(int).clip(0, size - 1), np.ceil(np.maximum(np.maximum(a, b), c)).astype(int).clip(0, size - 1)
        whole = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(whole) < 1e-9:
            continue
        x, y = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
        v = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / whole
        w = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / whole
        ok = (v > -0.02) & (w > -0.02) & (v + w < 1.02)
        i, j, k = t.vertices
        where[y[ok], x[ok]] = (1 - v - w)[ok][:, None] * p[i] + v[ok][:, None] * p[j] + w[ok][:, None] * p[k]
        on[y[ok], x[ok]] = True
    return where, on


def beside(me, dark, paint, many=40000):
    """A picture with the `dark` pixels painted over by what lies round them on the mesh itself, wherever its layout put that."""
    where, on = placed(me, len(dark))
    good, bad = np.argwhere(on & ~dark), np.argwhere(on & dark)
    if len(good) < 100 or not len(bad):
        return paint
    good = good[np.random.default_rng(1).permutation(len(good))[: many * 4]]
    tree = KDTree(len(good))
    for i, (y, x) in enumerate(good):
        tree.insert(where[y, x], i)
    tree.balance()
    # coarse is enough for something this soft: one pixel in 16, the others go by their nearest
    out, some = paint.copy(), bad[(bad[:, 0] % 4 == 0) & (bad[:, 1] % 4 == 0)]
    some = some if len(some) > 20 else bad
    reach = 0.02 * max(float(np.ptp(coords(me), 0).max()), 1e-9)
    known = np.zeros(dark.shape, bool)
    for y, x in some:
        q = tree.find_n(where[y, x], 48)
        near = q[0][2]
        w = np.exp(-np.array([(d - near) / reach for _, _, d in q]))
        g = good[[i for _, i, _ in q]]
        out[y, x], known[y, x] = (paint[g[:, 0], g[:, 1]] * w[:, None]).sum(0) / w.sum(), True
    # a pixel between known ones takes the closest of them, never one from beside the hole
    own = nearest(known)
    out[bad[:, 0], bad[:, 1]] = out[own[0][bad[:, 0], bad[:, 1]], own[1][bad[:, 0], bad[:, 1]]]
    return out


def bake(pairs, mats, size, folder, name, bound, around=(), far=1.0, moves=False):
    """`pairs`: (original, new) parts that share one picture. `moves`: they bend, so what another part covers now may be seen in a while, or by the
    coarser shape itself (the chest under the end of a neck). Returns the finished material."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    scene.cycles.device = "CPU"
    for kind in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            if not any(d.type == kind for d in prefs.devices):
                continue
            for d in prefs.devices:
                d.use = d.type == kind
            scene.cycles.device = "GPU"
            break
        except TypeError:
            continue
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    bsdf = tree.nodes["Principled BSDF"]
    node = tree.nodes.new("ShaderNodeTexImage")
    tree.nodes.active = node
    for _, new in pairs:
        new.data.materials.clear()
        new.data.materials.append(mat)
        for p in new.data.polygons:
            p.material_index = 0
    glows = any(b.inputs["Emission Strength"].default_value > 0 and (b.inputs["Emission Color"].is_linked or max(b.inputs["Emission Color"].default_value[:3]) > 0) for m in mats for b in m.node_tree.nodes if b.type == "BSDF_PRINCIPLED")
    maps, fills, dark = {}, {}, np.zeros((1, 1), bool)
    for what in ("colour", "normal", "rough", "metal", "shade") + (("glow",) if glows else ()):
        wide = size // 2 if what == "shade" and size > 1024 else size
        # baked at twice the size and averaged down: a line thinner than a dot then fades, it does not break into dashes
        fine = 2 if wide <= 2048 else 1
        wide *= fine
        im = bpy.data.images.new(f"{name}-{what}", wide, wide, alpha=True, float_buffer=what == "normal")
        im.colorspace_settings.name = "sRGB" if what in ("colour", "glow") else "Non-Color"
        im.pixels.foreach_set(np.zeros(wide * wide * 4, np.float32))  # empty, see-through too: what stays so was never baked, and is filled from beside it
        im.update()
        node.image = im
        for old, new in pairs:
            # only what this map needs takes part: the pair, and for shade the other originals around it
            for x in scene.objects:
                x.hide_render = x is not old and x is not new and not (what == "shade" and x in around)
            alone(old, new)
            scene.cycles.samples = 32 if what == "shade" else 4
            kind = {"normal": "NORMAL", "shade": "AO"}.get(what, "EMIT")
            args = dict(type=kind, use_selected_to_active=True, cage_extrusion=bound * 0.004 * far, max_ray_distance=bound * 0.012 * far, margin=0, use_clear=False)
            if what in SOCKETS:
                with Showing(mats, what):
                    bpy.ops.object.bake(**args)
            else:
                bpy.ops.object.bake(**args)
        a = np.empty(wide * wide * 4, np.float32)
        im.pixels.foreach_get(a)
        a = a.reshape(wide, wide, 4)
        if fine == 2:
            wide //= 2
            four = a.reshape(wide, 2, wide, 2, 4)
            on = (four[..., 3:] > 0.5).astype(np.float32)
            sums = on.sum((1, 3))
            a = np.concatenate([(four[..., :3] * on).sum((1, 3)) / np.maximum(sums, 1), (sums > 0).astype(np.float32)], 2)
            if what == "normal":
                d = a[..., :3] * 2 - 1
                a[..., :3] = d / np.maximum(np.linalg.norm(d, axis=2, keepdims=True), 1e-6) * 0.5 + 0.5
        if what == "shade" and moves:  # no light at all is no crease but a place under another part: it is as light as the skin beside it
            there, dark = a[..., 3] > 0.5, (a[..., 3] > 0.5) & (a[..., 0] < 0.3)
            for _ in range(wide // 40):  # and so is the half shade round it
                dark[1:], dark[:-1] = dark[1:] | dark[:-1], dark[:-1] | dark[1:]
                dark[:, 1:], dark[:, :-1] = dark[:, 1:] | dark[:, :-1], dark[:, :-1] | dark[:, 1:]
            there &= ~dark
            a = a[nearest(there)] if there.any() else a
        elif wide not in fills:
            there = a[..., 3] > 0.5
            print(f"SLIM {there.mean() * 100:.0f}% of {what} at {wide} is baked, the rest filled from beside it")
            fills[wide] = nearest(there)
        a = a if what == "shade" and moves else a[fills[wide]]
        maps[what] = a if wide == size else a.repeat(size // wide, 0).repeat(size // wide, 1)
    for x in scene.objects:
        x.hide_render = False
    if moves and dark.any():  # the paint of a covered place was never looked at either: it gets the skin's round it
        dark = dark.repeat(size // len(dark), 0).repeat(size // len(dark), 1)
        paint = beside(pairs[0][1].data, dark, np.concatenate([maps["colour"][..., :3], maps["rough"][..., :1], maps["shade"][..., :1]], 2))
        maps["colour"][..., :3], maps["rough"][..., :3], maps["shade"][..., :3] = paint[..., :3], paint[..., 3:4], paint[..., 4:]
        maps["normal"][dark, :3] = 0.5, 0.5, 1.0
        there = nearest(~dark | placed(pairs[0][1].data, size)[1])
        maps = {k: a if k == "normal" else a[there] for k, a in maps.items()}
    tree.nodes.remove(node)
    orm = np.stack([maps["shade"][..., 0], maps["rough"][..., 0], maps["metal"][..., 0], np.ones((size, size))], 2)

    def keep(what, a, colour=False, jpg=True):
        im = bpy.data.images.new(f"{name}_{what}", size, size)
        im.colorspace_settings.name = "sRGB" if colour else "Non-Color"
        im.pixels.foreach_set(np.clip(a, 0, 1).astype(np.float32).ravel())
        im.filepath_raw = str(Path(folder) / f"{name}_{what}.{'jpg' if jpg else 'png'}")
        im.file_format = "JPEG" if jpg else "PNG"
        im.save(quality=92) if jpg else im.save()
        path = im.filepath_raw
        bpy.data.images.remove(im)
        im = bpy.data.images.load(path)
        im.colorspace_settings.name = "sRGB" if colour else "Non-Color"
        n = tree.nodes.new("ShaderNodeTexImage")
        n.image = im
        return n

    tree.links.new(keep("colour", maps["colour"], True).outputs[0], bsdf.inputs["Base Color"])
    split = tree.nodes.new("ShaderNodeSeparateColor")
    tree.links.new(keep("orm", orm).outputs[0], split.inputs[0])
    tree.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    tree.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    group = bpy.data.node_groups.get("glTF Material Output")
    if group is None:
        group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    g = tree.nodes.new("ShaderNodeGroup")
    g.node_tree = group
    tree.links.new(split.outputs["Red"], g.inputs[0])
    nm = tree.nodes.new("ShaderNodeNormalMap")
    tree.links.new(keep("normal", maps["normal"], jpg=False).outputs[0], nm.inputs["Color"])
    tree.links.new(nm.outputs[0], bsdf.inputs["Normal"])
    if glows:
        tree.links.new(keep("glow", maps["glow"], True).outputs[0], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = max(b.inputs["Emission Strength"].default_value for m in mats for b in m.node_tree.nodes if b.type == "BSDF_PRINCIPLED")
    # what a picture cannot hold is taken from the material that covers most
    for s in ("Coat Weight", "Coat Roughness", "IOR"):
        src = next((n for n in mats[0].node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if src and not src.inputs[s].is_linked:
            bsdf.inputs[s].default_value = src.inputs[s].default_value
    for k in mats[0].keys():
        if k.startswith("tw_") or k.startswith("tilewright"):
            mat[k] = mats[0][k]
    mat.use_backface_culling = all(m.use_backface_culling for m in mats)
    return mat


def keys_of(o):
    return [k.name for k in o.data.shape_keys.key_blocks] if o.data.shape_keys else []


def twin(me):
    """Which corner of the original each corner was."""
    a = np.empty(len(me.vertices), np.int32)
    me.attributes["was"].data.foreach_get("value", a)
    return a


def lighter(o, size):
    """The same pictures, no larger than this level needs."""
    for i, m in enumerate(o.data.materials):
        if not m or not m.use_nodes or not any(n.type == "TEX_IMAGE" and n.image and max(n.image.size) > size for n in m.node_tree.nodes):
            continue
        name = f"{m.name}-{size}"
        c = bpy.data.materials.get(name)
        if not c:
            c = m.copy()
            c.name = name
            for n in c.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image and max(n.image.size) > size:
                    im = bpy.data.images.get(f"{n.image.name}-{size}")
                    if not im:
                        im = n.image.copy()
                        im.name = f"{n.image.name}-{size}"
                        im.scale(size, size)
                        im.update()
                        im.pack()
                    n.image = im
        o.data.materials[i] = c


def bending(o, target):
    """A mesh with bones or face shapes. Mostly quads: whole strips are taken out (strips.py). Otherwise it is collapsed on its own, joints
    kept denser, and every weight and shape is read back from the nearest place on the original."""
    me = o.data
    c = o.copy()
    c.data = me.copy()
    bpy.context.scene.collection.objects.link(c)
    keys = [k.name for k in me.shape_keys.key_blocks[1:]] if me.shape_keys else []
    rest = coords(me) if not me.shape_keys else np.array([k.co for k in me.shape_keys.key_blocks[0].data])
    shapes = {k: np.array([d.co for d in me.shape_keys.key_blocks[k].data]) - rest for k in keys}
    names = [g.name for g in o.vertex_groups]
    w = np.zeros((len(me.vertices), len(names)))
    for v in me.vertices:
        for g in v.groups:
            w[v.index, g.group] = g.weight
    if count(me) <= target:
        return c, 0.0
    if c.data.shape_keys:
        c.shape_key_clear()
    # what the file format split along the layout is joined, or no strip could cross it; but only corners that also move alike: closed lips
    # touch exactly, and glued together they would never open again
    fine = max(max(o.dimensions) / max(o.matrix_world.to_scale()), 1e-9) * 2e-6
    sign = np.concatenate([rest / fine] + [shapes[k] / (fine * 20) for k in keys] + [w * 200], 1)
    _, first, same = np.unique(np.round(sign).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    same = same.ravel()
    c.data.attributes.new("was", "INT", "POINT").data.foreach_set("value", np.arange(len(rest), dtype=np.int32))
    bm = bmesh.new()
    bm.from_mesh(c.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.weld_verts(bm, targetmap={bm.verts[i]: bm.verts[first[g]] for i, g in enumerate(same) if first[g] != i})
    bm.to_mesh(c.data)
    bm.free()
    alone(c)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.tris_convert_to_quads(face_threshold=math.radians(70), shape_threshold=math.radians(70), uvs=True, materials=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    quads = np.mean([len(p.vertices) == 4 for p in c.data.polygons])
    old_tree = KDTree(len(rest))
    for i, p in enumerate(rest):
        old_tree.insert(p, i)
    old_tree.balance()
    way = "strips" if quads > 0.8 and keys else "collapse"
    uv_ok = False
    if way == "strips":
        import strips

        v = coords(c.data).astype(float)
        near = twin(c.data)
        layer = c.data.uv_layers.active.uv
        faces = [list(p.vertices) for p in c.data.polygons]
        tex = [np.array([layer[i].vector for i in p.loop_indices]) for p in c.data.polygons]
        extra = {("s", k): d[near] for k, d in shapes.items()}
        extra["w"] = w[near]
        move = np.max([np.linalg.norm(d[near], axis=1) for d in shapes.values()], axis=0)
        care = 1 + 2.5 * np.clip(move / max(np.percentile(move, 99), 1e-9), 0, 1)
        big = [k for k in ("jawOpen", "eyeBlinkLeft", "eyeBlinkRight", "mouthSmileLeft", "mouthPucker") if k in shapes] or keys[:4]
        size = float(np.ptp(v, 0).max())
        nv, nf, nt, nx, own, worst = strips.reduce(v / size, faces, tex, {k: (x / size if k != "w" else x) for k, x in extra.items()}, care, target, 0.02, [shapes[k][near] / size for k in big])
        new = bpy.data.meshes.new(me.name)
        new.from_pydata((nv * size).tolist(), [], nf)
        l = new.uv_layers.new(name="UVMap")
        l.uv.foreach_set("vector", np.concatenate(nt).astype(np.float32).ravel())
        for m in me.materials:
            new.materials.append(m)
        for p in new.polygons:
            p.use_smooth = True
        nw, ns, uv_ok = nx["w"], {k: nx[("s", k)] * size for k in keys}, True
    else:
        small = [j for j, k in enumerate(names) if any(f in k for f in ("Hand", "Thumb", "Index", "Middle", "Ring", "Little"))]
        hand = w[:, small].sum(1) if small else np.zeros(len(w))  # small shapes with many bends
        # hands (small shapes, many bends) and the rest one after the other, each purely by its shape and to its own share; hands that are a
        # part of their own are one piece with their wrists, and never so few that the fingers are lost
        both = 0 < np.mean(hand > 0.5) < 0.5
        if hand.any() and not both:
            target = max(target, 180 * len({names[j][:4] for j in small if w[:, j].any()}))
        for what in ("rest", "hand") if both else ("rest",):
            c.vertex_groups.clear()
            mine = np.array([(hand[old_tree.find(v.co)[1]] > 0.5) == (what == "hand") or not both for v in c.data.vertices])
            g = c.vertex_groups.new(name="thin")
            g.add(np.nonzero(mine)[0].tolist(), 1.0, "REPLACE")
            g.add(np.nonzero(~mine)[0].tolist(), 0.0, "REPLACE")
            total = count(c.data)
            its = sum(len(p.vertices) - 2 for p in c.data.polygons if mine[list(p.vertices)].any())
            want = target * (0.17 if what == "hand" else 0.83 if both else 1)
            if its <= want:
                continue
            m = c.modifiers.new("thin", "DECIMATE")
            m.ratio, m.vertex_group, m.vertex_group_factor = min((total - its + want) / total, 1), "thin", 1000.0
            bpy.ops.object.modifier_apply(modifier=m.name)
            print(f"SLIM {o.name}, {what}: {its} -> {count(c.data) - (total - its)}")
        new = c.data
        src = tris(me)
        tree = BVHTree.FromPolygons(rest.tolist(), src.tolist())
        nv = coords(new)
        nw, ns = np.zeros((len(nv), len(names))), {k: np.zeros((len(nv), 3)) for k in keys}
        inward = coords(new, "normal") * -2e-4 * float(np.linalg.norm(np.ptp(rest, 0)))  # of two sheets that touch, a corner belongs to its own
        for i, p in enumerate(nv + inward):
            q, _, f, _ = tree.find_nearest(Vector(p))
            a, b, d = rest[src[f]]
            e1, e2, r = b - a, d - a, np.array(q) - a
            aa, ab, bb, ra, rb = e1 @ e1, e1 @ e2, e2 @ e2, r @ e1, r @ e2
            den = max(aa * bb - ab * ab, 1e-18)
            s, t = np.clip((bb * ra - ab * rb) / den, 0, 1), np.clip((aa * rb - ab * ra) / den, 0, 1)
            bary = np.array([max(0, 1 - s - t), s, t])
            nw[i] = bary @ w[src[f]]
            for k in keys:
                ns[k][i] = bary @ shapes[k][src[f]]
    n = bpy.data.objects.new(o.name, new)
    bpy.context.scene.collection.objects.link(n)
    n.matrix_world = o.matrix_world
    for j, name in enumerate(names):
        g = n.vertex_groups.new(name=name)
        for i in np.nonzero(nw[:, j] > 0.002)[0]:
            g.add([int(i)], float(nw[i, j]), "REPLACE")
    if keys:
        n.shape_key_add(name="Basis", from_mix=False)
        base = coords(n.data)
        for k in keys:
            key = n.shape_key_add(name=k, from_mix=False)
            key.data.foreach_set("co", (base + ns[k]).astype(np.float32).ravel())
            key.value = 0
    for m in o.modifiers:
        if m.type == "ARMATURE":
            n.modifiers.new("skeleton", "ARMATURE").object = m.object
    n.parent, n.matrix_parent_inverse = o.parent, o.matrix_parent_inverse
    n["slim_way"], n["slim_uv"] = way, uv_ok
    bpy.data.objects.remove(c)
    return n, 0.0


def rim(me, most=0.15):
    """The corners on a mesh's open edges, a neck, a wrist, a hem. None if more than `most` of all are: that is loose strips."""
    p = coords(me)
    _, same = np.unique(np.round(p / max(float(np.ptp(p, 0).max()) * 2e-6, 1e-12)).astype(np.int64), axis=0, return_inverse=True)  # split along the layout is not open
    t = same.ravel()[tris(me)]
    e, many = np.unique(np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), axis=1), axis=0, return_counts=True)
    ends = np.unique(e[(many == 1) & (e[:, 0] != e[:, 1])])
    return np.flatnonzero(np.isin(same.ravel(), ends)) if len(ends) < most * len(np.unique(same)) else np.array([], int)


def shut(bent):
    """Parts that touched along an open edge (a body's neck round a head's) touch again: thinned each by itself, a gap can open between them that
    shows what is inside. The edge is laid back onto the other part, a hair's breadth into it. `bent`: (original, thinned) pairs."""
    place = lambda o: (lambda m, p: p @ m[:3, :3].T + m[:3, 3])(np.array(o.matrix_world), coords(o.data))  # noqa: E731
    solid = [(o, n) for o, n in bent if not any(see_through(m) for m in o.data.materials)]
    size = max((float(np.ptp(place(o), 0).max()) for o, _ in solid), default=1.0)
    for o, n in solid:
        was, now = rim(o.data), rim(n.data, 1.1)
        if not len(was) or not len(now) or n.get("slim_way") != "collapse":
            continue
        old, new = place(o)[was], place(n)
        edge = KDTree(len(old))
        for i, p in enumerate(old):
            edge.insert(p, i)
        edge.balance()
        for a, b in solid:
            if a == o:
                continue
            before = BVHTree.FromPolygons(place(a).tolist(), tris(a.data).tolist())
            touched = [before.find_nearest(Vector(p), 0.001 * size)[0] is not None for p in old]
            if np.mean(touched) < 0.1:
                continue
            after, moved = BVHTree.FromPolygons(place(b).tolist(), tris(b.data).tolist()), []
            for i in now:
                q, way, _, d = after.find_nearest(Vector(new[i]), 0.012 * size)
                if q is not None and touched[edge.find(new[i])[1]]:
                    new[i] = q - way * 0.0004 * size
                    moved.append(d)
            if moved:
                print(f"SLIM {o.name}: {len(moved)} corners of its edge laid back onto {a.name}, up to {max(moved) / size * 100:.2f}% away")
        back = np.linalg.inv(np.array(n.matrix_world))
        n.data.vertices.foreach_set("co", (new @ back[:3, :3].T + back[:3, 3]).astype(np.float32).ravel())
        n.data.update()


def tucked(bent):
    """Where two parts overlap round a joint, as a head's neck and a body's do, the one that lay below lies below again. They run a hair apart;
    thinned, each cuts through the other, and the joint gets a torn edge. `bent`: (original, thinned) pairs."""
    place = lambda o: (lambda m, p: p @ m[:3, :3].T + m[:3, 3])(np.array(o.matrix_world), coords(o.data))  # noqa: E731
    solid = [(o, n) for o, n in bent if not any(see_through(m) for m in o.data.materials) and len(rim(o.data))]
    size = max((float(np.ptp(place(o), 0).max()) for o, _ in solid), default=1.0)

    def over(points, verts, faces, edge, reach):
        """How far each point lies above that surface, along it, and the way up; nan where it is not beside it, or past its open edge."""
        tree, off, up = BVHTree.FromPolygons(verts.tolist(), faces.tolist()), np.full(len(points), np.nan), np.zeros((len(points), 3))
        for i, p in enumerate(points):
            q, way, f, d = tree.find_nearest(Vector(p), reach)
            if q is None or (d > 1e-9 and abs((Vector(p) - q).dot(way)) < 0.9 * d and edge[faces[f]].any()):
                continue
            off[i], up[i] = (Vector(p) - q).dot(way), way
        return off, up

    for o, n in solid:
        for a, b in solid:
            if a == o:
                continue
            # the edge of `o` runs round `a`, and the edge of `a`, if it has one there, is somewhere underneath
            mine, other = (np.isin(np.arange(len(x.data.vertices)), rim(x.data)) for x in (o, a))
            on = over(place(o)[mine], place(a), tris(a.data), other, 0.004 * size)[0]
            below = over(place(a)[other], place(o), tris(o.data), mine, 0.004 * size)[0]
            if (~np.isnan(on)).sum() < max(12, 0.2 * len(on)) or abs(np.nanmedian(on)) > 4e-4 * size or (~np.isnan(below)).any() and np.nanmedian(below) > -4e-4 * size:
                continue
            verts, faces, cover, end = place(b), tris(b.data), place(n), np.isin(np.arange(len(n.data.vertices)), rim(n.data, 1.1))
            was, twins, by_edge = verts.copy(), np.unique(np.round(verts / size * 1e6), axis=0, return_inverse=True)[1].ravel(), KDTree(int(end.sum()))
            for i, p in enumerate(cover[end]):
                by_edge.insert(p, i)
            by_edge.balance()
            near = np.array([i for i, p in enumerate(verts[faces].mean(1)) if by_edge.find(p)[2] < 0.06 * size], int)
            grid = np.array([(x, y, 6 - x - y) for x in range(7) for y in range(7 - x)]) / 6
            need = np.zeros(1)
            for _ in range(12 if len(near) else 0):
                off, up = over(np.einsum("sk,fkd->fsd", grid, verts[faces[near]]).reshape(-1, 3), cover, tris(n.data), end, 0.012 * size)
                need, up = np.nan_to_num(off + 6e-4 * size, nan=0.0).clip(0).reshape(len(near), -1), up.reshape(len(near), -1, 3)
                if need.max() < 2e-4 * size:
                    break
                push = np.zeros((len(verts), 4))
                for f, s in zip(*np.nonzero(need)):
                    for k in range(3):
                        by, c = need[f, s] * min(1.0, 1.5 * grid[s, k]), twins[faces[near[f], k]]
                        if by > push[c, 3]:
                            push[c] = [*(-up[f, s] * by), by]
                verts = verts + push[twins, :3]
                far = np.linalg.norm(verts - was, axis=1, keepdims=True)
                verts = was + (verts - was) * np.minimum(1, 0.012 * size / np.maximum(far, 1e-9))
            by = verts - was
            print(f"SLIM {b.name}: laid under the edge of {n.name}, moved {np.linalg.norm(by, axis=1).max() / size * 100:.2f}% at most, {need.max() / size * 100:.2f}% left")
            by = by @ np.linalg.inv(np.array(b.matrix_world))[:3, :3].T
            for data in [b.data.vertices, *(k.data for k in (b.data.shape_keys.key_blocks if b.data.shape_keys else []))]:
                old = np.zeros(len(by) * 3, np.float32)
                data.foreach_get("co", old)
                data.foreach_set("co", old + by.astype(np.float32).ravel())
            b.data.update()


def stand_in(o, most=400000):
    """A raw generated surface has millions of triangles. The thinning works on a light copy (its error is far below what the budget costs);
    colour and small forms are still read off the original, and the result is measured against the original."""
    if count(o.data) <= 2 * most:
        return o
    o.data.polygons.foreach_set("use_smooth", np.ones(len(o.data.polygons), bool))
    c = o.copy()
    c.data = o.data.copy()
    bpy.context.scene.collection.objects.link(c)
    while c.data.color_attributes:
        c.data.color_attributes.remove(c.data.color_attributes[0])
    alone(c)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=max(o.dimensions) * 1e-6)
    bpy.ops.object.mode_set(mode="OBJECT")
    m = c.modifiers.new("light", "DECIMATE")
    m.ratio = most / count(c.data)
    bpy.ops.object.modifier_apply(modifier=m.name)
    c.hide_render = True
    lap(f"{o.name}: {count(o.data)} triangles, stand-in of {count(c.data)}")
    return c


def cloud(obs, many=60000, light=None):
    """Points spread evenly over a model's surface, in the world. `light`: stand-ins that answer for the surface where the original is huge."""
    P, A = [], []
    for o in obs:
        w = np.array(o.matrix_world)
        v = coords(o.data) @ w[:3, :3].T + w[:3, 3]
        t = v[tris(o.data)]
        P.append(t)
        A.append(np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1))
    t, a = np.concatenate(P), np.concatenate(A)
    rng = np.random.default_rng(3)
    i = rng.choice(len(a), many, p=a / a.sum())
    r1, r2 = np.sqrt(rng.random(many)), rng.random(many)
    pts = t[i, 0] * (1 - r1)[:, None] + t[i, 1] * (r1 * (1 - r2))[:, None] + t[i, 2] * (r1 * r2)[:, None]
    if light:
        flat = np.concatenate([(coords(o.data) @ np.array(o.matrix_world)[:3, :3].T + np.array(o.matrix_world)[:3, 3])[tris(o.data)] for o in light])
        flat = flat.reshape(-1, 3)
    else:
        flat = t.reshape(-1, 3)
    return pts, BVHTree.FromPolygons(flat.tolist(), np.arange(len(flat)).reshape(-1, 3).tolist()), t


def outline(t, d, lo, size, n=256):
    """The model's shadow along d, as a picture of n x n (triangles filled by sampling)."""
    x = np.cross((0, 0, 1) if abs(d[2]) < 0.9 else (1, 0, 0), d)
    x /= np.linalg.norm(x)
    y = np.cross(d, x)
    im = np.zeros((n, n), bool)
    p = np.stack([(t - lo) @ x, (t - lo) @ y], 2) / size * n * 0.98 + n / 2
    side = np.ceil(np.ptp(p, axis=1).max(1)).astype(int) + 1
    for s in np.unique(np.minimum(side, 200)):
        q = p[np.minimum(side, 200) == s]
        k = int(s) + 1
        a, b = np.meshgrid(np.linspace(0, 1, k), np.linspace(0, 1, k))
        ok = a + b <= 1.0001
        a, b = a[ok], b[ok]
        for part in np.array_split(q, max(1, len(q) * len(a) // 2000000)):
            z = part[:, 0, None] * (1 - a - b)[None, :, None] + part[:, 1, None] * a[None, :, None] + part[:, 2, None] * b[None, :, None]
            z = np.clip(z.reshape(-1, 2).astype(int), 0, n - 1)
            im[z[:, 1], z[:, 0]] = True
    return im


def visible(old):
    """Which of the measuring points can be seen from outside."""
    a, tree = old[:2]
    size, ok = float(np.linalg.norm(np.ptp(a, 0))), np.zeros(len(a), bool)
    ways = sphere(26) * size
    for i, p in enumerate(a[:20000]):
        q, n, _, _ = tree.find_nearest(Vector(p))
        for d in ways:
            side = n if n.dot(Vector(d)) > 0 else -n
            if tree.ray_cast(q + side * size * 2e-4, Vector(d))[0] is None:
                ok[i] = True
                break
    return ok


def measure(old, new):
    a, ta, fa = old[:3]
    if len(old) > 3:
        a = a[old[3]]
    b, tb, fb = cloud(new)
    lo, hi = a.min(0), a.max(0)
    size = float(np.linalg.norm(hi - lo))
    out = np.array([tb.find_nearest(Vector(p))[3] for p in a[:20000]])
    back = np.array([ta.find_nearest(Vector(p))[3] for p in b[:20000]])
    both = np.concatenate([out, back]) / size * 100
    same = []
    for d in sphere(14):
        x, y = outline(fa, d, (lo + hi) / 2, size), outline(fb, d, (lo + hi) / 2, size)
        same.append((x & y).sum() / max((x | y).sum(), 1))
    return {"meanErrorPercent": round(float(both.mean()), 4), "error99Percent": round(float(np.percentile(both, 99)), 4), "worstErrorPercent": round(float(both.max()), 3), "sizeMetres": round(size, 3), "outlineMatchMean": round(float(np.mean(same)), 4), "outlineMatchWorst": round(float(np.min(same)), 4)}


def export(objects, extra, path):
    # Rebaking replaces texture slots; strip stale dirt-mask indices copied from pre-baked materials so GLBs never point past `textures.length`.
    for obj in objects:
        for mat in getattr(getattr(obj, "data", None), "materials", ()) or ():
            if mat and "tilewrightDirt" in mat:
                del mat["tilewrightDirt"]
    alone(*objects, *extra)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", use_selection=True, export_yup=True, export_skins=True, export_morph=True, export_morph_normal=True, export_tangents=False, export_animations=bool(extra), export_animation_mode="NLA_TRACKS", export_extras=True, export_image_format="AUTO")


def clips_in_order(path):
    """The importer turns the list of clips round; players start with the first, so it goes back to how the file had it."""
    import struct

    raw = open(path, "rb").read(20)
    if raw[:4] != b"glTF":
        return
    head = json.loads(open(path, "rb").read(20 + struct.unpack("<I", raw[12:16])[0])[20:])
    want = [a.get("name") for a in head.get("animations", [])]
    for o in bpy.data.objects:
        if not o.animation_data or len(o.animation_data.nla_tracks) < 2:
            continue
        tracks = o.animation_data.nla_tracks
        have = [(t.name, [(s.name, int(s.frame_start), s.action, s.action_slot) for s in t.strips if s.action]) for t in tracks]
        for t in list(tracks):
            tracks.remove(t)
        o.animation_data.action = None
        for name, strips_ in sorted(have, key=lambda x: want.index(x[0]) if x[0] in want else 99):
            t = tracks.new()
            t.name = name
            for n, at, action, slot in strips_:
                s = t.strips.new(n, at, action)
                if slot:
                    s.action_slot = slot


def main(job):
    if job.get("python"):
        os.environ["TW_PY"] = job["python"]
    out = Path(job["out"])
    out.mkdir(parents=True, exist_ok=True)
    name = job.get("name") or Path(job["model"]).stem
    kind, use = job.get("kind", "prop"), job.get("use", "normal")
    budget = job.get("triangles") or PRESETS.get(kind, PRESETS["prop"])[use]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=job["model"], disable_bone_shape=True)
    for o in list(bpy.data.objects):
        if o.name.startswith("Icosphere") and not o.users_collection[0].name.startswith("Scene"):
            bpy.data.objects.remove(o)
    clips_in_order(job["model"])
    everything = [o for o in bpy.context.scene.objects if o.type == "MESH" and len(o.data.polygons)]
    orig_wood = [o for o in everything if not cutout(o)]
    orig_anchor = orig_wood or everything
    orig_min_z = min(min((o.matrix_world @ v.co).z for v in o.data.vertices) for o in orig_anchor) if orig_anchor else 0.0
    empties = [o for o in bpy.context.scene.objects if o.type != "MESH"]
    for m in {o.data for o in everything}:
        corner_colours(m)
    bones = [o for o in everything if o.data.shape_keys or any(m.type == "ARMATURE" for m in o.modifiers)]
    first, copies = {}, {}
    for o in everything:
        if o in bones:
            continue
        if o.data.name in first:
            copies.setdefault(first[o.data.name].name, []).append(o)
        else:
            first[o.data.name] = o
    still = list(first.values())
    before = sum(count(o.data) for o in everything)
    report = {"model": str(job["model"]), "kind": kind, "use": use, "budget": budget, "before": before, "parts": len(everything), "lods": []}
    lap(f"{name}: {before} triangles in {len(everything)} parts, budget {budget}")
    light = {o.name: stand_in(o) for o in still}
    huge = any(light[o.name] is not o for o in still)
    original = cloud(everything, light=[light.get(o.name, o) for o in everything] if huge else None)  # before anything is taken apart
    if len(original[2]) <= 400000 or huge:  # a hidden inner skin that was dropped is not an error
        original = original[:3] + (visible(original),)
    # a part made of several materials: the see-through ones go their own way
    solid, clear, cards = [], [], []
    for o in still:
        kinds = {see_through(m) for m in o.data.materials} or {None}
        if len(kinds) > 1 and light[o.name] is o:
            alone(o)
            before_ = set(bpy.context.scene.objects)
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.separate(type="MATERIAL")
            bpy.ops.object.mode_set(mode="OBJECT")
            pieces = [o] + [p for p in bpy.context.scene.objects if p not in before_]
        else:
            pieces = [o]
        for p in pieces:
            used = {p.data.materials[i] if i < len(p.data.materials) else None for i in {q.material_index for q in p.data.polygons}}
            k = next((see_through(m) for m in used if see_through(m)), None)
            p["slim_of"] = o.name
            (cards if k == "cut" else clear if k else solid).append(p)
    body = {o.name: light.get(o.name, o) for o in solid}  # a part taken apart by material is its own stand-in
    seen = outside([body[o.name] for o in solid] + clear) if solid or clear else {}
    lap("looked from outside")
    share = {o.name: 1 + len(copies.get(o["slim_of"], [])) for o in solid + clear}
    total = {"solid": sum(count(o.data) * share[o.name] for o in solid), "clear": sum(count(o.data) for o in clear), "cards": sum(count(o.data) for o in cards), "bones": sum(count(o.data) for o in bones)}
    for level, k in enumerate(job.get("lods", [1.0, 0.4, 0.12])):
        goal = budget * k
        far = min(3.0, max(1.0, (1 / k) ** 0.5))  # a coarser copy lies further from the original
        size = max(256, int(job.get("texture", 2048)) >> (0 if k > 0.6 else 1 if k > 0.2 else 2))
        # clear glass and the like may use at most a tenth; the others share by what they had
        weight = {"solid": total["solid"] ** 0.8, "clear": min(total["clear"], 0.1 * before) ** 0.8, "cards": total["cards"] ** 0.8, "bones": total["bones"] ** 0.8}
        part = {n: goal * w / max(sum(weight.values()), 1) for n, w in weight.items()}
        made, moved, pairs = [], [], []
        if solid:
            # copies count too: a wheel seen four times is paid for four times
            multi = total["solid"] / max(sum(count(o.data) for o in solid), 1)
            new = thin([body[o.name] for o in solid], part["solid"] / multi, seen)
            pairs += list(zip(solid, new))
        if clear:
            made += thin(clear, max(part["clear"], 60), seen)
            for o, n in zip(clear, made):
                n["slim_of"] = o["slim_of"]
        for o in cards:
            c = leaves(o, part["cards"] * count(o.data) / total["cards"])
            lighter(c, size)
            c["slim_of"] = o["slim_of"]
            made.append(c)
        bent, hairs = [], []
        for o in sorted(bones, key=lambda o: count(o.data)):
            share_ = part["bones"] * count(o.data) / total["bones"]
            n, hair = ribbons(o, share_, size) or (bending(o, share_)[0], None)
            hairs += [hair] if hair else []
            bent.append((o, n))
        shut(bent)
        tucked(bent)
        lap(f"level {level}: thinned to {sum(count(n.data) * share.get(o.name, 1) for o, n in pairs) + sum(count(n.data) for n in made) + sum(count(n.data) for _, n in bent)}")
        # bent parts that kept no layout of their own get a new one and their own pictures; hair and other cut-out sheets keep theirs
        fresh = [(o, n) for o, n in bent if n.get("slim_way") == "collapse" and count(n.data) < count(o.data) and not any(see_through(m) for m in o.data.materials)]
        rigs = [x for x in bpy.data.objects if x.type == "ARMATURE"]
        for r in rigs:
            r.data.pose_position = "REST"
        for part_index, (o, n) in enumerate(fresh):
            unfold([n], 6 / size)
            old_mats = [m for m in o.data.materials if m]
            bake([(o, n)], old_mats, size, out, f"{name}-part{part_index}-lod{level}", float(np.linalg.norm(o.dimensions)), set(everything), far, True)
            lap(f"level {level}: {o.name} baked at {size}")
        for r in rigs:
            r.data.pose_position = "POSE"
        if pairs:
            unfold([n for _, n in pairs], 6 / size)
            mats = sorted({m for o, _ in pairs for m in o.data.materials if m}, key=lambda m: -sum(p.area for o, _ in pairs for p in o.data.polygons if p.material_index < len(o.data.materials) and o.data.materials[p.material_index] == m))
            bound = max(float(np.linalg.norm(o.dimensions)) for o, _ in pairs)
            bake(pairs, mats, size, out, f"{name}-lod{level}", bound, set(everything), far)
            for o, n in pairs:
                n["slim_of"] = o["slim_of"]
            made += [n for _, n in pairs]
            lap(f"level {level}: baked at {size}")
        # parts that were taken apart by material come together again, under their own names and in their own places
        final = []
        for o in still:
            mine = [n for n in made if n.get("slim_of") == o.name]
            if not mine:
                continue
            alone(*mine)
            if len(mine) > 1:
                bpy.ops.object.join()
            n = bpy.context.view_layer.objects.active
            made = [x for x in made if x not in mine]
            n.parent, n.matrix_parent_inverse = o.parent, o.matrix_parent_inverse
            n["slim_named"] = o.name
            final.append(n)
            for c in copies.get(o.name, []):
                d = bpy.data.objects.new(c.name, n.data)
                bpy.context.scene.collection.objects.link(d)
                d.parent, d.matrix_parent_inverse, d.matrix_basis = c.parent, c.matrix_parent_inverse, c.matrix_basis
                d["slim_named"] = c.name
                final.append(d)
        packed = {n for _, n in bent if n.get("slim_way") == "ribbons"}
        for o, n in bent:
            n["slim_named"] = o.name
            final.append(n)
        bpy.context.view_layer.update()
        # Keep reduced vegetation LODs (especially LOD2) grounded at orig_min_z in world space without double-shifting children.
        if kind == "vegetation" and not bones and final:
            wood_parts = [n for n in final if n.get("slim_way") != "leaves" and not cutout(n) and len(n.data.vertices) > 0]
            anchor_parts = wood_parts or [n for n in final if len(n.data.vertices) > 0]
            if anchor_parts:
                lod_min_z = min(min((n.matrix_world @ v.co).z for v in n.data.vertices) for n in anchor_parts)
                dz = orig_min_z - lod_min_z
                if abs(dz) > 1e-4:
                    final_set = set(final)
                    for n in final:
                        if n.parent not in final_set:
                            mw = n.matrix_world.copy()
                            mw.translation.z += dz
                            n.matrix_world = mw
                    bpy.context.view_layer.update()
        facts = {"level": level, "triangles": sum(count(n.data) for n in final), "texture": size, **measure(original, final)}
        names = {}
        for n in final:  # the original steps aside while the new one takes its name
            o = bpy.data.objects.get(n["slim_named"])
            if o and o is not n:
                names[o] = o.name
                o.name = "was " + o.name
            n.name = n["slim_named"]
            facts.setdefault("ways", {})[n.name] = n["slim_way"] if "slim_way" in n else "collapse and bake"
            facts.setdefault("parts", {})[n.name] = count(n.data)
            for key in ("slim_of", "slim_named", "slim_way", "slim_uv"):
                if key in n:
                    del n[key]
        for o, n in bent:
            if (o, n) not in fresh and n not in packed:
                lighter(n, min(4096, size * 2) if keys_of(o) and "eye" in " ".join(keys_of(o)).lower() and count(o.data) > 6000 else size)
        for hair in hairs:
            under(hair, [n for _, n in bent if n not in packed])
        for r in rigs:  # the file starts in the rest pose, not in a clip's first moment
            r.data.pose_position = "POSE"
            for b in r.pose.bones:
                b.matrix_basis.identity()
        path = out / f"{name}-lod{level}.glb"
        export(final, empties, path)
        facts.update(file=str(path), megabytes=round(path.stat().st_size / 1e6, 2))
        report["lods"].append(facts)
        lap(f"level {level}: {facts['triangles']} triangles, mean error {facts['meanErrorPercent']}%, outlines {facts['outlineMatchMean']}")
        for n in final:
            bpy.data.objects.remove(n)
        for o, was in names.items():
            o.name = was
    Path(job["report"]).write_text(json.dumps(report, indent=1))


START = time.time()
if __name__ == "__main__":
    main(json.load(open(sys.argv[sys.argv.index("--") + 1])))
    print("SLIM DONE")
