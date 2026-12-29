# SPDX-License-Identifier: GPL-3.0-or-later
"""One garment made for one body: cut to it, dropped onto it, thinned, painted, and written with that body's own skeleton."""

import os

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

from character import geometry as g
from character import sdf, textures
from face.maths import triangles, vertex_normals

from . import finish, glb, hang, paint
from . import style as styles
from .figure import FINGERS, Figure, Skin, outside
from .tailor import Tailor

# layer: what lies over what. slot: two garments of one slot cannot be worn together. gap: how far it stays off the skin while it falls.
KINDS = {
    "t-shirt": dict(layer=30, slot="top", colour="#c9ccce", triangles=6500, thick=1.3, wide=16, gap=3.0, mass=0.02, tension=30, bend=5, loose=0.01),
    "shirt": dict(layer=30, slot="top", colour="#7e8fa3", triangles=8000, thick=1.3, wide=16, gap=3.0, mass=0.02, tension=30, bend=5, loose=0.01),
    "trousers": dict(layer=20, slot="legs", colour="#2c3a52", triangles=7500, thick=2.0, wide=18, gap=2.5, mass=0.04, tension=45, bend=9, loose=0.01),
    "shorts": dict(layer=20, slot="legs", colour="#6d6a58", triangles=4500, thick=2.0, wide=18, gap=2.5, mass=0.04, tension=45, bend=9, loose=0.03),
    "jacket": dict(layer=40, slot="outer", colour="#4c4a34", triangles=10000, thick=3.0, wide=26, gap=9.0, mass=0.05, tension=50, bend=26, loose=0.0),
    "boots": dict(layer=10, slot="feet", colour="#452a1b", triangles=8000, thick=4.0, wide=30, gap=0.0),
}
FABRICS = {"jacket": ("canvas", "leather")}
REGIONS = {
    "torso": ("spine", "chest", "upperChest", "leftShoulder", "rightShoulder"), "hips": ("hips",), "upperArms": ("leftUpperArm", "rightUpperArm"), "lowerArms": ("leftLowerArm", "rightLowerArm"),
    "upperLegs": ("leftUpperLeg", "rightUpperLeg"), "lowerLegs": ("leftLowerLeg", "rightLowerLeg"), "feet": ("leftFoot", "rightFoot", "leftToes", "rightToes"),
}
JOINTS = ("hips", "neck", "leftUpperArm", "leftLowerArm", "leftHand", "leftUpperLeg", "leftLowerLeg", "leftFoot")  # by which a body is known again
LEVELS = (1.0, 0.4, 0.13)


class Fitting:
    """A body, measured once for every garment made for it."""

    def __init__(self, path, style=None, drawing=None, wearer=None):
        self.body = glb.Body(path)
        self.figure = f = Figure(self.body)
        self.style = styles.of_wearer(self.body, f)
        top = max(float(v[:, 1].max()) for v, _, _ in self.body.parts.values())
        tall = max(top - float(self.body.head["neck"][1]), 1.0)
        if style:
            self.style = styles.named(self.style, style, tall)
        elif wearer and not self.style.real:  # what a file cannot say of its own style: how strong its colours may be, how they are laid on
            line, how = (self.style.outline, self.style.ink), self.style.said
            self.style = styles.named(self.style, wearer, tall)
            (self.style.outline, self.style.ink), self.style.said = line, how
        if drawing:
            self.style = styles.drawn(self.style, drawing, tall)
        self.skinned = lambda k: glb.moved(f.verts, f.weights, f.apart(k))  # noqa: E731
        self.spread = self.skinned(1.0)
        self.skin = Skin(self.spread, f.pieces, self.spread.min(0) - 60, self.spread.max(0) + 60)
        self.poses = self.clear = None
        self.rest = BVHTree.FromPolygons(f.verts.tolist(), f.tris.tolist())

    def moments(self):
        """A few moments of each way it moves: (pose, the skin then)."""
        if self.poses is None:
            f, self.poses = self.figure, []
            for name in ("walk", "run"):
                clip = next((c for c in self.body.clips if c.lower().split("_")[0] == name), None)
                for k in (0, 0.2, 0.4, 0.6, 0.8) if clip else ():
                    pose = f.sized(self.body.moment(clip, k))
                    self.poses.append((pose, glb.moved(f.verts, f.weights, pose)))
        return self.poses

    def tailor(self):
        t = Tailor(self.figure, self.figure.apart(1.0), self.skin, self.spread, self.style.cloth["cell"])
        return t

    def arms_clear(self, room=90.0):
        """How far apart the arms stay while cloth is hung; 0 is as they are at rest. Between a stout body's elbows and flanks there is no room for a
        sleeve and a jacket's side as well, and the arms would pinch it."""
        if self.clear is None:
            f = self.figure
            arm = f.share(f.weights, *(s + b for s in f.sides for b in ("LowerArm", "Hand", *FINGERS)))
            upper = f.share(f.weights, *(s + "UpperArm" for s in f.sides))
            mine, trunk = np.nonzero(arm > 0.5)[0][::5], f.tris[(arm + upper)[f.tris].max(1) < 0.3]

            def between(k):
                skin = self.skinned(k)
                tree = BVHTree.FromPolygons(skin.tolist(), trunk.tolist())
                return np.percentile([tree.find_nearest(p)[3] for p in skin[mine].tolist()], 1)

            self.clear = next((k for k in (0.0, 0.1, 0.2, 0.3, 0.4) if between(k) >= room), 0.5) if len(mine) and len(trunk) else 0.0
        return self.clear

    def off(self, points, least, groups=()):
        """No corner nearer to the skin than `least`. `groups`: what each corner goes with, as in Garment.groups. That skin has the last word: cloth
        that a thick arm presses on would be pushed out of the arm and into the hip."""
        f, out = self.figure, points.copy()
        around = [(None, self.rest, f.tris), *((mine, BVHTree.FromPolygons(f.verts.tolist(), f.tris[of].tolist()), f.tris[of]) for mine, of in groups if mine.any())]
        for mine, tree, tris in around:
            tri = f.verts[tris]
            for i in range(len(points)) if mine is None else np.nonzero(mine)[0]:
                p = out[i].tolist()
                at, n, _, d = tree.find_nearest(p, 60.0)
                if at is None:
                    continue
                side = outside(tree, tri, p, at, n, d)
                if side < 0 or d < least:
                    out[i] = np.array(at) + np.array(n) * least if side < 0 or d < 1e-6 else np.array(at) + (out[i] - np.array(at)) * (least / d)
        return out


