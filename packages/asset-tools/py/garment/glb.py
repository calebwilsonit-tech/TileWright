# SPDX-License-Identifier: GPL-3.0-or-later
"""A rigged body read straight out of its GLB, and a garment written into one with that very skeleton. Nothing goes through Blender's own
import: its bones have other rest turns than the file's, and a garment has to hang on exactly the bones the body has. Millimetres, Y up, facing +Z."""

import json
import struct

import numpy as np

KINDS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def turn(q):
    """Quaternions (n, 4), xyzw, as (n, 3, 3)."""
    x, y, z, w = np.moveaxis(np.asarray(q, float), -1, 0)
    return np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1).reshape(np.shape(x) + (3, 3))


def matrix(t, r, s):
    m = np.eye(4)
    m[:3, :3] = turn(r) * np.asarray(s, float)
    m[:3, 3] = t
    return m


class File:
    def __init__(self, path):
        with open(path, "rb") as f:
            magic, _, _ = struct.unpack("<4sII", f.read(12))
            if magic != b"glTF":
                raise SystemExit("That is not a GLB file.")
            size, _ = struct.unpack("<II", f.read(8))
            self.json = json.loads(f.read(size))
            f.read(8)
            self.data = f.read()

    def read(self, index):
        a = self.json["accessors"][index]
        view = self.json["bufferViews"][a["bufferView"]]
        kind, wide, n = np.dtype(KINDS[a["componentType"]]), WIDTH[a["type"]], a["count"]
        start, step = view.get("byteOffset", 0) + a.get("byteOffset", 0), view.get("byteStride") or kind.itemsize * wide
        raw = np.ndarray((n, wide), kind, self.data, start, (step, kind.itemsize)).copy()
        if a.get("normalized"):
            raw = raw.astype(np.float32) / np.iinfo(kind).max
        return raw


