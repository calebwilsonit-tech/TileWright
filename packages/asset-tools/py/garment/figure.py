# SPDX-License-Identifier: GPL-3.0-or-later
"""The body a garment is tailored to: standing with its arms and legs apart, so that cloth can be put round each of them, and as a field that
says how far away the skin is."""

import numpy as np
from mathutils.bvhtree import BVHTree

from . import glb

def about(axis, degrees):
    a = np.radians(degrees) / 2
    return np.append(np.asarray(axis, float) * np.sin(a), np.cos(a))


def times(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz])


FINGERS = ("Thumb", "Index", "Middle", "Ring", "Little")
HEAD = ("head", "jaw", "leftEye", "rightEye")
NOT_SKIN = ("ink", "eye", "mouth", "teeth", "lash", "brow", "hair", "lid", "tongue", "lips")
TORSO = 502.0  # from the hips to the shoulders of a man of 1.80 m: everybody is measured, cut and draped at his size


def closed(tris):
    edge = np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), 1)
    return bool((np.unique(edge, axis=0, return_counts=True)[1] == 2).all())


def welded(verts, tris, weights):
    """Corners that only a texture seam or a hard edge keeps apart are one."""
    _, first, index = np.unique(np.round(verts, 2), axis=0, return_index=True, return_inverse=True)
    t = index.reshape(-1)[tris]
    t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 2] != t[:, 0])]
    return verts[first], t, weights[first]


def shells(tris, count):
    """Which connected piece each triangle belongs to."""
    label = np.arange(count)
    while True:
        low = label[tris].min(1)
        new = label.copy()
        for k in range(3):
            np.minimum.at(new, tris[:, k], low)
        new = new[new]
        if (new == label).all():
            return label[tris[:, 0]]
        label = new


