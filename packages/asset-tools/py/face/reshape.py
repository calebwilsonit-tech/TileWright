# SPDX-License-Identifier: GPL-3.0-or-later
"""Turns the face sliders of a generated person's finished file.

Its head is the engine's own head with settings, plus one smooth map onto the generated surface (gen3d/fit.py). The file carries both.
So a slider moves every corner by map(head with the new settings) - map(head with the old ones): what the generated form added stays,
pictures, body and clips are not touched, and at the old settings nothing changes at all. Plain numbers, no Blender."""

import base64
import json
import struct

import numpy as np

from . import inside
from .contract import ARKIT, Part
from .maths import smoothstep, triangles, vertex_normals
from .measured import assemble
from .measured.settings import resolve
from .tongue import Lip, fit

KIND = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}
WIDE = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
FIXED = {"neck", "neckWidth"}  # the neck is fitted to the body's collar


class File:
    """A GLB as numbers: read an accessor, put another in its place, write what is still used."""

    def __init__(self, path):
        with open(path, "rb") as f:
            raw = f.read()
        if raw[:4] != b"glTF":
            raise SystemExit("This is not a GLB file.")
        n = struct.unpack("<I", raw[12:16])[0]
        self.about, blob = json.loads(raw[20 : 20 + n]), memoryview(raw)[28 + n :]
        self.views = [bytes(blob[v.get("byteOffset", 0) : v.get("byteOffset", 0) + v["byteLength"]]) for v in self.about["bufferViews"]]

    def _flat(self, view, offset, kind, count, wide):
        size = np.dtype(kind).itemsize * wide
        step = self.about["bufferViews"][view].get("byteStride", size)
        x = np.frombuffer(self.views[view], "u1", (count - 1) * step + size, offset)
        return np.lib.stride_tricks.as_strided(x, (count, size), (step, 1)).copy().view(kind).reshape(count, wide)

    def get(self, i):
        a = self.about["accessors"][i]
        kind, wide = KIND[a["componentType"]], WIDE[a["type"]]
        out = self._flat(a["bufferView"], a.get("byteOffset", 0), kind, a["count"], wide) if "bufferView" in a else np.zeros((a["count"], wide), kind)
        if "sparse" in a:
            s = a["sparse"]
            at = self._flat(s["indices"]["bufferView"], s["indices"].get("byteOffset", 0), KIND[s["indices"]["componentType"]], s["count"], 1).ravel()
            out[at] = self._flat(s["values"]["bufferView"], s["values"].get("byteOffset", 0), kind, s["count"], wide)
        return out

    def put(self, old, x):
        """A new accessor like `old` with these numbers (32-bit floats); returns its place."""
        a = {k: v for k, v in self.about["accessors"][old].items() if k in ("type", "name")}
        x = np.asarray(x, "<f4")
        self.about["bufferViews"].append({"buffer": 0, "byteLength": x.nbytes})
        self.views.append(x.tobytes())
        self.about["accessors"].append({**a, "bufferView": len(self.views) - 1, "componentType": 5126, "count": len(x), "min": x.min(0).tolist(), "max": x.max(0).tolist()})
        return len(self.about["accessors"]) - 1

    def save(self, path):
        g = self.about
        used = set()

        def places(node, change):
            """Every accessor named anywhere in the file."""
            for m in node.get("meshes", []):
                for p in m["primitives"]:
                    for d in [p["attributes"], *p.get("targets", [])]:
                        d.update({k: change(v) for k, v in d.items()})
                    if "indices" in p:
                        p["indices"] = change(p["indices"])
            for s in node.get("skins", []):
                if "inverseBindMatrices" in s:
                    s["inverseBindMatrices"] = change(s["inverseBindMatrices"])
            for a in node.get("animations", []):
                for s in a["samplers"]:
                    s["input"], s["output"] = change(s["input"]), change(s["output"])

        places(g, lambda i: used.add(i) or i)
        new = {old: i for i, old in enumerate(sorted(used))}
        places(g, new.get)
        g["accessors"] = [g["accessors"][i] for i in sorted(used)]
        holders = [h for a in g["accessors"] for h in ([a] if "bufferView" in a else []) + ([a["sparse"]["indices"], a["sparse"]["values"]] if "sparse" in a else [])] + [i for i in g.get("images", []) if "bufferView" in i]
        keep = sorted({h["bufferView"] for h in holders})
        new = {old: i for i, old in enumerate(keep)}
        for h in holders:
            h["bufferView"] = new[h["bufferView"]]
        views, data, at = [], [], 0
        for i in keep:
            x = self.views[i]
            views.append({**g["bufferViews"][i], "byteOffset": at, "byteLength": len(x)})
            data.append(x + b"\0" * (-len(x) % 4))
            at += len(data[-1])
        g["bufferViews"], g["buffers"] = views, [{"byteLength": at}]
        head = json.dumps(g, separators=(",", ":")).encode()
        head += b" " * (-len(head) % 4)
        with open(path, "wb") as f:
            f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(head) + at) + struct.pack("<I4s", len(head), b"JSON") + head + struct.pack("<I4s", at, b"BIN\0"))
            f.writelines(data)


