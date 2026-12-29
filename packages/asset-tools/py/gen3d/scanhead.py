"""A generated head to a finished moving one, in steps that are kept on disk so any of them can be done again alone.

    python scanhead.py folder scan  head.glb          where its face is, in the engine's own millimetres
    python scanhead.py folder fit   bald.png          the engine's sliders, turned until its head is this one
    python scanhead.py folder carry                   every moving part taken onto the generated surface, and checked
    python scanhead.py folder paint front.png [side=picture.png …]    skin from the pictures, small forms from the scan

The folder holds subject.json (whom to paint, person.py) and look.json (the skin's colours).
"""

import base64
import json
import os
import pickle
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from PIL import Image

import fit
import gl
import head
import marks
import raw
import skin


def scan(at, model):
    """The generated head in roughly our space: found by its own face points, looked at twice (the second time close up)."""
    v, t, c = raw.load(model, True)
    c = None if c is None else np.clip(c, 0, 1) ** (1 / 2.2)
    lo, hi = v.min(0), v.max(0)
    m = gl.Mesh(v, t, colour=c)
    # `place` later puts the pictures' camera here too: raw = the space the pictures were made in
    whole = {"centre": (lo + hi) / 2, "distance": (hi[1] - lo[1]) / 2 / 0.92 / np.tan(np.radians(10)), "fov": 20.0}
    p, w = marks.on_mesh(m, whole, angles=(0,), size=1024, colours=c is not None)
    eyes = p[marks.LEFT_EYE].mean(0), p[marks.RIGHT_EYE].mean(0)
    k = np.linalg.norm(eyes[0] - eyes[1]) / 64.0  # raw units in one of our millimetres
    middle = (eyes[0] + eyes[1]) / 2
    near = {"centre": middle + np.array([0, -28, -40]) * k, "distance": 1000 * k, "fov": 17.0}
    p, w = marks.on_mesh(m, near, colours=c is not None)
    cam = gl.camera(0, 0, **near)
    Image.fromarray(np.concatenate([marks.shaded(m.draw(cam, (900, 900)), cam) if c is not None else gl.clay(m.draw(cam, (900, 900)), cam)] + [gl.clay(m.draw(q, (900, 900)), q) for q in (gl.camera(0, 0, **near), gl.camera(35, 0, **near), gl.camera(90, 0, **near))], 1)).save(at / "scan.png")
    # the head only; the bust is the body's business
    q, n, c = skin.outside(m, middle + np.array([0, -30, -75]) * k, 210 * k, 0.45 * k)
    m.free()
    ours = (q - middle) / k
    keep = (ours[:, 1] > -235) & (np.abs(ours[:, 0]) < 130)
    ours, n, c = ours[keep], n[keep], c[keep]
    p = (p - middle) / k
    out = outward(ours, n, p[152][1])
    ours, n, c = ours[out], n[out], c[out]
    # one picture from the front says little of how deep a head is: behind the face it takes the proportions its kind has
    like = fit.head(fit.resolve(json.loads((at / "subject.json").read_text())["kind"])[0])["skin"]
    of = long(like, -119.0)
    want, got = of[2] / of[1], long(ours, p[152][1])
    start = (p[33][2] + p[263][2]) / 2 - 8
    by = float(np.clip((want * got[1] - (got[0] - start)) / max(got[2] - (got[0] - start), 1), 0.6, 1.15)) if got[2] > 60 else 1.0
    print(f"scan: {got[2] / got[1]:.2f} as deep as high, this kind has {want:.2f}: what lies behind the face is made {by:.2f} times as deep")
    ours, n = fit.deepen(ours, start, by, n)
    p = fit.deepen(p, start, by)
    np.savez(at / "scan.npz", v=ours.astype("f4"), n=n.astype("f4"), c=c.astype("f4"), p=p, w=w, middle=middle, k=k, deepen=(start, by))
    print(f"scan: {len(v)} corners became {len(ours)} clean points, one unit is {1 / k:.0f} mm, points trusted {w.mean():.2f}")