class Figure:
    """`verts`, `tris`, `weights`: all the skin there is below the head, in the pose it was modelled in, `unit` times its real size."""

    def __init__(self, body):
        self.body = body
        need = ("hips", "neck", *(s + b for s in ("left", "right") for b in ("UpperArm", "LowerArm", "Hand", "UpperLeg", "LowerLeg", "Foot")))
        lacks = [n for n in need if n not in body.index]
        if lacks:
            raise SystemExit(f"Clothes need a whole body: this model has no bone called {lacks[0]}.")
        self.unit = TORSO / float((body.head["leftUpperArm"] - body.head["leftUpperLeg"])[1])
        if not 0.05 < self.unit < 60:
            raise SystemExit("This body's shoulders are not above its hips, so no garment can be cut for it.")
        self.bare = "body" in body.parts  # a base body: what else it carries is its face and hair
        tips = [i for i, n in enumerate(body.bones) if n.endswith(("Hand", "Foot", "Toes")) or any(f in n for f in FINGERS)]
        at, v, t, w, self.pieces = 0, [], [], [], []
        for name, (verts, tris, weights) in body.parts.items():
            if name not in ("body", "hands", "face") if self.bare else name.startswith(NOT_SKIN):
                continue
            verts, tris, weights = welded(verts, tris, weights)
            above = weights[:, [i for i, n in enumerate(body.bones) if n in HEAD]].sum(1)
            piece = shells(tris, len(verts))
            for label in np.unique(piece):
                mine = tris[piece == label]
                if above[mine].mean() > 0.6 and not (self.bare and name == "face"):
                    continue
                used, new = np.unique(mine, return_inverse=True)
                if not self.bare and np.linalg.norm(np.ptp(verts[used], axis=0)) * self.unit < 110 and weights[used][:, tips].sum(1).mean() < 0.5:
                    continue  # a button, a buckle
                new, shut = new.reshape(-1, 3), closed(new)
                if shut and np.einsum("ij,ij->", verts[used][new[:, 0]], np.cross(verts[used][new[:, 1]], verts[used][new[:, 2]])) < 0:
                    new = new[:, ::-1]  # it was built inside out
                self.pieces.append((at + new, shut))
                v.append(verts[used]), t.append(at + new), w.append(weights[used])
                at += len(used)
        if not v:
            raise SystemExit("This model has no skin to put clothes on.")
        self.verts, self.tris, self.weights = np.concatenate(v) * self.unit, np.concatenate(t), np.concatenate(w)
        self.head = {n: p * self.unit for n, p in body.head.items()}
        self.sides = {"left": 1.0, "right": -1.0}

    def sized(self, pose):
        pose = pose.copy()
        pose[:, :3, 3] *= self.unit
        return pose

    def spread(self):
        """How many degrees the arms and legs must be moved for cloth to pass between them and the trunk; some stand so already."""
        arm = self.head["leftHand"] - self.head["leftUpperArm"]
        leg = self.head["leftFoot"] - self.head["leftUpperLeg"]
        hang, stand = np.degrees(np.arctan2(arm[0], -arm[1])), np.degrees(np.arctan2(leg[0], -leg[1]))
        return float(np.clip(44 - hang, 0, 40)), float(np.clip(7 - stand, 0, 9))

    def share(self, weights, *names):
        """How much each vertex hangs on the bones whose names begin so."""
        return weights[:, [i for i, n in enumerate(self.body.bones) if n.startswith(names)]].sum(1)

    def apart(self, much=1.0, arms=None, legs=None):
        """The pose with the limbs spread, `much` of the way."""
        b, local = self.body, {}
        wide = self.spread()
        arms, legs = wide[0] if arms is None else arms, wide[1] if legs is None else legs
        for side, s in self.sides.items():
            for bone, deg in ((f"{side}UpperArm", arms), (f"{side}UpperLeg", legs)):
                i = b.joints[b.index[bone]]
                world = b.rest[b.index[bone]]
                parent = world @ np.linalg.inv(glb.matrix(np.asarray(b.nodes[i].get("translation", (0, 0, 0)), float) * 1000, b.nodes[i].get("rotation", (0, 0, 0, 1)), b.nodes[i].get("scale", (1, 1, 1))))
                axis = np.linalg.inv(parent[:3, :3]) @ np.array([0, 0, 1.0])
                n = b.nodes[i]
                local[i] = (n.get("translation", (0, 0, 0)), times(about(axis / np.linalg.norm(axis), s * deg * much), np.asarray(n.get("rotation", (0, 0, 0, 1)), float)), n.get("scale", (1, 1, 1)))
        return self.sized(b.pose(local))

    def sampled(self, verts, step=9.0):
        """The skin as evenly many points, however big its triangles are: (points, weights)."""
        tri = verts[self.tris]
        long = np.stack([np.linalg.norm(tri[:, i] - tri[:, (i + 1) % 3], axis=1) for i in range(3)]).max(0)
        points, held = [verts], [self.weights]
        for n in (2, 4, 8, 16):
            some = self.tris[(long > step * n / 2) & ((long <= step * n) | (n == 16))]
            for i in range(n + 1):
                for j in range(n + 1 - i):
                    a = np.array([i, j, n - i - j]) / n
                    if len(some) and a.max() < 1:
                        points.append(np.einsum("k,tkx->tx", a, verts[some])), held.append(np.einsum("k,tkx->tx", a, self.weights[some]))
        return np.concatenate(points), np.concatenate(held)

    def point(self, name, pose):
        i = self.body.index[name]
        return (pose[i] @ np.append(self.head[name], 1))[:3]


def outside(tree, tri, p, at, n, d):
    """How far off the skin a point lies, below nought inside, from what tree.find_nearest said of it. Nearest to an edge or a corner, any one of the
    faces that meet there may look the wrong way; all of them together, each by how much of the round it takes, do not."""
    away = (p[0] - at[0]) * n[0] + (p[1] - at[1]) * n[1] + (p[2] - at[2]) * n[2]
    if abs(away) < 0.98 * d:
        away = 0.0
        for _, n, f, _ in tree.find_nearest_range(at, 1e-3):
            to = tri[f] - np.array(at)
            far = np.linalg.norm(to, axis=1)
            k = int(far.argmin())
            a, b = to[k - 1], to[k - 2]
            turn = np.arccos(np.clip(a @ b / max(far[k - 1] * far[k - 2], 1e-9), -1, 1)) if far[k] < 2e-3 else np.pi
            away += turn * ((p[0] - at[0]) * n[0] + (p[1] - at[1]) * n[1] + (p[2] - at[2]) * n[2])
    return d if away >= 0 else -d