class Movement:
    """The map from the engine's head to the generated one (gen3d/fit.py: Map), for a head with these settings. `eyes`: each eye's own."""

    def __init__(self, carried, centre=None, scale=None):
        read = lambda s: np.frombuffer(base64.b64decode(s), "<f4").astype(float)  # noqa: E731
        self.c, self.w = read(carried["at"]).reshape(-1, 3), read(carried["by"]).reshape(-1, 3)
        self.eyes = []
        for side, (at, radius, middle, k, shift) in zip((1, -1), carried["eyes"]):
            at, middle, shift = (np.asarray(x, float) for x in (at, middle, shift))
            now = at if centre is None else centre * (side, 1, 1)
            self.eyes.append((now, radius if scale is None else 12.0 * scale, middle + now - at, float(k), shift))

    def eye(self, p, i):
        _, _, middle, k, shift = self.eyes[i]
        return middle + (p - middle) * k + shift

    def both(self, p):
        return np.where(p[:, :1] > 0, self.eye(p, 0), self.eye(p, 1))

    def __call__(self, p):
        p = np.asarray(p, float)
        out = np.empty_like(p)
        for i in range(0, len(p), 5000):
            q = p[i : i + 5000]
            far = np.sqrt(np.maximum((q**2).sum(1)[:, None] + (self.c**2).sum(1)[None] - 2 * q @ self.c.T, 0))
            out[i : i + 5000] = q + far @ self.w[:-4] + np.concatenate([np.ones((len(q), 1)), q], 1) @ self.w[-4:]
        for i, (centre, radius, *_) in enumerate(self.eyes):
            t = smoothstep(2.3, 1.3, np.linalg.norm(p - centre, axis=1) / radius)[:, None]
            out = out * (1 - t) + self.eye(p, i) * t
        return out


def similarity(a, b):
    """Scale, turn and shift that take points a to b best."""
    ca, cb = a.mean(0), b.mean(0)
    u, s, vt = np.linalg.svd((b - cb).T @ (a - ca) / len(a))
    d = np.diag([1, 1, np.sign(np.linalg.det(u @ vt))])
    r, k = u @ d @ vt, np.trace(np.diag(s) @ d) / ((a - ca) ** 2).sum(1).mean()
    return lambda p: (p - ca) @ r.T * k + cb


def carried(f, look, more, layout=None):
    """The engine's head with these settings, taken to the generated one: {part: (corners, {shape: movement})}, its eyes, the parts, and the
    mesh's layout, by which another head gets the same vertices."""
    made = assemble(f, {**look, "lashLength": 0, "browDensity": 0, "hairCount": 0}, test=False, layout=layout)  # hairs follow the skin
    move = Movement(more, made["centre"], made["style"].eye_scale)
    skin, region = made["parts"][0], made["region"]
    get = lambda key: np.array([float(t.get(key) or 0) for t in made["tags"]])  # noqa: E731
    along = get("t")
    line = skin.verts[(region == "lip") & (along > 0.55)]
    bite = similarity(line, move(line))
    out = {}
    for p in made["parts"]:
        go = {"face": move, "eyes": move.both, "eye corners": move.both, "mouth": bite}[p.name]
        at, jaw, shapes = go(p.verts), p.shapes.get("jawOpen"), {}
        for name, d in p.shapes.items():
            base = p.verts + jaw if name == "mouthClose" and jaw is not None else p.verts
            if p.name in ("eyes", "eye corners"):
                left = p.verts[:, :1] > 0  # an eye's corner never changes sides
                shapes[name] = d * np.where(left, move.eyes[0][3], move.eyes[1][3])
            else:
                shapes[name] = go(base + d) - go(base)
        out[p.name] = (at, shapes)
    # the line the lips meet on, from one corner to the other: what tongue and teeth are fitted to
    line = np.nonzero((region == "lip") & (get("ring") == 6))[0]
    line = line[np.argsort(get("s")[line])]
    top = get("top")[line] > 0
    return out, [move.eye(e[0][None], i)[0] for i, e in enumerate(move.eyes)], ({p.name: p for p in made["parts"]}, (line[~top], line[top])), made["info"]["layout"]


