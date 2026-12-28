"""Reads a generated GLB (one plain mesh, maybe with a colour per corner) straight from its bytes, in a blink, with split corners joined."""
import json
import struct

import numpy as np

KIND = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}


def load(path, join=False):
    """vertices, triangles, linear colours (or None)"""
    with open(path, "rb") as f:
        f.read(12)
        head = json.loads(f.read(struct.unpack("<II", f.read(8))[0]))
        blob = f.read(struct.unpack("<II", f.read(8))[0])

    def get(i):
        a = head["accessors"][i]
        b = head["bufferViews"][a["bufferView"]]
        n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
        x = np.frombuffer(blob, KIND[a["componentType"]], a["count"] * n, b.get("byteOffset", 0) + a.get("byteOffset", 0))
        return x.reshape(-1, n) if n > 1 else x

    p = head["meshes"][0]["primitives"][0]
    v, t = get(p["attributes"]["POSITION"]).astype(float), get(p["indices"]).astype(np.int64).reshape(-1, 3)
    c = get(p["attributes"]["COLOR_0"])[:, :3].astype(float) if "COLOR_0" in p["attributes"] else None
    if c is not None and not np.isfinite(c).all():
        bad = ~np.isfinite(c).all(1)
        c = c.copy()
        c[bad] = np.median(c[~bad], 0)
    if join:
        key = np.round(v / 1e-6).astype(np.int64)
        _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
        v, t, c = v[first], back.ravel()[t], None if c is None else c[first]
        t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
    return v, t, c


def save(path, v, t, c=None):
    """The same kind of file back: one mesh, linear colours."""
    v, t = np.asarray(v, "<f4"), np.asarray(t, "<u4")
    parts, views, acc = [v.tobytes()], [], [{"bufferView": 0, "componentType": 5126, "count": len(v), "type": "VEC3", "min": v.min(0).tolist(), "max": v.max(0).tolist()}]
    parts.append(t.tobytes())
    acc.append({"bufferView": 1, "componentType": 5125, "count": t.size, "type": "SCALAR"})
    names = {"POSITION": 0}
    if c is not None:
        parts.append(np.asarray(c, "<f4").tobytes())
        acc.append({"bufferView": 2, "componentType": 5126, "count": len(v), "type": "VEC3"})
        names["COLOR_0"] = 2
    at = 0
    for i, p in enumerate(parts):
        views.append({"buffer": 0, "byteOffset": at, "byteLength": len(p), "target": 34963 if i == 1 else 34962})
        at += len(p)
    head = json.dumps({"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}], "meshes": [{"primitives": [{"attributes": names, "indices": 1}]}], "accessors": acc, "bufferViews": views, "buffers": [{"byteLength": at}]}).encode()
    head += b" " * (-len(head) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(head) + 8 + at) + struct.pack("<I4s", len(head), b"JSON") + head + struct.pack("<I4s", at, b"BIN\0"))
        for p in parts:
            f.write(p)


def plug(src, out, high=0.13):
    """A bust is open underneath, and an open shell comes out of `solid` as two walls. A block in its foot closes it (cut it off later)."""
    v, t, c = load(src)
    lo, hi = v.min(0), v.max(0)
    tall = hi[1] - lo[1]
    a, b = lo + (0.02 * tall, -0.01 * tall, 0.02 * tall), np.array([hi[0] - 0.02 * tall, lo[1] + high * tall, hi[2] - 0.02 * tall])
    box = np.array([[x, y, z] for x in (a[0], b[0]) for y in (a[1], b[1]) for z in (a[2], b[2])])
    f = np.array([[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]])
    save(out, np.r_[v, box], np.r_[t, f + len(v)], None if c is None else np.r_[c, np.tile(np.median(c, 0), (8, 1))])


def tint(fine, coarse, out):
    """The carved form has no colours: it takes them from the rough one it was carved from (they lie in the same place)."""
    from scipy.spatial import cKDTree

    v, t, _ = load(fine, True)
    q, _, c = load(coarse, True)
    d, i = cKDTree(q).query(v, k=4, workers=-1)
    w = 1 / (d + 1e-5) ** 2
    save(out, v, t, (c[i] * (w / w.sum(1, keepdims=True))[..., None]).sum(1))


if __name__ == "__main__":
    import sys

    if sys.argv[1] != 'tint':
        raise ValueError('Expected tint')
    tint(*sys.argv[2:])