def outward(v, n, chin):
    """Which points of the neck are its outside. A bust is open at the bottom, and whoever looks into it from below sees the throat from within:
    skin that faces the neck's own middle. Our nape would be laid onto that."""
    ok = np.ones(len(v), bool)
    for y in np.arange(chin - 5, v[:, 1].min() - 6, -6.0):
        here = np.nonzero(np.abs(v[:, 1] - y + 3) <= 3)[0]
        middle_ = here[np.abs(v[here, 0]) < 20]
        if len(middle_) < 20:
            continue
        way = v[here][:, [0, 2]] - (0, (v[middle_, 2].min() + v[middle_, 2].max()) / 2)
        ok[here] = (n[here][:, [0, 2]] * way).sum(1) > -0.25 * np.linalg.norm(way, axis=1)
    print(f"scan: {(~ok).sum()} points of the neck were its inside and are left out")
    return ok


def long(v, chin):
    """Of a head that looks along +z: (where its nose ends, how high it is from the chin to the crown, how deep from the nose to the back)."""
    near = np.abs(v[:, 0]) < 25
    high = v[near, 1].max() - chin
    back = near & (v[:, 1] > chin + 0.35 * high)
    nose = v[near & (v[:, 1] > chin), 2].max()
    return nose, high, nose - v[back, 2].min()


def opening(p):
    """How far the lids stand apart, in millimetres of a face with 64 of them between its eyes. `p`: the 478 points, in a picture or on a mesh."""
    apart = np.linalg.norm(p[marks.LEFT_EYE].mean(0) - p[marks.RIGHT_EYE].mean(0)) / 64
    return float(np.mean([np.linalg.norm(p[a] - p[b]) for a, b in ((386, 374), (159, 145), (385, 380), (158, 153))]) / apart)


def lids(f, got, picture):
    """A generated head has blank or dark eyes, and its lids are misread by millimetres: a calm face would stare. The picture it was made
    from shows how far they are open."""
    seen = marks.find(np.asarray(Image.open(picture).convert("RGB")))
    if seen is None:
        return f, got
    want, spec = opening(seen), fit.TABLE["face"]["eyeOpen"]
    was = now = opening(got[0])
    for _ in range(4):
        if abs(now - want) < 0.15:
            break
        f = {**f, "eyeOpen": round(float(np.clip(f["eyeOpen"] * want / now, spec["min"], spec["max"])), 4)}
        got = fit.look_at(f)
        now = opening(got[0])
    print(f"fit: lids {was:.1f} mm apart, {want:.1f} in the picture, now {now:.1f}")
    return f, got


def turn(at, picture):
    d = np.load(at / "scan.npz")
    v = d["v"]
    keep = v[v[:, 1] > -200]
    pick = keep[np.random.default_rng(1).choice(len(keep), min(len(keep), 400000), replace=False)]
    start = fit.resolve(json.loads((at / "subject.json").read_text())["kind"])[0]
    f, place, got = fit.turn_sliders(d["p"], d["w"], pick, start, rounds=5, workers=min(10, os.cpu_count() or 4))
    f, got = lids(f, got, picture)
    V, P = place(v), place(d["p"])
    np.savez(at / "placed.npz", v=V.astype("f4"), p=P, ours=got[0], ourw=got[1], middle=place(np.zeros((1, 3)))[0], x=place(np.eye(3)), n=d["n"] @ (place(np.eye(3)) - place(np.zeros((1, 3)))) / np.linalg.norm(place(np.eye(3)) - place(np.zeros((1, 3))), axis=1).mean())
    (at / "face.json").write_text(json.dumps(f, indent=1))
    print(json.dumps(f))