def nearest(points, to, count=6):
    """The `count` nearest of `to` and how much each counts."""
    near, much = np.empty((len(points), count), int), np.empty((len(points), count))
    size = (to**2).sum(1)
    for i in range(0, len(points), 2000):
        q = points[i : i + 2000]
        d = np.maximum((q**2).sum(1)[:, None] + size[None] - 2 * q @ to.T, 0)
        j = np.argpartition(d, count, 1)[:, :count]
        near[i : i + 2000] = j
        much[i : i + 2000] = 1 / (np.sqrt(np.take_along_axis(d, j, 1)) + 0.5) ** 2
    return near, much / much.sum(1, keepdims=True)


def reshape(job):
    """job: {"model", "glb", "face": {slider: value}}. Writes the new file and says what was measured."""
    file = File(job["model"])
    g = file.about
    root = next((n for n in g["nodes"] if "carried" in str(n.get("extras", {}).get("tw_face", ""))), None)
    if root is None:
        raise SystemExit("This model does not carry a generated face. Its sliders cannot be turned.")
    about = json.loads(root["extras"]["tw_face"])
    size, was, look = float(about["size"]), about["face"], about["skin"]
    asked = {k: v for k, v in job["face"].items() if v != was.get(k)}
    if FIXED & set(asked):
        raise SystemExit("The neck is fitted to this body's collar, so its sliders stay.")
    now = resolve(None, {**was, **asked})[0]
    old, eyes0, (parts, lips), layout = carried(was, look, about["carried"])
    new, eyes1 = carried(now, look, about["carried"], layout)[:2]
    # the neck stays in its collar
    face = parts["face"]
    hold = (1 - face.weights["neck"] * smoothstep(-84, -112, old["face"][0][:, 1]))[:, None]
    moves = {}
    for name, (at, shapes) in old.items():
        by = hold if name == "face" else 1.0
        moves[name] = ((new[name][0] - at) * by * size, {k: (new[name][1][k] - d) * by * size for k, d in shapes.items()})

    # every corner's new place first, then the test, and only then the file
    found, seen, skin_at = {}, {}, None
    for m in sorted(g["meshes"], key=lambda m: m["name"] != "face"):  # the face first: hairs follow it
        name, names = m["name"], m.get("extras", {}).get("targetNames", [])
        if name == "body":
            continue
        if len(m["primitives"]) != 1:
            raise SystemExit("This file was changed by another program. Its sliders cannot be turned.")
        for p in m["primitives"]:
            attributes = p["attributes"]
            source = np.round(file.get(attributes["_TW_SOURCE"]).ravel()).astype(int)
            verts, tris = file.get(attributes["POSITION"]).astype(float) * 1000, file.get(p["indices"]).ravel().astype(int).reshape(-1, 3)
            count = source.max() + 1
            weld = np.zeros((count, 3))
            weld[source] = verts
            if name in moves:
                whole, shaped = moves[name]
                step, shape_steps = whole[:count], {k: d[:count] for k, d in shaped.items()}
            else:
                near, much = nearest(weld, skin_at[0])
                near = skin_at[1][near]
                blend = lambda x: (x[near] * much[..., None]).sum(1)  # noqa: B023, E731
                step, shape_steps = blend(moves["face"][0]), {k: blend(d) for k, d in moves["face"][1].items() if k in names}
            shapes = {}
            for k, target in zip(names, p.get("targets", [])):
                d = file.get(target["POSITION"]).astype(float) * 1000
                shapes[k] = d, d + shape_steps[k][source] if k in shape_steps else d
            if name == "face":
                skin_at = weld[np.unique(source)], np.unique(source)
            seen[name] = [p, source, source[tris], verts, verts + step[source], shapes]
            found[name] = round(float(np.linalg.norm(step, axis=1).max()), 2)

    mouth = poses(seen, parts, lips, size, eyes1)
    if mouth["mouthPokes"]:
        raise SystemExit(f"With these sliders the tongue or the teeth come through the lips in {mouth['mouthPokes']} of {mouth['mouthPoses']} mouth poses, so nothing was saved. Try a smaller change.")
    for p, source, t, verts, moved, shapes in seen.values():
        write(file, p, source, t, verts, moved, shapes)

    # --- the eyes' bones
    by_name = {n.get("name"): i for i, n in enumerate(g["nodes"])}
    parent = {c: i for i, n in enumerate(g["nodes"]) for c in n.get("children", [])}
    turn = np.eye(3)
    chain = []
    i = parent.get(by_name["leftEye"])
    while i is not None:
        chain.append(i)
        i = parent.get(i)
    for i in reversed(chain):
        turn = turn @ rotation(g["nodes"][i].get("rotation", (0, 0, 0, 1)))
    inverse = {s["inverseBindMatrices"]: file.get(s["inverseBindMatrices"]) for s in g["skins"]}
    for bone, a, b in zip(("leftEye", "rightEye"), eyes0, eyes1):
        i, way = by_name[bone], (b - a) * size / 1000
        inner = way @ turn  # as its parent sees it
        g["nodes"][i]["translation"] = (np.array(g["nodes"][i].get("translation", (0, 0, 0))) + inner).tolist()
        for s in g["skins"]:
            if i in s["joints"]:
                m = inverse[s["inverseBindMatrices"]][s["joints"].index(i)].reshape(4, 4)  # by columns
                m[3, :3] -= way @ m[:3, :3]
        for anim in g.get("animations", []):
            for c in anim["channels"]:
                if c["target"].get("node") == i and c["target"]["path"] == "translation":
                    s = anim["samplers"][c["sampler"]]
                    s["output"] = file.put(s["output"], file.get(s["output"]) + inner)
    for s in g["skins"]:
        x = inverse[s["inverseBindMatrices"]]
        s["inverseBindMatrices"] = file.put(s["inverseBindMatrices"], x)
        for k in ("min", "max"):
            del g["accessors"][-1][k]

    about["face"] = now
    root["extras"]["tw_face"] = json.dumps(about)
    if "tw_marks" in root["extras"]:
        spots = json.loads(root["extras"]["tw_marks"])
        spots["leftEye"] = (np.array(spots["leftEye"]) + np.array([1, -1, 1]) * ((eyes1[0] - eyes0[0]) * size / 1000)[[0, 2, 1]]).round(6).tolist()
        root["extras"]["tw_marks"] = json.dumps(spots)
    for scene in g["scenes"]:  # its lighter levels show the face as it was
        scene.get("extras", {}).pop("tw_lods", None)
    file.save(job["glb"])
    return {**mouth, "moved": found, "face": now}