def field(verts, tris, lo, count, step, band):
    """Distance to one sheet of skin on a grid, negative inside; only near the skin is it measured."""
    tree = BVHTree.FromPolygons(verts.tolist(), tris.tolist())
    cell = np.zeros(tuple(count), bool)
    tri = verts[tris]
    seeds = np.concatenate([tri[:, 0], tri[:, 1], tri[:, 2], tri.mean(1)])
    long = np.linalg.norm(tri[:, 1] - tri[:, 0], axis=1).max()
    if long > 1.5 * step:  # big flat faces: along them too
        n = int(np.ceil(long / step))
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1))
        keep = (i + j) <= n
        a, b = (i[keep] / n)[:, None, None], (j[keep] / n)[:, None, None]
        seeds = np.concatenate([seeds, (tri[None, :, 0] * (1 - a - b) + tri[None, :, 1] * a + tri[None, :, 2] * b).reshape(-1, 3)])
    ids = np.round((seeds - lo) / step).astype(int)
    ids = ids[((ids >= 0) & (ids < count)).all(1)]
    cell[tuple(ids.T)] = True
    for _ in range(int(np.ceil(band / step))):
        grown = cell.copy()
        for axis in range(3):
            a, b = [slice(None)] * 3, [slice(None)] * 3
            a[axis], b[axis] = slice(1, None), slice(None, -1)
            grown[tuple(a)] |= cell[tuple(b)]
            grown[tuple(b)] |= cell[tuple(a)]
        cell = grown
    where = np.stack(np.nonzero(cell), 1)
    out = np.full(tuple(count), band)
    find, values = tree.find_nearest, np.empty(len(where))
    for i, p in enumerate((lo + where * step).tolist()):
        at, n, _, d = find(p)
        values[i] = outside(tree, tri, p, at, n, d)
    out[tuple(where.T)] = values
    # beside a sharp corner the nearest triangle may face the wrong way: a place well off the skin is on the side its neighbours are on
    for _ in range(4):
        side = np.sign(np.pad(out, 1, "edge"))
        votes = sum(np.roll(side, d, a)[1:-1, 1:-1, 1:-1] for a in range(3) for d in (-1, 1))
        out = np.where(cell & (np.abs(out) > step) & (votes * np.sign(out) < 0), -out, out)
    # what lies deep inside was never reached: air is what can be got to from the edge of the box
    out[~cell & ~reached(~cell)] = -band
    # and hollows inside, where open sheets of skin lie over one another (the neck), are no air either: only what a finger can reach is
    air = reached(out > 0.6 * step)
    for _ in range(2):
        for axis in range(3):
            a, b = [slice(None)] * 3, [slice(None)] * 3
            a[axis], b[axis] = slice(1, None), slice(None, -1)
            grown = air.copy()
            grown[tuple(a)] |= air[tuple(b)]
            grown[tuple(b)] |= air[tuple(a)]
            air = grown
    out[(out > 0) & ~air] = -step
    return np.minimum(out, band)


def reached(free):
    """Which free cells are joined to the edge of the box."""
    air = np.zeros(free.shape, bool)
    air[[0, -1]] = air[:, [0, -1]] = air[:, :, [0, -1]] = True
    air &= free
    while True:
        was = air.sum()
        for axis in range(3):
            for flip in (False, True):  # sweep each way, so that a few rounds do
                a = np.moveaxis(np.flip(air, axis) if flip else air, axis, 0)
                f = np.moveaxis(np.flip(free, axis) if flip else free, axis, 0)
                for i in range(1, len(a)):
                    a[i] |= a[i - 1] & f[i]
        if air.sum() == was:
            return air


class Skin:
    """Distance to the whole skin, negative inside; kept on a grid, because every field is asked for a million places. A body put together from
    closed pieces (a drawn one: trunk, arms, hands) is inside where any of them is."""

    def __init__(self, verts, pieces, lo, hi, step=8.0, band=90.0):
        self.lo, self.step = np.asarray(lo, float), step
        count = np.ceil((np.asarray(hi, float) - self.lo) / step).astype(int) + 1
        whole = [t for t, shut in pieces if shut and len(pieces) > 1]
        loose = [t for t, shut in pieces if not (shut and len(pieces) > 1)]
        groups = whole + ([np.concatenate(loose)] if loose else [])
        self.grid = np.minimum.reduce([field(verts, t, self.lo, count, step, band) for t in groups])
        self.count = count

    def __call__(self, p):
        q = np.clip((p - self.lo) / self.step, 0, self.count - 1.001)
        i = q.astype(int)
        f = q - i
        out = np.zeros(len(p))
        for dx in (0, 1):
            for dy in (0, 1):
                for dz in (0, 1):
                    w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                    out += w * self.grid[i[:, 0] + dx, i[:, 1] + dy, i[:, 2] + dz]
        return out