class Body:
    """`parts`: {name: (verts, triangles, weights)}, `bones`: their names in the skin's order, `rest`: where each stands (n, 4, 4)."""

    def __init__(self, path):
        self.file = f = File(path)
        j = f.json
        if len(j.get("skins", [])) != 1:
            raise SystemExit("Clothes need a body with one skeleton: a base body, or another character of this engine.")
        skin = j["skins"][0]
        self.nodes = j["nodes"]
        self.joints = skin["joints"]
        self.bones = [self.nodes[n]["name"] for n in self.joints]
        self.index = {n: i for i, n in enumerate(self.bones)}
        self.inverse = f.read(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
        self.inverse[:, :3, 3] *= 1000
        self.rest = np.linalg.inv(self.inverse)
        self.head = {n: self.rest[i, :3, 3] for n, i in self.index.items()}
        self.up = {c: i for i, n in enumerate(self.nodes) for c in n.get("children", [])}
        self.parts = {}
        for n in self.nodes:
            if "mesh" not in n or "skin" not in n:
                continue
            verts, tris, weights, at = [], [], [], 0
            for p in j["meshes"][n["mesh"]]["primitives"]:
                a = p["attributes"]
                v = f.read(a["POSITION"]).astype(float) * 1000
                who, much = f.read(a["JOINTS_0"]).astype(int), f.read(a["WEIGHTS_0"]).astype(float)
                w = np.zeros((len(v), len(self.bones)))
                for k in range(4):
                    np.add.at(w, (np.arange(len(v)), who[:, k]), much[:, k])
                verts.append(v), weights.append(w / np.maximum(w.sum(1, keepdims=True), 1e-9)), tris.append(f.read(p["indices"]).reshape(-1, 3).astype(int) + at)
                at += len(v)
            self.parts[n["name"]] = np.concatenate(verts), np.concatenate(tris), np.concatenate(weights)
        self.clips = {a["name"]: a for a in j.get("animations", [])}

    def world(self, local):
        """{node: 4x4} for given local transforms {node: (t, r, s)}, in millimetres."""
        out = {}

        def at(i):
            if i in out:
                return out[i]
            n = self.nodes[i]
            t, r, s = local.get(i, (n.get("translation", (0, 0, 0)), n.get("rotation", (0, 0, 0, 1)), n.get("scale", (1, 1, 1))))
            m = matrix(np.asarray(t, float) * 1000, r, s)
            out[i] = at(self.up[i]) @ m if i in self.up else m
            return out[i]

        for i in range(len(self.nodes)):
            at(i)
        return out

    def pose(self, local=None):
        """What each bone does to what hangs on it: (bones, 4, 4)."""
        world = self.world(local or {})
        return np.stack([world[n] @ self.inverse[i] for i, n in enumerate(self.joints)])

    def moment(self, clip, share):
        """The pose of a clip at a share (0..1) of its length."""
        a = self.clips[clip]
        f, local = self.file, {}
        end = max(float(f.read(s["input"])[-1, 0]) for s in a["samplers"])
        for c in a["channels"]:
            s = a["samplers"][c["sampler"]]
            t, v = f.read(s["input"])[:, 0], f.read(s["output"]).astype(float)
            at = np.clip(share * end, t[0], t[-1])
            i = min(int(np.searchsorted(t, at, "right")) - 1, len(t) - 2) if len(t) > 1 else 0
            if len(t) > 1:
                k = (at - t[i]) / max(t[i + 1] - t[i], 1e-9)
                a_, b_ = v[i], v[i + 1]
                if c["target"]["path"] == "rotation" and a_ @ b_ < 0:
                    b_ = -b_
                x = a_ + (b_ - a_) * (0 if s.get("interpolation") == "STEP" else k)
            else:
                x = v[0]
            n = c["target"]["node"]
            node = self.nodes[n]
            now = local.setdefault(n, [node.get("translation", (0, 0, 0)), node.get("rotation", (0, 0, 0, 1)), node.get("scale", (1, 1, 1))])
            now[("translation", "rotation", "scale").index(c["target"]["path"])] = x / np.linalg.norm(x) if c["target"]["path"] == "rotation" else x
        return self.pose(local)


def moved(verts, weights, pose):
    """Linear blend skinning, as every game does it."""
    m = np.einsum("nb,bij->nij", weights, pose[:, :3])
    return np.einsum("nij,nj->ni", m[:, :, :3], verts) + m[:, :, 3]


def normals(verts, tri):
    """Smooth normals: by the angle at each corner, so that a long thin triangle has no more say than a square."""
    up = np.cross(verts[tri[:, 1]] - verts[tri[:, 0]], verts[tri[:, 2]] - verts[tri[:, 0]])
    up /= np.maximum(np.linalg.norm(up, axis=1, keepdims=True), 1e-9)
    sums = np.zeros_like(verts)
    for k in range(3):
        a, b = verts[tri[:, (k + 1) % 3]] - verts[tri[:, k]], verts[tri[:, (k + 2) % 3]] - verts[tri[:, k]]
        turn_ = np.arccos(np.clip(np.einsum("ij,ij->i", a, b) / np.maximum(np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1), 1e-9), -1, 1))
        np.add.at(sums, tri[:, k], up * turn_[:, None])
    return sums / np.maximum(np.linalg.norm(sums, axis=1, keepdims=True), 1e-9)