def carry(at):
    from face.measured import assemble

    f, look = fit.resolve(None, json.loads((at / "face.json").read_text()), json.loads((at / "look.json").read_text()))  # its hair is generated too: hairCount 0
    made = assemble(f, look)
    made = {"parts": made["parts"], "tags": made["tags"], "region": made["region"], "centre": made["centre"], "style": SimpleNamespace(eye_scale=made["style"].eye_scale), "info": made["info"]}
    d, s = np.load(at / "placed.npz"), np.load(at / "scan.npz")
    # points seen on our finished head, by the same finder
    V = d["v"].astype(float)
    n = d["n"].astype(float)
    done, found, more = fit.carry(made, {"ours": d["ours"], "theirs": d["p"], "trust": d["ourw"] * s["w"]}, V, n)
    pickle.dump([{k: v for k, v in vars(p).items() if _keeps(v)} | {"_class": (type(p).__module__, type(p).__qualname__)} for p in done], open(at / "parts.pkl", "wb"))
    pickle.dump({"eyes": more["eyes"], "map": (more["map"].c, more["map"].w), "moves": [(c, r, m.middle, m.k, m.shift) for c, r, m in more["moves"]]}, open(at / "carried.pkl", "wb"))
    (at / "checks.json").write_text(json.dumps(found, default=str, indent=1))
    print({k: v for k, v in found.items() if not isinstance(v, (dict, list)) or k == "wrong"})
    show(at / "carried.png", done)
    if found["mouthPokes"]:
        raise SystemExit(f"In {found['mouthPokes']} of {found['mouthPoses']} mouth poses the tongue or the teeth come through this face. Try another seed.")


# the sides the painter is shown: degrees round, degrees up, and what it is told it sees
SIDES = {"half-left": (48, 4, "three-quarter view from the left"), "half-right": (-48, 4, "three-quarter view from the right"), "left": (95, 0, "side view, facing the left edge of the picture"),
         "right": (-95, 0, "side view, facing the right edge of the picture"), "back": (180, 0, "view from behind"), "above": (0, 62, "view from above, looking down on the top of the head and the forehead"), "below": (0, -38, "view from below, looking up at the chin, nostrils and neck")}


def side_camera(name):
    turn, up, _ = SIDES[name]
    return gl.camera(turn, up, np.array([0, -38.0, -55.0]), 1300, 17.0)


def bones(at):
    """The head's five bones, where this head has them."""
    from face.measured import mesh as face_mesh

    f = fit.resolve(None, json.loads((at / "face.json").read_text()))[0]
    carried = pickle.load(open(at / "carried.pkl", "rb"))
    space = object.__new__(fit.Map)
    (space.c, space.w), space.eyes = carried["map"], []
    info = face_mesh.build(f)[4]
    face = parts_of(at)[0]
    return head.bones_of(space, {k: carried["eyes"][k] for k in (1, -1)}, info, face.verts[info["bottom"]])[0]