def cut(t, kind, options):
    """(grown corners, faces, settings of each corner that is no plain cloth)."""
    o = options
    if kind in ("t-shirt", "shirt"):
        long = o.get("sleeves", 0.36 if kind == "t-shirt" else 0.97)
        ease = 14 + 10 * o.get("loose", 0)
        return t.top(ease=ease, sleeve=long, hem=o.get("hem", 10), close=5, sleeve_ease=(8, 15 if long < 0.6 else 14), wide=8 + 12 * o.get("neck", 0.3), drop=6 + 50 * o.get("neck", 0.3) ** 2)
    if kind in ("trousers", "shorts"):
        return t.trousers(ease=(8 if kind == "trousers" else 12) + 12 * o.get("loose", 0), length=1.0 if kind == "trousers" else o.get("length", 0.42), hem=60.0 + 12 * o.get("loose", 0) if kind == "trousers" else 0.0)
    return t.top(ease=28 + 12 * o.get("loose", 0), sleeve=o.get("sleeves", 0.99), hem=o.get("hem", 45), close=15, sleeve_ease=(17, 22), stand=46, slit=(1.3 * t.voxel, 1.3 * t.voxel + 48 * o.get("open", 1.0)))  # coarse cloth needs a wider gap, or its two edges touch


def pressed(verts, faces, wide=26.0, rounds=14):
    """Every hem runs smoothly: its edge as a line, and the cloth beside it with it."""
    rings = [r for r in finish.loops(faces) if len(r) > 12]
    edge = [v for r in rings for v in r]
    if not edge:
        return verts
    border = np.array([(a, b) for a, b in finish._boundary(faces)])
    line = sdf.smooth(verts, np.concatenate([border, border[:, ::-1]]), rounds, 0.5)
    moved = np.zeros_like(verts)
    moved[edge] = (line - verts)[edge]
    near = np.clip(1 - finish.walk(verts, faces, edge, 2 * wide) / wide, 0, 1)
    pairs = sdf.neighbours(faces, len(verts))
    hold = np.zeros(len(verts), bool)
    hold[edge] = True
    calm = sdf.smooth(verts + moved, pairs, 8, 0.5, hold)
    return verts + (calm - verts) * near[:, None]


def named_edges(kind, t, grown, faces):
    """{opening: its corners}, told apart by where they are."""
    rings = [r for r in finish.loops(faces) if len(r) > 12]
    mid = [grown[r].mean(0) for r in rings]
    out = {}
    if kind == "boots":
        return {"top": [v for r in rings for v in r]}
    if kind == "jacket":
        big = max(range(len(rings)), key=lambda i: len(rings[i]))
        out["open"] = rings[big]
    elif kind in ("trousers", "shorts"):
        big = max(range(len(rings)), key=lambda i: mid[i][1])
        out["waist"] = rings[big]
    else:
        middle = sorted(range(len(rings)), key=lambda i: abs(mid[i][0]))[:2]
        big = max(middle, key=lambda i: mid[i][1])
        out["neck"] = rings[big]
        out["hem"] = rings[min(middle, key=lambda i: mid[i][1])]
    for i, r in enumerate(rings):
        if not any(r is x for x in out.values()):
            side = "leftCuff" if mid[i][0] > 0 else "rightCuff"
            out[side] = out.get(side, []) + r
    return out