def write(file, p, source, t, verts, moved, shapes):
    """The new places into the file, and every normal turned as much as the surface under it was."""
    def normals(x):
        weld = np.zeros((source.max() + 1, 3))
        weld[source] = x
        return vertex_normals(weld, t)[source]

    attributes = p["attributes"]
    before, after = normals(verts), normals(moved)
    turned = file.get(attributes["NORMAL"]) + after - before
    attributes["POSITION"] = file.put(attributes["POSITION"], moved / 1000)
    attributes["NORMAL"] = file.put(attributes["NORMAL"], turned / np.maximum(np.linalg.norm(turned, axis=1, keepdims=True), 1e-9))
    for target, (was, now) in zip(p.get("targets", []), shapes.values()):
        target["POSITION"] = file.put(target["POSITION"], now / 1000)
        if "NORMAL" in target:
            target["NORMAL"] = file.put(target["NORMAL"], file.get(target["NORMAL"]) + (normals(moved + now) - after) - (normals(verts + was) - before))


def poses(seen, parts, lips, size, eyes):
    """The 710 mouth poses on the corners as they will be in the file. When something pokes through, tongue and teeth are fitted to the
    lips again and it is tested once more."""
    made = []
    for name in ("face", "mouth"):
        _, source, _, _, verts, shapes = seen[name]
        p = parts[name]
        q = Part(name, np.tile(verts.mean(0), (len(p.verts), 1)), p.faces, p.tex, p.material)
        q.verts[source], q.what = verts, p.what
        for k in ARKIT:
            q.shapes[k] = np.zeros_like(q.verts)
            if k in shapes:
                q.shapes[k][source] = shapes[k][1]
        made.append(q)
    # as big and as placed as the test expects a head: 64 mm between the pupils, that middle at 0
    k = 32.0 / abs(eyes[0][0] * size)
    line = made[0].names() == "lip"
    middle = np.array([0, *(made[0].verts[line].mean(0)[1:] + (71 / k, -27 / k))])
    for q in made:
        q.verts = (q.verts - middle) * k
        q.shapes = {n: d * k for n, d in q.shapes.items()}
    got = inside.check(made)
    if got["mouthPokes"]:
        fit(made, Lip(made[0], *lips, rooted=True), around=18)
        got = inside.check(made)
        inner = made[1]
        _, source, _, _, _, shapes = seen["mouth"]
        seen["mouth"][4] = (inner.verts / k + middle)[source]
        seen["mouth"][5] = {n: (was, inner.shapes[n][source] / k) for n, (was, _) in shapes.items()}
    return {n: got[n] for n in ("mouthPoses", "mouthPokes")}


def rotation(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
