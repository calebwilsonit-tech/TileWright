"""The finished file itself, read back and tested: python check_person.py model.glb stored-folder facts.json
Bones, weights, clips and pictures are there; the 52 shapes move; and in every mouth pose tongue and teeth stay behind the lips."""
import json
import struct
import sys
from pathlib import Path

import numpy as np

from face import inside, store
from face.contract import ARKIT


def _some(job):
    parts, which = job
    return inside.check(parts, which)


def mouth_check(parts, which=None):
    """All poses, a share for each of six processes."""
    import multiprocessing

    which = list((which or inside.poses()).items())
    with multiprocessing.get_context("fork").Pool(6) as pool:
        got = pool.map(_some, [(parts, dict(which[i::6])) for i in range(6)])
    bad = [g for g in got if g["mouthPokes"]]
    return {"mouthPoses": sum(g["mouthPoses"] for g in got), "mouthPokes": sum(g["mouthPokes"] for g in got), **({"mouthWorst": bad[0]["mouthWorst"]} if bad else {}), "wrong": [w for g in bad for w in g["wrong"]]}


def main(path, folder, out):
    raw = Path(path).read_bytes()
    n = struct.unpack("<I", raw[12:16])[0]
    g, blob = json.loads(raw[20 : 20 + n]), memoryview(raw)[28 + n :]
    kinds, wide = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}, {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}

    def flat(view, offset, kind, count, w):
        b = g["bufferViews"][view]
        size = np.dtype(kind).itemsize * w
        step = b.get("byteStride", size)
        at = b.get("byteOffset", 0) + offset
        x = np.frombuffer(blob, "u1", (count - 1) * step + size, at)
        x = np.lib.stride_tricks.as_strided(x, (count, size), (step, 1)).copy()
        return x.view(kind).reshape(count, w)

    def get(i):
        a = g["accessors"][i]
        w, k = wide[a["type"]], kinds[a["componentType"]]
        out = flat(a["bufferView"], a.get("byteOffset", 0), k, a["count"], w).copy() if "bufferView" in a else np.zeros((a["count"], w), k)
        if "sparse" in a:
            s = a["sparse"]
            at = flat(s["indices"]["bufferView"], s["indices"].get("byteOffset", 0), kinds[s["indices"]["componentType"]], s["count"], 1).ravel()
            out[at] = flat(s["values"]["bufferView"], s["values"].get("byteOffset", 0), k, s["count"], w)
        return out

    wrong, facts = [], {"megabytes": round(len(raw) / 1e6, 1)}
    P, S, tris, seen, at = [], {k: [] for k in ARKIT}, 0, set(), None
    for m in g["meshes"]:
        names = m.get("extras", {}).get("targetNames", [])
        for p in m["primitives"]:
            v = get(p["attributes"]["POSITION"]).astype(float) * 1000
            P.append(v)
            at = v.min(0) if m["name"] == "face" else at
            tris += g["accessors"][p["indices"]]["count"] // 3
            for k in ARKIT:
                S[k].append(get(p["targets"][names.index(k)]["POSITION"]).astype(float) * 1000 if k in names else np.zeros_like(v))
            seen |= set(names)
            w = get(p["attributes"]["WEIGHTS_0"]).astype(float) if "WEIGHTS_0" in p["attributes"] else None
            if w is None or abs(w.sum(1) - 1).max() > 0.02:
                wrong.append(f"{m['name']}: corners that hang on no bone")
    P, S = np.concatenate(P), {k: np.concatenate(s) for k, s in S.items()}
    facts |= {"triangles": tris, "bones": sum(len(s["joints"]) for s in g.get("skins", [])), "clips": [a["name"] for a in g.get("animations", [])], "pictures": len(g.get("images", [])), "shapes": len(seen & set(ARKIT))}
    weak = [k for k in ARKIT if np.linalg.norm(S[k], axis=1).max() < 0.2]
    if weak:
        wrong.append("shapes that do nothing: " + ", ".join(weak))
    # the parts as they were made say what is lip, tooth and tongue; everything measured is the file's
    from scipy.spatial import cKDTree

    parts, _, about = store.load(folder)
    # the file stands with its feet around 0, the stored parts with the head's own middle there: one shift for everything
    P -= at - next(p for p in parts if p.name == "face").verts.min(0)
    tree, far = cKDTree(P), 0.0
    parts = [p for p in parts if p.name in ("face", "mouth")]
    for p in parts:
        d, i = tree.query(p.verts, k=6)
        # corners of two parts, or of a closed lip pair, can share a place: the one that also moves alike is meant
        move = sum(np.linalg.norm(S[k][i] - (p.shapes[k][:, None] if k in p.shapes else 0), axis=2) for k in ("jawOpen", "mouthFunnel", "mouthUpperUpLeft", "tongueOut"))
        j = i[np.arange(len(i)), np.argmin(d * 20 + move, 1)]
        used = np.unique(np.concatenate([np.asarray(f) for f in p.faces]))  # a corner no face uses is not written to a file
        far = max(far, float(np.linalg.norm(P[j] - p.verts, axis=1)[used].max()))
        p.verts, p.shapes = P[j], {k: S[k][j] for k in ARKIT}
    facts["filedPositionsOffBy_mm"] = round(far, 4)
    if far > 0.05:
        wrong.append(f"the file's face lies up to {far:.2f} mm away from the tested one")
    # as big and as placed as the test expects a head: 64 mm between the pupils, that middle at 0
    eyes = np.array(about["marks"]["leftEye"], float)
    k = 32.0 / abs(eyes[0])
    for p in parts:
        p.verts = (p.verts - (0, eyes[1], eyes[2])) * k
        p.shapes = {n_: d_ * k for n_, d_ in p.shapes.items()}
    found = mouth_check(parts)
    facts |= {k: found[k] for k in found if k.startswith("mouth")}
    # the test must be able to fail
    m = next(p for p in parts if p.name == "mouth")
    mine, was = m.names() == "upper teeth", m.verts.copy()
    m.verts[mine] += (0, 0, 12)
    facts["noticesTeethPushedForward"] = bool(inside.check(parts, dict(list(inside.poses().items())[:12]))["mouthPokes"])
    m.verts = was
    if found.get("mouthPokes"):
        wrong.append(f"{found['mouthPokes']} mouth poses poke through")
    facts["wrong"] = wrong + found.get("wrong", [])
    if facts["bones"] != 55:
        facts["wrong"].append(f"{facts['bones']} bones instead of 55")
    if facts["shapes"] != len(ARKIT):
        facts["wrong"].append(f"{facts['shapes']} face shapes instead of {len(ARKIT)}")
    if not facts["noticesTeethPushedForward"]:
        facts["wrong"].append("the mouth test does not notice teeth pushed through the lips")
    facts["face"] = about["made_from"]["face"]
    print(json.dumps(facts, indent=1))
    Path(out).write_text(json.dumps(facts))


if __name__ == "__main__":
    main(*sys.argv[1:])