def write(path, body, meshes, pictures, extras, open_=None):
    """A garment as a GLB. `body`: whose skeleton it hangs on, node for node. `meshes`: [(name, verts mm, faces, uvs, weights, edge, material, flat)], `edge`: how far each corner is from an opening (mm), below nought on a hem turned in; a
    material as glTF has it, whose pictures are named by their place in `pictures`: [(bytes, mime)]. `open_`: a pose, for the verts as they are, in which nothing is folded
    away: which way the cloth faces is worked out in it, or a sleeve lifted from the ribs would be lit as if it still lay there."""
    out = {"asset": {"version": "2.0", "generator": "TileWright"}, "scene": 0, "accessors": [], "bufferViews": [], "meshes": [], "materials": []}
    data = bytearray()

    def view(raw, target=None):
        while len(data) % 4:
            data.append(0)
        out["bufferViews"].append({"buffer": 0, "byteOffset": len(data), "byteLength": len(raw), **({"target": target} if target else {})})
        data.extend(raw)
        return len(out["bufferViews"]) - 1

    def accessor(a, kind, normal=False, target=34962, bounds=False):
        code = next(c for c, t in KINDS.items() if t == a.dtype.type)
        q = {"bufferView": view(a.tobytes(), target), "componentType": code, "count": len(a), "type": kind}
        if normal:
            q["normalized"] = True
        if bounds:
            q |= {"min": a.min(0).tolist(), "max": a.max(0).tolist()}
        out["accessors"].append(q)
        return len(out["accessors"]) - 1

    # the skeleton: the joints and whatever they hang from, nothing else of the body
    keep = set(body.joints)
    for n in list(keep):
        while n in body.up:
            n = body.up[n]
            keep.add(n)
    order = sorted(keep)
    new = {n: i for i, n in enumerate(order)}
    nodes = []
    for n in order:
        q = {k: v for k, v in body.nodes[n].items() if k in ("name", "translation", "rotation", "scale", "matrix")}
        kids = [new[c] for c in body.nodes[n].get("children", []) if c in new]
        nodes.append(q | ({"children": kids} if kids else {}))
    inverse = body.file.read(body.file.json["skins"][0]["inverseBindMatrices"]).astype(np.float32)
    out["skins"] = [{"joints": [new[n] for n in body.joints], "inverseBindMatrices": accessor(inverse, "MAT4", target=None)}]
    tops = [new[n] for n in order if n not in body.up]
    for name, verts, faces, uvs, weights, edge, material, flat in meshes:
        tri = np.array([(f[0], f[i], f[i + 1]) for f in faces for i in range(1, len(f) - 1)])
        tex = np.concatenate([np.asarray(u)[[0, i, i + 1]] for f, u in zip(faces, uvs) for i in range(1, len(f) - 1)])
        corner = tri.ravel()
        if flat:
            normal = np.repeat(np.cross(verts[tri[:, 1]] - verts[tri[:, 0]], verts[tri[:, 2]] - verts[tri[:, 0]]), 3, 0)
        elif open_ is None:
            normal = normals(verts, tri)[corner]
        else:
            back = np.linalg.inv(np.einsum("nb,bij->nij", weights, open_[:, :3, :3]))
            normal = np.einsum("nij,nj->ni", back, normals(moved(verts, weights, open_), tri))[corner]
        normal = normal / np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
        key = np.column_stack([corner, np.round(tex * 65536), np.round(normal * 200) if flat else np.zeros((len(corner), 1))]).astype(np.int64)
        _, first, index = np.unique(key, axis=0, return_index=True, return_inverse=True)
        at = corner[first]
        best = np.argsort(-weights[at], 1)[:, :4]
        much = np.take_along_axis(weights[at], best, 1)
        much = np.round(much / much.sum(1, keepdims=True) * 255)
        much[:, 0] += 255 - much.sum(1)
        best[much == 0] = 0
        index = index.reshape(-1)
        attributes = {
            "POSITION": accessor((verts[at] * 0.001).astype(np.float32), "VEC3", bounds=True), "NORMAL": accessor(normal[first].astype(np.float32), "VEC3"),
            "TEXCOORD_0": accessor(np.column_stack([tex[first, 0], 1 - tex[first, 1]]).astype(np.float32), "VEC2"),
            "JOINTS_0": accessor(best.astype(np.uint8), "VEC4"), "WEIGHTS_0": accessor(much.astype(np.uint8), "VEC4", normal=True),
            "_EDGE": accessor((np.where(edge[at] < 0, -1000, edge[at]) * 0.001).astype(np.float32)[:, None], "SCALAR"),
        }
        out["materials"].append(material)
        out["meshes"].append({"name": name, "primitives": [{"attributes": attributes, "indices": accessor(index.astype(np.uint16 if len(first) < 65535 else np.uint32), "SCALAR", target=34963), "material": len(out["materials"]) - 1}]})
        nodes.append({"name": name, "mesh": len(out["meshes"]) - 1, "skin": 0})
        tops.append(len(nodes) - 1)
    if pictures:
        out["images"] = [{"bufferView": view(raw), "mimeType": mime} for raw, mime in pictures]
        out["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
        out["textures"] = [{"source": i, "sampler": 0} for i in range(len(pictures))]
    out |= {"nodes": nodes, "scenes": [{"nodes": tops, "extras": extras}]}
    while len(data) % 4:
        data.append(0)
    out["buffers"] = [{"byteLength": len(data)}]
    text = json.dumps(out, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(data)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(data), b"BIN\0") + data)