class Painter:
    """Lays pictures on the finished head. `front`: the picture the head was made from; `more`: pictures painted over our own renders."""

    def __init__(self, at, front, more):
        self.at, self.front, self.more = at, front, more
        self.scan, self.placed = np.load(at / "scan.npz"), np.load(at / "placed.npz")

    def front_camera(self):
        """The camera the 3D model believed in, moved to our space."""
        d, s = self.placed, self.scan
        o, X = d["middle"], d["x"] - d["middle"]
        size = np.linalg.norm(X, axis=1).mean()
        turn = X / size  # rows: where our x, y, z axes went
        k = float(s["k"])
        away = 1.1 * 0.5 / np.tan(np.radians(10)) / k
        centre = -s["middle"] / k
        cam = gl.camera(0, 0, (0, 0, 0), away * size, 20.0, 1.0)
        view = np.eye(4)
        view[:3, :3] = turn
        move = np.eye(4)
        move[:3, 3] = -(o + centre @ X)
        cam["view"] = cam["view"] @ view @ move
        cam["eye"] = o + centre @ X + np.array([0, 0, away * size]) @ turn
        return cam

    def folded(self, atlas):
        """0..1: skin that lies folded away while the eye is open and is pulled out by a blink; no picture shows it truly."""
        f = self.face
        shut = f.verts + sum(f.shapes[k] for k in ("eyeBlinkLeft", "eyeBlinkRight"))
        size = lambda v: np.linalg.norm(np.cross(v[atlas.tris[:, 1]] - v[atlas.tris[:, 0]], v[atlas.tris[:, 2]] - v[atlas.tris[:, 0]]), axis=1)  # noqa: E731
        ratio = np.clip((size(shut) + 1e-3) / (size(f.verts) + 1e-3), 0, 20)
        n = len(f.verts)
        at = np.bincount(atlas.tris.ravel(), np.repeat(ratio, 3), n) / np.maximum(np.bincount(atlas.tris.ravel(), minlength=n), 1)
        fold = np.clip((at - 1.35) / 0.7, 0, 1) * (np.linalg.norm(shut - f.verts, axis=1) > 0.4)
        return gl.Mesh(atlas.verts, atlas.tris, None, atlas.uv, np.repeat(fold[:, None], 3, 1)).draw(None, (atlas.size,) * 2)["col"][..., 0]

    def __call__(self, atlas, colour, normal, orm, marks_):
        import cv2

        import paint
        from face.maths import smoothstep

        base = paint.lin(colour.astype(np.float32))
        lip, inner = (gl.Mesh(atlas.verts, atlas.tris, None, atlas.uv, np.stack([marks_[:, 1], marks_[:, 4], marks_[:, 3]], 1)).draw(None, (atlas.size,) * 2)["col"][..., k] for k in (0, 1))
        eyes = gl.Mesh(self.eyes.verts, self.eye_tris)
        seen = []
        cam = self.front_camera()
        pic = np.asarray(Image.open(self.front).convert("RGBA").resize((2048, 2048), Image.LANCZOS))
        alpha, pic = pic[..., 3].copy(), pic[..., :3].copy()
        have, want = marks.find(cv2.resize(pic, (1024, 1024), interpolation=cv2.INTER_AREA)), None
        look = self.render(atlas, paint.enc(base), cam, 1024)
        want = marks.find(look)
        Image.fromarray(np.concatenate([look, cv2.resize(pic, (1024, 1024))], 1)).save(self.at / "front-match.png")
        if have is None or want is None:
            raise SystemExit("paint: the face was not found in the front picture or on our head")
        off = np.linalg.norm(have - want, axis=1)
        print(f"paint: front picture lies {np.median(off):.1f} pixels from our head before it is bent to fit (of 1024), worst {off.max():.1f}")
        pic = paint.warp_by_points(np.dstack([pic, alpha]), have * 2, want * 2)
        c, w = paint.sample(atlas, pic[..., :3], cam, [eyes], pic[..., 3] > 250, power=1.6, edge=14)
        seen.append((c, w * 1.3))
        for name, path in self.more.items():
            cam = side_camera(name)
            im = np.asarray(Image.open(path).convert("RGB").resize((2048, 2048), Image.LANCZOS))
            c, w = paint.sample(atlas, im, cam, [eyes], None, power=2.5)
            seen.append((c, w))
        # what stays by rule: the inside of mouth and nose, and the lid's own edge
        rule = np.clip(np.maximum(inner * 1.5, self.folded(atlas)), 0, 1).astype(np.float32)
        seen = [(c, (w * (1 - rule)).astype(np.float32)) for c, w in seen]
        out, know = paint.blend(atlas, seen, base, say=print)
        out = paint.unlight(out, base, atlas, 0.45)
        # round the eyes the photograph's light sits deepest, and the brows move over it: there the broad tone is the skin's own
        q = atlas.pos.astype(float)
        d = np.linalg.norm((np.stack([np.abs(q[..., 0]), q[..., 1], q[..., 2]], 2) - self.eye_centre - (0, 4, 0)) / np.array([24, 19, 30]), axis=2)
        socket = (smoothstep(1.55, 0.95, d) * atlas.mask)[..., None]
        m = atlas.mask.astype(np.float32)
        low, own = (paint._spread(atlas, c, m, atlas.size / 40)[0] for c in (out, base))
        ring = atlas.mask & (d > 1.5) & (d < 2.6)
        own = own * (np.median(low[ring], 0) / np.maximum(np.median(own[ring], 0), 1e-4))
        out = out * np.clip(own / np.maximum(low, 1e-4), 0.4, 2.5) ** (0.65 * socket)
        self.linear, self.known = out, know
        new = paint.enc(out)
        # one tone for all bare skin; brows, lips, ears' insides and the scalp keep theirs
        from scipy.spatial import cKDTree

        ys, xs = np.nonzero(atlas.mask[::4, ::4])
        spots = atlas.pos[::4, ::4][ys, xs]
        away = cKDTree(self.brows.verts[::3]).query(spots, distance_upper_bound=9)[0]
        here = np.zeros(atlas.mask[::4, ::4].shape, np.float32)
        here[ys, xs] = smoothstep(4.5, 2, np.minimum(away, 9))
        # a brow is grey-brown hair; red shade between its hairs is skin and is evened like the rest
        lab = cv2.cvtColor(np.clip(new[::4, ::4], 0, 1).astype(np.float32), cv2.COLOR_RGB2LAB)
        lab = cv2.GaussianBlur(lab, (0, 0), 2)
        here *= smoothstep(13, 7, np.hypot(lab[..., 1], lab[..., 2]))
        top = self.eye_centre[1]
        scalp = np.maximum(smoothstep(62, 80, q[..., 1] - top), smoothstep(-55, -75, q[..., 2] - self.eye_centre[2]) * smoothstep(-80, -60, q[..., 1] - top))
        skip = np.clip(np.maximum.reduce([cv2.resize(here, (atlas.size,) * 2), np.clip(lip * 1.6, 0, 1), inner, scalp]), 0, 1)
        # the hollow between the brow's inner end and the corner of the eye
        d = np.linalg.norm((np.stack([np.abs(q[..., 0]), q[..., 1]], 2) - (self.eye_centre[0] * 0.52, top + 11)) / np.array([13, 13]), axis=2)
        lash = np.linalg.norm((np.stack([np.abs(q[..., 0]), q[..., 1]], 2) - self.eye_centre[:2]) / np.array([17, 7]), axis=2)
        calm = smoothstep(1.25, 0.75, d) * smoothstep(0.9, 1.3, lash) * (q[..., 2] > self.eye_centre[2] - 20)
        new = paint.even(new, atlas, skip, self.folded(atlas), calm=calm, lips=np.clip(lip * 2 + inner, 0, 1))
        # the scan's own small forms, then pores over them
        V = self.placed["v"].astype(float)
        near = paint.scan_normals(atlas, V, None, self.placed["n"].astype(float), 2.5)
        t_n = paint.tangent_normals(atlas, near)
        # behind the ears the surface was followed only broadly: there the scan's slopes show our mesh's rows as ripples
        plain = gl.Mesh(self.face.verts, atlas.tris, None, atlas.uv, np.repeat((self.face.names() != "ear")[:, None].astype(float), 3, 1)).draw(None, (atlas.size,) * 2)["col"][..., :1]
        flat = paint.smooth(-45.0, -75.0, atlas.pos[..., 2])[..., None] * atlas.mask[..., None] * plain
        t_n = t_n * (1 - flat) + np.array([0, 0, 1.0]) * flat
        size = atlas.size
        eye = self.eye_centre
        p = atlas.pos.astype(float)
        d = np.linalg.norm((np.stack([np.abs(p[..., 0]), p[..., 1], p[..., 2]], 2) - eye) / np.array([19, 13, 20]), axis=2)
        keep = smoothstep(0.85, 1.25, d) * (1 - np.clip(lip * 0.6 + inner, 0, 1)) * smoothstep(p[..., 1][atlas.mask].min() + 4, p[..., 1][atlas.mask].min() + 18, p[..., 1])
        t_n = t_n * keep[..., None] + np.array([0, 0, 1.0]) * (1 - keep[..., None])
        height = paint.detail_height(out, atlas, size / 2600, size / 400, 0.05) * np.clip(know, 0, 1)
        fine = np.asarray(normal, np.float32) * 2 - 1
        n = paint.add_normals(t_n, fine * np.array([0.8, 0.8, 1.0]))
        del height
        n /= np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-9)
        return new.astype(np.float32), np.where(atlas.mask[..., None], n * 0.5 + 0.5, normal).astype(np.float32), orm

    def render(self, atlas, colour, cam, size, light=True):
        """Our head with this skin and its own eyes, as the finder and the painter are shown it. `colour`: encoded picture, row 0 = v 0."""
        import cv2

        b = atlas.mesh.draw(cam, (size, size))
        uv = b["uv"] * atlas.size - 0.5
        c = cv2.remap(colour.astype(np.float32), uv[..., 0].astype(np.float32), uv[..., 1].astype(np.float32), cv2.INTER_LINEAR)
        e = gl.Mesh(self.eyes.verts, self.eye_tris, colour=self.eye_colour)
        q = e.draw(cam, (size, size))
        e.free()
        far = lambda x: np.where(x["mask"], np.linalg.norm(x["pos"] - cam["eye"], axis=2), 1e9)  # noqa: E731
        use = far(q) < far(b)
        c = np.where(use[..., None], q["col"], c)
        both = {k: np.where(use[..., None] if b[k].ndim == 3 else use, q[k], b[k]) for k in ("pos", "nrm", "mask")}
        shade = gl.clay(both, cam, colour=(0.8,) * 3).astype(float) / 255 if light else np.ones((size, size, 3))
        out = np.where(both["mask"][..., None], np.clip(c * (0.45 + 0.6 * shade), 0, 1), 1.0)
        return (out * 255).astype(np.uint8)