def panels(kind, t, grown, faces, extra):
    """Which pattern piece each face is cut from."""
    mid = np.array([grown[f].mean(0) for f in faces])
    if kind == "boots":
        up = g.vertex_normals(grown, faces)
        sole = np.array([extra["sole"][f[0]] for f in faces]).astype(int)
        side = np.array([extra["side"][f[0]] > 0 for f in faces]).astype(int)
        ankle = np.where(side[:, None] == 1, t.at["leftFoot"][None], t.at["rightFoot"][None])
        n = np.array([up[f].mean(0) for f in faces])
        inside = (mid[:, 0] - ankle[:, 0] > 0).astype(int)
        tread = (n[:, 1] < -0.6).astype(int) + 2 * (n[:, 1] > 0.6)
        return side * 100 + np.where(sole, 10 + tread, inside)
    front = mid[:, 2] > np.interp(mid[:, 1], t.spine[:, 1], t.spine[:, 2])
    if kind in ("trousers", "shorts"):
        line = np.where(mid[:, 1] > t.crotch, np.interp(mid[:, 1], t.spine[:, 1], t.spine[:, 2]), np.interp(mid[:, 1], t.leg["left"].points[::-1, 1], t.leg["left"].points[::-1, 2]))
        return (mid[:, 0] > 0).astype(int) * 2 + (mid[:, 2] > line)
    sleeve = paint.armhole(t, mid) > 0
    out = np.where(sleeve, 10, front.astype(int))
    for s, x in t.figure.sides.items():
        # a sleeve is two pieces, an upper and an under one, all the way down the bent arm
        points, far, under = t.arm[s].points, np.full(len(mid), np.inf), np.zeros(len(mid), bool)
        for a, b in zip(points, points[1:]):
            u = b - a
            k = np.clip((mid - a) @ u / (u @ u), 0, 1)
            d = np.linalg.norm(mid - a - k[:, None] * u, axis=1)
            across = np.cross(u, [0, 0, 1.0])
            under = np.where(d < far, (mid - a) @ (across * np.sign(-across[1])) > 0, under)
            far = np.minimum(far, d)
        out = np.where(sleeve & (mid[:, 0] * x > 0), 10 + 2 * (x > 0) + under, out)
    if kind == "jacket":
        out = np.where(~sleeve & front, np.where(mid[:, 0] > 0, 1, 2), out)
    return out


def tidy(faces, panel, rounds=3):
    """Pattern pieces without crumbs: a face goes with most of its neighbours."""
    edges = {}
    for i, f in enumerate(faces):
        for a, b in zip(f, [*f[1:], f[0]]):
            edges.setdefault((min(a, b), max(a, b)), []).append(i)
    near = [[] for _ in faces]
    for q in edges.values():
        if len(q) == 2:
            near[q[0]].append(q[1]), near[q[1]].append(q[0])
    panel = np.array(panel)
    for _ in range(rounds):
        was = panel.copy()
        for i, q in enumerate(near):
            other = [was[j] for j in q]
            best = max(set(other), key=other.count) if other else was[i]
            if other.count(best) * 2 > len(q) and other.count(was[i]) < 2:
                panel[i] = best
    return panel