def packed(carried):
    """The movement from the engine's own head to this one, small enough to travel with the model: its sliders can be turned later without
    the generated form (tw_person.py, "reshape")."""
    pack = lambda a: base64.b64encode(np.asarray(a, "<f4").tobytes()).decode()  # noqa: E731
    c, w = carried["map"]
    return {"at": pack(c), "by": pack(w), "eyes": [[np.asarray(x, float).round(5).tolist() for x in e] for e in carried["moves"]]}


def paint_(at, front, *more):
    from face.maths import triangles

    size = 4096 if more else 2048
    f, look = fit.resolve(None, json.loads((at / "face.json").read_text()), json.loads((at / "look.json").read_text()))
    parts = parts_of(at)
    p = Painter(at, front, dict(m.split("=") for m in more))
    p.face = parts[0]
    p.eyes = next(q for q in parts if q.name == "eyes")
    p.brows = next(q for q in parts if q.name == "brows")
    p.eye_tris = triangles(p.eyes.faces)
    carried = pickle.load(open(at / "carried.pkl", "rb"))
    p.eye_centre = carried["eyes"][1][0]
    c = p.eyes.verts
    side = np.where(c[:, :1] > 0, 1, -1)
    middle = np.where(side > 0, carried["eyes"][1][0], carried["eyes"][-1][0])
    way = (c - middle) / np.maximum(np.linalg.norm(c - middle, axis=1, keepdims=True), 1e-9)
    a = np.degrees(np.arccos(np.clip(way[:, 2], -1, 1)))
    iris = np.array([int(look["eyeColor"][i : i + 2], 16) / 255 for i in (1, 3, 5)]) if "eyeColor" in look else np.array([0.35, 0.28, 0.2])
    p.eye_colour = np.where((a < 13)[:, None], 0.03, np.where((a < 29)[:, None], iris, (0.9, 0.88, 0.86)))
    looks = head.looks_of(parts, f, look, size, over=p)
    atlas_tex = looks["skin"].pictures["colour"]
    import paint

    atlas = paint.Atlas(parts[0].verts, parts[0].faces, parts[0].tex, size)
    if not more:
        who = json.loads((at / "subject.json").read_text())
        jobs = []
        for name, (_, _, says) in SIDES.items():
            im = p.render(atlas, atlas_tex, side_camera(name), 1024)
            Image.fromarray(im).save(at / f"{name}-render.png")
            jobs.append({"out": str(at / f"{name}.png"), "like": [str(at / f"{name}-render.png")], "size": [1024, 1024], "seed": 1,
                         "prompt": f"Turn this 3D render into a sharp high-resolution {who['photograph']} of the same {who['noun']}, {says}. Keep the exact outline, pose, size and position of every feature. {who['skin']} and even natural colour from face to neck, {who['scalp']}, no hair. Flat even studio light with no shadows, plain white background."})
        (at / "jobs.json").write_text(json.dumps(jobs, indent=1))
    Image.fromarray(np.concatenate([p.render(atlas, atlas_tex, c, 1000) for c in (p.front_camera(), side_camera("half-left"), side_camera("left"), side_camera("back"))], 1)).save(at / ("painted.png" if more else "painted-front.png"))
    if more:
        eyes = {s: (carried["eyes"][s][0], 1) for s in (1, -1)}
        space = object.__new__(fit.Map)
        space.c, space.w = carried["map"]
        space.eyes = []
        head.keep(str(at / "stored"), parts, looks, space, eyes, f, look, json.loads((at / "checks.json").read_text()), packed(carried))