def apart_from_arms(verts, faces, sleeve, weights, pose, trunk, arms, room, rounds=4, gap=4.0):
    """The body of a garment pushed in from the arms that hang down into it, in their sleeves or bare: cloth does not go through cloth, and a wide
    skirt would come out on the other side of the arm. `pose`: how the arms really hang. `trunk`, `arms`: the skin of both then. `room`: how much is left
    over the trunk for what is worn below."""
    now = glb.moved(verts, weights, pose)
    pairs, out = sdf.neighbours(faces, len(verts)), np.zeros((len(verts), 3))
    whole = sleeve[np.array([f[0] for f in faces])] & sleeve[np.array([f[1] for f in faces])] & sleeve[np.array([f[2] for f in faces])]
    skin, of = arms
    for side in (1, -1):
        cloth = [list(f) for f, w in zip(faces, whole) if w and now[f[0], 0] * side > 0]
        mine = of[skin[of[:, 0], 0] * side > 0]
        high = skin[mine[:, 0], 1]
        bare = (mine[high < high.max() - 0.34 * np.ptp(high)] + len(now)).tolist() if len(mine) else []  # from above the elbow down; the pit is the sleeve's
        if not cloth and not bare:
            continue
        both = np.concatenate([now, skin])
        arm = both[np.unique(np.concatenate(cloth + bare))]
        tree = BVHTree.FromPolygons(both.tolist(), cloth + bare)
        top = both[np.unique(np.concatenate(cloth))][:, 1] if cloth else arm[:, 1]
        below_pit = top.max() - 0.3 * np.ptp(top) if room > 20 else high.max() - 0.34 * np.ptp(high) if bare else top.min()
        near = np.nonzero(~sleeve & (now[:, 0] * side > 0) & (now[:, 1] < below_pit) & (now[:, 1] > arm[:, 1].min() - 20))[0]
        for _ in range(rounds):
            need = np.zeros(len(verts))
            for i in near:
                p = now[i] + out[i]
                far, at = 0.0, p.copy()
                for _ in range(6):  # through both walls of the sleeve, and every fold of it
                    hit = tree.ray_cast(at.tolist(), (-side, 0.0, 0.0), 260.0)
                    if hit[0] is None:
                        break
                    far = max(far, abs(hit[0][0] - p[0]) + gap)
                    at = np.array(hit[0]) - np.array([side * 0.5, 0, 0])
                if far:
                    below = trunk.ray_cast(p.tolist(), (-side, 0.0, 0.0), 300.0)
                    far = min(far, max(below[3] - room, 0.0)) if below[0] is not None else 0.0 if p[0] * side - far <= 0 else far
                need[i] = far if far <= 170 else 0
            if need.max() < 0.5:
                break
            # those around go with them, less and less
            calm = need
            for _ in range(8):
                calm = np.maximum(need, sdf.smooth(np.column_stack([calm, calm, calm]), pairs, 3, 0.5)[:, 0])
            calm[sleeve] = 0
            for i in np.nonzero(calm > 0.5)[0]:  # nobody into the ribs, those that only go along neither: an arm that lies against them leaves no room
                hit = trunk.ray_cast((now[i] + out[i]).tolist(), (-side, 0.0, 0.0), 300.0)
                calm[i] = min(calm[i], max(hit[3] - room, 0.0)) if hit[0] is not None else 0.0 if need[i] < 0.5 else calm[i]
            out[:, 0] -= side * calm
    return verts + out


def uncrushed(verts, grown, faces, rounds=30):
    """Cloth crushed into itself, in an armpit above all, eased flat: folds that deep are only a crumple, and show their inside when the arm moves.
    What hangs in ordinary folds stays."""
    pairs = sdf.neighbours(faces, len(verts))
    long = lambda v: np.linalg.norm(v[pairs[:, 0]] - v[pairs[:, 1]], axis=1)  # noqa: E731
    a = np.array([f[:3] for f in faces])
    up = vertex_normals(verts, a)
    # its own neighbours face the other way, or have come much too near
    count = np.maximum(np.bincount(pairs[:, 0], minlength=len(verts)), 1)
    turned = np.bincount(pairs[:, 0], (up[pairs[:, 0]] * up[pairs[:, 1]]).sum(1) < 0.2, len(verts)) / count
    near = np.bincount(pairs[:, 0], long(verts) / np.maximum(long(grown), 1e-6), len(verts)) / count
    bad = ((turned > 0.2) | (near < 0.55)).astype(float)
    much = np.clip(sdf.smooth(np.column_stack([bad] * 3), pairs, 6, 0.5)[:, :1] * 3, 0, 1)
    for _ in range(rounds):
        verts = verts + (sdf.smooth(verts, pairs, 1, 0.5) - verts) * much
    return verts


class Garment:
    def __init__(self, fitting, kind, options, seed=1, log=print):
        self.fit, self.kind, self.how, self.options, self.seed = fitting, kind, KINDS[kind], options, seed
        self.t = t = fitting.tailor()
        style, f = fitting.style, fitting.figure
        self.lift = 0.0
        self.extra = {}
        every = lambda *n: {b for b in f.body.bones if b.startswith(n)}  # noqa: E731
        if kind == "boots":
            verts, faces, sole, side = [], [], [], []
            shaft, thick = 105.0 if options.get("height") is None else 40 + 220 * options["height"], 22.0
            for s, x in f.sides.items():
                up, under, _ = t.boot(s, shaft=shaft, sole=thick)
                for is_sole, (v, q) in enumerate((up, under)):
                    faces += [[i + sum(map(len, verts)) for i in p] for p in q]
                    verts.append(v), sole.append(np.full(len(v), is_sole)), side.append(np.full(len(v), x))
            grown = np.concatenate(verts)
            self.extra = {"sole": np.concatenate(sole).astype(float), "side": np.concatenate(side), "lace": np.zeros(len(grown))}
            self.lift = thick / f.unit
            allowed = every("leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot", "leftToes", "rightToes")
            weights = finish.held(grown, f, fitting.spread, allowed, 6, faces)
            back = np.linalg.inv(np.einsum("nb,bij->nij", weights, f.apart(1.0)))
            fallen = np.einsum("nij,nj->ni", back, np.column_stack([grown, np.ones(len(grown))]))[:, :3]
        else:
            grown, faces = cut(t, kind, options)
            log(f"cut {len(grown)} corners")
            legs = kind in ("trousers", "shorts")
            allowed = every("hips", "spine", "leftUpperLeg", "rightUpperLeg", "leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot") if legs else every("hips", "spine", "chest", "upperChest", "neck", "leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm", "leftUpperLeg", "rightUpperLeg")
            # trousers are cut to hips and seat, and keep that cut: left to itself the cloth slumps into a pouch
            pinned = np.maximum(np.clip((grown[:, 1] - (t.waist - 52)) / 14, 0, 1), 0.4 * np.clip((grown[:, 1] - t.crotch + 45) / 60, 0, 1)) if legs else None
            if kind == "jacket":  # it is open in front: unless the yoke stays where it was put, it slips off the shoulders
                pinned = np.clip((grown[:, 1] - (t.shoulder - 25)) / 30, 0, 1) * np.clip((150 - np.abs(grown[:, 0])) / 40, 0, 1)
            along = None
            if not legs and options.get("sleeves", 0.36 if kind == "t-shirt" else 1.0) > 0.5:
                # a long sleeve is led down with the arm, loosely: on its own it may be left behind
                share = np.max([np.where(grown[:, 0] * x > 0, t.arm[s].along(grown)[0], 0) for s, x in f.sides.items()], 0)
                led = 0.5 * np.clip((share - 0.1) / 0.3, 0, 1) * (paint.armhole(t, grown) > 0)
                pinned = led if pinned is None else np.maximum(pinned, led)
                with_arm = finish.held(grown, f, fitting.spread, allowed, 6, faces)
                still = np.linalg.inv(np.einsum("nb,bij->nij", with_arm, f.apart(1.0)))
                flat = np.einsum("nij,nj->ni", still, np.column_stack([grown, np.ones(len(grown))]))[:, :3]
                along = lambda k: glb.moved(flat, with_arm, f.apart(k))  # noqa: E731
            cell = style.cloth["cell"] / 10
            h = self.how
            soft = dict(gap=h["gap"], mass=h["mass"] * cell**2, tension=h["tension"], bend=h["bend"] * style.cloth["stiff"], loose=h["loose"], steps=6, care=3)
            low = 0.0 if legs else fitting.arms_clear()
            down = lambda k: low + (1 - low) * k  # noqa: E731
            fallen = hang.hang(grown, faces, lambda k: fitting.skinned(down(k)), f.tris, 30, 22, soft, pinned, along and (lambda k: along(down(k))))
            if low:
                log(f"hung with the arms {low:.1f} of the way apart, to have room beside the trunk")
                back = np.linalg.inv(np.einsum("nb,bij->nij", finish.held(grown, f, fitting.spread, allowed, 6, faces), f.apart(low)))
                fallen = np.einsum("nij,nj->ni", back, np.column_stack([fallen, np.ones(len(fallen))]))[:, :3]
            if not np.isfinite(fallen).all() or np.linalg.norm(fallen - grown, axis=1).max() > 900:
                raise SystemExit("The cloth would not come to rest on this body.")
            fallen = sdf.smooth(fallen, sdf.neighbours(faces, len(fallen)), style.cloth["calm"], 0.4)
            if not legs:
                fallen = uncrushed(fallen, grown, faces)
            log("hung")
        fallen = pressed(fallen, faces)
        if kind != "boots" and not legs:
            clip = next((c for c in fitting.body.clips if c.lower().split("_")[0] == "idle"), None)
            pose = f.sized(fitting.body.moment(clip, 0)) if clip else f.apart(0.0)
            hung = self.hung_on(fallen, grown, allowed, faces)[1]
            skin = glb.moved(f.verts, f.weights, pose)
            trunk = BVHTree.FromPolygons(skin.tolist(), f.tris[self.groups(grown)[-1][1]].tolist())
            arm = f.share(f.weights, *(s + b for s in f.sides for b in ("LowerArm", "Hand", *FINGERS))) + 0.6 * f.share(f.weights, *(s + "UpperArm" for s in f.sides))
            fallen = apart_from_arms(fallen, faces, paint.armhole(t, grown) > 0, hung, pose, trunk, (skin, f.tris[(arm > 0.55)[f.tris].all(1)]), 28.0 if kind == "jacket" else 4.0)
        clear = fitting.off(fallen, max(self.how["gap"] * 0.7, 2.0), [] if kind == "boots" else self.groups(grown))
        if kind == "boots":  # but the toe cap keeps its shape: what is in it is hidden, and toes would dent it from inside
            toe = np.select([self.extra["side"] * x > 0 for x in f.sides.values()], [paint.S(0.5, 0.6, t.last[s]["inside"](grown)[0]) for s in f.sides])[:, None]
            clear += (fallen - clear) * toe
        fallen = clear
        if kind != "boots":
            weights = self.worn_in(fallen, grown, *self.hung_on(fallen, grown, allowed, faces), faces, log)
        self.edges = named_edges(kind, t, grown, faces)
        # everything a corner knows travels to the finer mesh
        along = {n: finish.walk(grown, faces, ring, 130.0) for n, ring in self.edges.items()}
        self.names = [*(f"edge:{n}" for n in along), *self.extra]
        known = np.column_stack([*along.values(), *self.extra.values()])
        self.high, self.grown, self.known, self.weights = fallen, grown, known, weights
        self.faces = faces
        self.high_faces = faces
        if kind != "boots":
            packs = [np.column_stack([known, np.zeros((len(known), (-known.shape[1]) % 3))])[:, i : i + 3] for i in range(0, known.shape[1], 3)]
            self.high_faces, self.high, self.high_grown, *packs = finish.finer(faces, fallen, grown, *packs)
            self.high_known = np.column_stack(packs)[:, : known.shape[1]]
        else:
            self.high_grown, self.high_known = grown, known
        self.high_known = np.maximum(self.high_known, 0)

    def groups(self, grown):
        """Which skin each corner of the cloth goes with, so that a sleeve does not follow the ribs it hangs beside: (corners, triangles) pairs."""
        f, t = self.fit.figure, self.t
        arm = f.share(f.weights, *(s + b for s in f.sides for b in ("UpperArm", "LowerArm", "Hand", *FINGERS)))[f.tris].mean(1)
        mid = f.verts[f.tris].mean(1)
        if self.how["slot"] == "legs":
            low, out = grown[:, 1] < t.crotch - 10, []
            for x in f.sides.values():
                out.append((low & (grown[:, 0] * x > 0), (arm < 0.3) & (mid[:, 0] * x > -8) & (mid[:, 1] < t.waist)))
            return [*out, (~low, arm < 0.3)]
        sleeve = paint.armhole(t, grown) > 0
        return [(sleeve & (grown[:, 0] * x > 0), (arm > 0.15) & (mid[:, 0] * x > 0)) for x in f.sides.values()] + [(~sleeve, arm < 0.75)]

    def hung_on(self, verts, grown, allowed, faces):
        """The weights of the skin that lies under the cloth now that it has fallen: (as they are, blended over a hand's breadth)."""
        f = self.fit.figure
        w = np.zeros((len(verts), len(f.body.bones)))
        for mine, skin in self.groups(grown):
            if mine.any():
                w[mine] = finish.held(verts[mine], f, f.verts, allowed, 0, [], f.tris[skin])
        if self.how["slot"] == "legs":  # a hem rests on the instep and is lifted by it, but does not turn with the foot like a shoe
            for s in f.sides:
                foot, leg = f.body.index[s + "Foot"], f.body.index[s + "LowerLeg"]
                front = np.clip((verts[:, 2] - f.head[s + "Foot"][2] + 10) / 40, 0, 1)
                share = 0.35 + 0.6 * front * front * (3 - 2 * front)
                w[:, leg] += (1 - share) * w[:, foot]
                w[:, foot] *= share
        pairs = sdf.neighbours(faces, len(verts))
        return finish.four(sdf.smooth(w, pairs, 2, 0.5)), finish.four(sdf.smooth(w, pairs, 10, 0.5))

    def worn_in(self, verts, grown, close, soft, faces, log):
        """Its weights, tried in the clips the body has: smooth ones look better, but where the skin comes through they give way to the skin's own."""
        f, pairs = self.fit.figure, sdf.neighbours(faces, len(verts))
        poses = []
        for pose, skin in self.fit.moments():
            poses.append((pose, [(np.nonzero(mine)[0], BVHTree.FromPolygons(skin.tolist(), f.tris[of].tolist()), skin[f.tris[of]]) for mine, of in self.groups(grown) if mine.any()]))
        # a boot goes between a hem and the instep: there the cloth has to stay off the skin as far as it does at rest
        room = np.zeros(len(verts))
        if self.how["slot"] == "legs":
            low = max(f.head["leftFoot"][1], f.head["rightFoot"][1]) + 40
            for i in np.nonzero(verts[:, 1] < low)[0]:
                room[i] = 0.75 * min(self.fit.rest.find_nearest(verts[i].tolist())[3] or 0.0, 16.0)
        much, seen = np.zeros(len(verts)), []
        for turn in range(3):
            w = finish.four(soft * (1 - much[:, None]) + close * much[:, None])
            bad = np.zeros(len(verts), bool)
            for pose, parts in poses:
                now = glb.moved(verts, w, pose).tolist()
                for mine, tree, tri in parts:
                    for i in mine:
                        p = now[i]
                        at, n, _, d = tree.find_nearest(p, 45.0)
                        if at is not None and (d > 1.5 or room[i]) and outside(tree, tri, p, at, n, d) < room[i]:
                            bad[i] = True
            seen.append(int(bad.sum()))
            if turn == 2 or not bad.any():
                break
            much = np.clip(np.maximum(much, np.maximum(bad, sdf.smooth(bad.astype(float), pairs, 6, 0.5) * 2.5)), 0, 1)
        log(f"corners the skin comes through in motion: {' > '.join(map(str, seen))} of {len(verts)}")
        return w

    def level(self, share, size):
        """(mesh, pictures) with about this share of the triangles."""
        style, h, f = self.fit.style, self.how, self.fit.figure
        many = int(max(h["triangles"] * share * style.cloth["share"], 120))
        verts, faces = finish.reduce(self.high, self.high_faces, many)
        # flat things that a cut left are no use to anybody
        faces = [q for q in faces if len(set(q)) == len(q)]
        grown, known = finish.Nearest(self.high, self.high_faces).read(verts, self.high_grown, self.high_known, facing=vertex_normals(verts, triangles(faces)))
        weights = finish.four(np.maximum(finish.Nearest(self.grown, self.faces).read(grown, self.weights)[0], 0))
        if self.kind != "boots":
            verts = self.fit.off(verts, max(h["gap"] * 0.6, 1.8), self.groups(grown))
        extra = {n: known[:, i] for i, n in enumerate(self.names)}
        panel = tidy(faces, panels(self.kind, self.t, grown, faces, extra))
        if self.kind == "boots" and share == 1 and style.real:
            verts, grown, weights, extra, faces, panel = self.laced(verts, grown, weights, extra, faces, panel)
        flat = style.kind == "facets"
        uvs = finish.layout(verts, faces, panel, None, 6 / size)
        near = np.minimum.reduce([extra[f"edge:{n}"] for n in self.edges])
        ring = {v for a in finish.loops(faces) for v in a}
        near[list(ring)] = 0
        thick = h["thick"] * (1.6 if not style.real else 1.0)
        folded = None
        if style.real:
            folded = finish.folds(verts, uvs, faces, self.high, self.high_faces, size) if self.kind != "boots" else None
        whole, all_faces, all_uvs, source = finish.turned(verts, faces, uvs, near, thick, h["wide"])
        under = f.tris[f.share(f.weights, *(s + b for s in f.sides for b in ("Foot", "Toes")))[f.tris].max(1) < 0.3] if self.kind == "boots" else f.tris  # a foot in a boot shades nothing
        ao = finish.shade(whole, all_faces, f.verts, under) if not flat else np.ones(len(whole))
        ao = sdf.smooth(ao, sdf.neighbours(all_faces, len(whole)), 2, 0.5)
        part = g.Part("garment", grown, faces, uvs)
        columns = {"p": grown, **extra, "ao": ao[: len(verts)]}
        d = paint.Dye(self.t, part, columns, size, self.seed, style)
        plain = "#3b2a20" if self.options.get("fabric") == "leather" else h["colour"]
        colour = style.dyed(self.options.get("colour") or plain, bool(self.options.get("colour")))
        worn = float(self.options.get("worn", 0.5))
        if self.kind in ("t-shirt", "shirt"):
            paint.tee(d, colour)
        elif self.kind in ("trousers", "shorts"):
            paint.denim(d, colour, worn)
        elif self.kind == "jacket":
            paint.coat(d, colour, self.options.get("fabric", "canvas"), worn)
        else:
            paint.boot_upper(d, colour, worn)
        pictures = list(d.done())
        if folded is not None:
            pictures[1] = finish.together(folded, pictures[1])
        if flat:  # one colour to each face: that of its middle. A band along an opening is narrower than a face, and would give it spikes: cloth
            # takes its colour from the corner that lies furthest in
            deep = [None] * len(all_faces) if self.kind == "boots" else [int(np.argmax(near[source[list(q)]])) for q in all_faces]
            all_uvs = [np.repeat((np.asarray(u).mean(0) * (1.0 if k is None else 0.15) + (0 if k is None else np.asarray(u)[k] * 0.85))[None], len(u), 0) for u, k in zip(all_uvs, deep)]
        return (whole, all_faces, all_uvs, weights[source], np.concatenate([near, np.full(len(whole) - len(verts), -1.0)])), pictures

    def laced(self, verts, grown, weights, extra, faces, panel):
        """The boots with their laces, which follow the leather they lie on."""
        near = finish.Nearest(self.grown, self.faces)
        for s, x in self.fit.figure.sides.items():
            upper = [f for f in self.faces if self.extra["side"][f[0]] * x > 0 and self.extra["sole"][f[0]] < 0.5]
            made = paint.laces(self.t.last[s], self.grown, upper)
            if made is None:
                continue
            v, q, which = made
            w, still = near.read(v, self.weights, self.high - self.grown)
            # as far from the leather as it was laid, also where that was moved off the skin since
            was, now = (BVHTree.FromPolygons(c.tolist(), upper) for c in (self.grown, self.high))
            for i, p in enumerate(v):
                far = was.find_nearest(p.tolist())[3]
                at, n, _, _ = now.find_nearest((p + still[i]).tolist())
                still[i] += n * (far - (p + still[i] - np.array(at)) @ np.array(n))
            faces = [*faces, *([i + len(verts) for i in f] for f in q)]
            panel = np.concatenate([panel, 1000 * (2 + x) + which])
            verts, grown, weights = np.concatenate([verts, v + still]), np.concatenate([grown, v]), np.concatenate([weights, finish.four(w)])
            own = {"side": x, "lace": 1.0, "sole": 0.0}
            extra = {n: np.concatenate([c, np.full(len(v), own.get(n, 130.0))]) for n, c in extra.items()}
        return verts, grown, weights, extra, faces, panel

    def covers(self, verts, faces):
        """The parts of the body that are mostly under it, and how much of each."""
        f = self.fit.figure
        tree = BVHTree.FromPolygons(verts.tolist(), faces)
        normal = g.vertex_normals(f.verts, f.tris.tolist())
        out = {}
        for name, bones in REGIONS.items():
            mine = np.nonzero(f.weights[:, [f.body.index[b] for b in bones if b in f.body.index]].sum(1) > 0.6)[0][::9]
            hit = [tree.ray_cast((f.verts[i] - normal[i] * 2).tolist(), normal[i].tolist(), 140.0)[0] is not None for i in mine]
            if hit:
                out[name] = float(np.mean(hit))
        return out

    def save(self, folder, name, size=2048):
        """The GLB and its two lighter ones; what is to be written down about them."""
        style, f = self.fit.style, self.fit.figure
        files = []
        for i, share in enumerate(LEVELS):
            pixels = max(int(size * style.cloth["size"]) >> i, 128)
            (verts, faces, uvs, weights, edge), (colour, normal, orm) = self.level(share, pixels)
            if i == 0:
                covered = self.covers(verts, faces)
            pictures, m = [], {"name": self.kind, "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": style.rough if style.rough is not None else 0.85}}
            flat = style.kind == "facets"

            def add(tag, data, is_colour):
                pictures.append((picture(folder, f"{name}-{tag}", data, is_colour), "image/jpeg"))
                return {"index": len(pictures) - 1}

            m["pbrMetallicRoughness"]["baseColorTexture"] = add("colour", colour, True)
            if normal is not None:
                m["normalTexture"] = add("normal", normal, False)
            if orm is not None:
                m["pbrMetallicRoughness"] |= {"metallicFactor": 1.0, "roughnessFactor": 1.0, "metallicRoughnessTexture": add("orm", orm, False)}
                m["occlusionTexture"] = m["pbrMetallicRoughness"]["metallicRoughnessTexture"]
            if style.extras():
                m["extras"] = style.extras()
            file = f"{name}.glb" if i == 0 else f"{name}-lod{i}.glb"
            opened = f.apart(0.6)
            opened[:, :3, 3] /= f.unit
            note = {"tw_garment": {"kind": self.kind, "layer": self.how["layer"], "slot": self.how["slot"], "lift": round(self.lift * 0.001, 5)}}
            glb.write(os.path.join(folder, file), f.body, [("garment", verts / f.unit, faces, uvs, weights, np.where(edge < 0, -1, edge / f.unit), m, flat)], pictures, note, opened)
            files.append({"file": file, "triangles": sum(len(q) - 2 for q in faces), "texture": pixels})
        return {
            "layer": self.how["layer"], "slot": self.how["slot"], "lift": round(self.lift * 0.001, 5), "regions": [n for n, c in covered.items() if c >= 0.6],
            "joints": {n: [round(float(v), 1) for v in f.body.head[n]] for n in JOINTS if n in f.body.head},
            "covers": {n: round(c, 2) for n, c in covered.items() if c > 0.02}, "style": style.said, "files": files,
        }


def picture(folder, name, data, colour):
    textures.save(folder, name, data, "jpg", colour, 90 if colour else 93)
    bpy.data.images.remove(bpy.data.images[name])
    path = os.path.join(folder, name + ".jpg")
    with open(path, "rb") as f:
        raw = f.read()
    os.remove(path)
    return raw


__all__ = ["FINGERS", "Fitting", "Garment", "KINDS", "FABRICS"]