def _keeps(v):
    try:
        pickle.dumps(v)
        return True
    except Exception:  # noqa: BLE001
        return False


def ease(face, brows, rounds=14):
    """Neighbours on open skin move alike in every shape: one point that lags behind shows as a pinch. Lips, lids and the mouth stay as checked."""
    import scipy.sparse as sp
    from face.maths import smoothstep
    from scipy.spatial import cKDTree

    v, what, n = face.verts, face.names(), len(face.verts)
    e = np.array(sorted({(min(q[i], q[i - 1]), max(q[i], q[i - 1])) for q in face.faces for i in range(len(q))}))
    w = 1 / np.maximum(np.linalg.norm(v[e[:, 0]] - v[e[:, 1]], axis=1), 0.3)
    A = sp.csr_matrix((np.r_[w, w], (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n))
    A = sp.diags(1 / np.maximum(np.asarray(A.sum(1)).ravel(), 1e-9)) @ A
    fixed = np.isin(what, ("lip", "lid", "mouth", "nostril"))
    free = smoothstep(0.3, 3.0, cKDTree(v[fixed]).query(v)[0]) * smoothstep(3, 9, cKDTree(brows).query(v)[0]) * ~fixed
    worst = {}
    for k, d in face.shapes.items():
        if np.abs(d).max() < 1e-6:
            continue
        new = d.copy()
        for _ in range(rounds):
            new += (A @ new - new) * free[:, None] * 0.7
        worst[k] = float(np.linalg.norm(new - d, axis=1).max())
        face.shapes[k] = new
    top = max(worst, key=worst.get)
    print(f"ease: shapes smoothed on open skin, most in {top} by {worst[top]:.2f} mm")


def parts_of(at):
    import copy
    import importlib

    out = []
    for q in pickle.load(open(at / "parts.pkl", "rb")):
        mod, name = q.pop("_class")
        o = object.__new__(getattr(importlib.import_module(mod), name))
        o.__dict__.update(q)
        out.append(copy.copy(o))
    ease(out[0], next(p for p in out if p.name == "brows").verts)
    return out


POSES = ({}, {"jawOpen": 1}, {"mouthSmileLeft": 1, "mouthSmileRight": 1}, {"eyeBlinkLeft": 1, "eyeBlinkRight": 1, "mouthPucker": 1})


def show(path, parts, poses=POSES, angles=(0, 35)):
    from face.maths import triangles

    rows = []
    for a in angles:
        cam, row = gl.camera(a, 0, np.array([0, -30, -50]), 1000, 19.0), []
        for pose in poses:
            v, t, base = [], [], 0
            for p in parts:
                if p.name in ("hair", "head hair"):
                    continue
                q = p.verts + sum((p.shapes[k] * x for k, x in pose.items() if k in p.shapes), np.zeros_like(p.verts))
                v.append(q), t.append(triangles(p.faces) + base)
                base += len(q)
            m = gl.Mesh(np.concatenate(v), np.concatenate(t))
            row.append(np.asarray(Image.fromarray(gl.clay(m.draw(cam, (1400, 1400)), cam)).resize((700, 700), Image.LANCZOS)))
            m.free()
        rows.append(np.concatenate(row, 1))
    Image.fromarray(np.concatenate(rows)).save(path)


if __name__ == "__main__":
    start, at = time.time(), Path(sys.argv[1])
    at.mkdir(parents=True, exist_ok=True)
    {"scan": scan, "fit": turn, "carry": carry, "paint": paint_}[sys.argv[2]](at, *sys.argv[3:])
    print(f"{sys.argv[2]}: {time.time() - start:.0f} s")
