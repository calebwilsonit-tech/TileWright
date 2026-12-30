"""What a description says a base body's skin has (asked.py), painted onto it. Its pictures cannot be relied on for that: four sides of a body are four
pictures, and never put a freckle in the same place. So it is laid out over the surface itself, the same on both sides of every seam: small things
scattered over it, scales and creases as cells between scattered points, and a scar where it was said to be. Millimetres, the body upright, looking along +z."""

import numpy as np
from scipy.spatial import cKDTree

from neck import smooth
from torso import noise

SPREAD = ("chest", "shoulder", "forearm", "belly", "back", "thigh", "arm", "side")  # where scars without a place are, one after the other
MAX_PLACED = 12  # cap total positioned marks per character so repeated prompts stay bounded


def scattered(v, tris, apart, seed):
    """Points all over a surface, no two much nearer to each other than `apart`."""
    rng = np.random.default_rng(seed)
    a, b, c = v[tris[:, 0]], v[tris[:, 1]], v[tris[:, 2]]
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
    n = int(3 * area.sum() / apart**2) + 8
    t = rng.choice(len(tris), n, p=area / area.sum())
    r, s = np.sqrt(rng.random(n)), rng.random(n)
    p = a[t] * (1 - r)[:, None] + b[t] * (r * (1 - s))[:, None] + c[t] * (r * s)[:, None]
    pairs = cKDTree(p).query_pairs(apart * 0.85, output_type="ndarray")  # i < j, and i comes first
    left = np.ones(n, bool)
    kept = np.zeros(n, bool)
    while left.any():
        both = pairs[left[pairs[:, 0]] & left[pairs[:, 1]]]
        first = left.copy()
        first[both[:, 1]] = False
        kept |= first
        left &= ~first
        left[pairs[first[pairs[:, 0]], 1]] = False
        left[pairs[first[pairs[:, 1]], 0]] = False
    return p[kept]


def region(p, bones, place, side=None):
    """How much each point belongs to a place of the body, 0..1."""
    from hands import segments

    if place == "body":
        return np.ones(len(p))
    s = {"left": 1, "right": -1}
    out = np.zeros(len(p))
    if place in ("shoulder", "arm", "forearm", "thigh", "knee", "shin", "calf"):
        for name, sign in s.items():
            if side not in (None, name):
                continue
            q = lambda n: np.array(bones[name + n], float)  # noqa: B023, E731
            ends = {"shoulder": ("UpperArm", "LowerArm"), "arm": ("UpperArm", "LowerArm"), "forearm": ("LowerArm", "Hand"), "thigh": ("UpperLeg", "LowerLeg")}.get(place, ("LowerLeg", "Foot"))
            d, t = segments(p, q(ends[0]), q(ends[1]))
            near = 1 - smooth(80, 110, d)
            if place == "arm":  # the whole of it
                d2, t2 = segments(p, q("LowerArm"), q("Hand"))
                near = np.maximum(near * (t > 0.02), 1 - smooth(60, 85, d2))
            elif place == "shoulder":
                near = 1 - smooth(80, 130, np.linalg.norm(p - q("UpperArm"), axis=1))
            elif place == "knee":
                near = 1 - smooth(60, 90, np.linalg.norm(p - q("LowerLeg"), axis=1))
            elif place in ("shin", "calf"):
                near = near * smooth(0, 15, (p[:, 2] - q("LowerLeg")[2]) * (1 if place == "shin" else -1))
            out = np.maximum(out, near)
        return out
    y = {k: float(bones[k][1]) for k in ("hips", "spine", "chest", "leftUpperArm")}
    wide, back = float(bones["leftUpperArm"][0] - bones["rightUpperArm"][0]) / 2, float(bones["chest"][2])
    trunk = 1 - smooth(wide * 0.9, wide * 1.1, np.abs(p[:, 0]))
    top = 1 - smooth(y["leftUpperArm"], y["leftUpperArm"] + 40, p[:, 1])
    low, ahead = {"chest": (y["chest"] - 20, 1), "back": (y["spine"] - 40, -1), "belly": (y["hips"], 1), "side": (y["spine"] - 20, 0)}.get(place, (y["hips"] - 20, 0))
    out = trunk * top * smooth(low - 20, low + 20, p[:, 1])
    if place == "belly":
        out *= 1 - smooth(y["chest"] - 20, y["chest"] + 20, p[:, 1])
    if place == "side":
        out *= smooth(0.45 * wide, 0.6 * wide, np.abs(p[:, 0]))
    if ahead:
        out *= smooth(-10, 20, (p[:, 2] - back) * ahead)
    return out if side is None else out * (p[:, 0] * s[side] > 0)


def spot(v, n, free, bones, place, side):
    """The corner in the middle of a place and what is up there: where a scar goes. Only on bare skin."""
    s = 1 if side == "left" else -1
    q = lambda k: np.array(bones[k], float)  # noqa: E731
    mid = lambda a, b, t: q(side + a) * (1 - t) + q(side + b) * t  # noqa: E731
    x, arm, chest, spine, hips = q(side + "UpperArm")[0], q("leftUpperArm")[1], q("chest")[1], q("spine")[1], q("hips")[1]
    at, out = {
        "chest": ((0.5 * x, chest + 0.55 * (arm - chest), 0), (0.2 * s, 0, 1)), "back": ((0.5 * x, chest + 0.4 * (arm - chest), 0), (0, 0, -1)),
        "belly": ((0.35 * x, spine + 0.35 * (chest - spine), 0), (0, 0, 1)), "side": ((x, spine + 0.7 * (chest - spine), q("chest")[2]), (s, 0, 0.3)),
        "shoulder": (q(side + "UpperArm") + (12 * s, -25, 0), (0.75 * s, 0.1, 0.7)), "arm": (mid("UpperArm", "LowerArm", 0.6), (0.6 * s, 0, 0.8)), "forearm": (mid("LowerArm", "Hand", 0.4), (0.6 * s, 0, 0.8)),
        "thigh": (mid("UpperLeg", "LowerLeg", 0.75), (0.3 * s, 0, 1)), "knee": (q(side + "LowerLeg"), (0, 0, 1)), "shin": (mid("LowerLeg", "Foot", 0.45), (0.3 * s, 0, 1)), "calf": (mid("LowerLeg", "Foot", 0.3), (0, 0, -1)),
    }[place]
    out = np.array(out, float) / np.linalg.norm(out)
    d = v - np.array(at, float)
    wrong = 400.0 * (n @ out < 0.55) + 2000 * (free < 0.9)
    if place in ("chest", "back", "belly", "side"):  # only where it is seen from there is known, not how far out the skin is
        wrong += 400 * (np.abs(v[:, 0]) > abs(x))
        d[:, 0 if place == "side" else 2] = 0
    i = int(np.argmin(np.linalg.norm(d, axis=1) + wrong))
    if free[i] < 0.9:
        return None
    out = n[i] / np.linalg.norm(n[i])
    right = np.cross((0, 1, 0), out)
    right /= max(np.linalg.norm(right), 1e-9)
    return v[i].copy(), np.stack([right, np.cross(out, right), out])


def scar(turn, long, wide, seed):
    """For neck.drawn_on: a healed cut, a little raised, paler in its middle and red along its edges."""

    def paint(q, d, c):
        u, w = q[:, 0] * np.cos(turn) + q[:, 1] * np.sin(turn), -q[:, 0] * np.sin(turn) + q[:, 1] * np.cos(turn)
        bend = long * 0.12 * np.sin(u / long * 1.9 + seed) + 0.9 * np.sin(u / 6.5 + 2 * seed) + 0.5 * np.sin(u / 2.7 + seed)
        w = w - bend
        thick = wide * np.sqrt(np.clip(1 - (u / long) ** 2, 0, 1)) * (0.85 + 0.3 * np.sin(u / 5.1 + 3 * seed)) + 1e-3
        on = np.abs(u) < long
        t = w / thick
        body, core, edge = on * np.exp(-(t**2)), on * np.exp(-((t / 0.45) ** 2)), on * np.exp(-(((np.abs(t) - 1.15) / 0.75) ** 2))
        c = c * np.exp(edge[:, None] * (-0.07, -0.33, -0.28) + core[:, None] * (0.16, 0.05, 0.05) + (body - core).clip(0)[:, None] * (-0.02, -0.22, -0.18))
        rise = body * 2 * t / thick * 0.6  # 0.6 mm high
        return c, rise[:, None] * np.array([-np.sin(turn), np.cos(turn)]), (0.8 * body)[:, None]

    return paint


def blot(size, dark, high, seed):
    """For neck.drawn_on: a birthmark or a mole."""

    def paint(q, d, c):
        a = np.arctan2(q[:, 1], q[:, 0])
        r = d / (size * (1 + 0.16 * np.sin(2 * a + seed) + 0.10 * np.sin(3 * a + 2 * seed) + 0.05 * np.sin(7 * a)))
        m = 1 - smooth(0.82, 1.1, r)
        return c * np.exp(m[:, None] * np.array(dark)), (high * 2 / size**2 * np.exp(-(r**2)))[:, None] * q, np.zeros((len(q), 1))

    return paint


class Skin:
    """Everything scattered over one surface. `marks`: as asked.py reads them, `bones`: where they start (None: a hand, all of it one place)."""

    def __init__(self, v, tris, marks, bones=None):
        v, tris = np.asarray(v, float), np.array(tris)
        self.marks, self.bones, self.points, rng = marks, bones, {}, np.random.default_rng(5)
        tree = lambda p: (cKDTree(p), p)  # noqa: E731
        much = lambda k: marks[k]["much"]  # noqa: E731
        for key, apart, seed in (("freckles", 3.6, 1), ("moles", 85.0, 2), ("wrinkles", 38.0, 3), ("leathery", 7.0, 4), ("scaly", 8.0, 6), ("warty", 17.0, 7), ("spotted", 36.0, 8)):
            if key not in marks or not (here := self.where(key, None)):
                continue
            p = scattered(v, tris, apart, seed)
            w, r = self.where(key, p), rng.random((len(p), 2))
            if key == "freckles":
                w = w * self.sunny(p) * smooth(-0.75, 0.5, noise(p, 60)) * (0.18 + 0.62 * much(key))
            elif key == "moles":
                w = w * 0.65 * much(key)
            elif key == "wrinkles":
                w = w * self.sunny(p) * smooth(0.45, 0.9, much(key)) * 0.6
            elif key == "warty":
                w = w * smooth(-0.6, 0.5, noise(p, 90)) * (0.3 + 0.7 * much(key))
            elif key == "spotted":
                w = w * (0.35 + 0.65 * much(key))
            else:
                w = np.ones(len(p))
            keep = r[:, 0] < w
            if keep.any() and here:
                self.points[key] = (*tree(p[keep]), r[keep, 1])

        self.nets = {}
        for key, sizes in (("wrinkles", ((12.0, 3.2), (4.5, 2.2))), ("leathery", ((26.0, 1.6),))):
            if key in marks and self.where(key, None):
                for i, (apart, long) in enumerate(sizes):
                    p = scattered(v, tris, apart / np.sqrt(long), 11 + i)
                    self.nets[key, i] = cKDTree(p * (1, long, 1)), long, apart

    def crease(self, key, i, p, thin):
        """A net of lines lying across, that come and go, 0..1: how skin folds that is too large for what is under it."""
        tree, long, apart = self.nets[key, i]
        bent = p + 0.22 * apart * np.stack([noise(p + o, 0.7 * apart) for o in (3, 31, 77)], 1)
        d = tree.query(bent * np.float32([1, long, 1]), k=2, workers=-1)[0]
        return np.exp(-(((d[:, 1] - d[:, 0]) / thin) ** 2)) * smooth(-0.45, 0.35, noise(p + 13, 1.5 * apart))

    def where(self, key, p):
        """How much a mark belongs at each point; without points, whether it is anywhere here at all."""
        at = [q for q in self.marks[key]["at"] if q[0] != "face"]
        if self.bones is None:
            at = [q for q in at if q[0] in ("body", "hand", "arm")]
            return bool(at) if p is None else np.ones(len(p))
        at = [q for q in at if q[0] != "hand"]
        if self.marks[key]["one"] or p is None:
            return bool(at) and not self.marks[key]["one"]
        return np.max([region(p, self.bones, *q) for q in at], 0)

    def sunny(self, p):
        """Where the sun gets: shoulders, arms and the upper chest and back more than belly and legs."""
        if self.bones is None:
            return np.full(len(p), 0.55)
        y = {k: float(self.bones[k][1]) for k in ("spine", "leftUpperArm")}
        arm = region(p, self.bones, "arm")
        return np.maximum(0.28 + 0.72 * smooth(y["spine"], y["leftUpperArm"] - 60, p[:, 1]), 0.85 * arm)

    def at(self, p):
        """(how high in mm, how much lighter or darker in red, green and blue as powers of e) at each point."""
        p = np.asarray(p, np.float32)
        high, tint = np.zeros(len(p), np.float32), np.zeros((len(p), 3), np.float32)
        marks, much = self.marks, lambda k: marks[k]["much"]

        def dots(key, near):
            """(what each point is of how far from which dot) of the nearest few."""
            tree, own, r = self.points[key]
            d, i = tree.query(p, k=min(near, len(own)), workers=-1)
            return d.reshape(len(p), -1), r[i].reshape(len(p), -1)

        def cells(key):
            d, r = dots(key, 2)
            return d[:, 0], (d[:, 1] - d[:, 0] if d.shape[1] > 1 else d[:, 0] + 9), r[:, 0]

        if "freckles" in self.points:
            d, r = dots("freckles", 3)
            size = (0.6 + 1.0 * r**3) * (1 + 0.35 * noise(p, 1.5))[:, None]  # none is a round dot
            m = (np.exp(-((d / size) ** 3)) * (0.2 + 0.8 * np.modf(r * 7.3)[0] ** 1.3)).max(1)
            tint += m[:, None] * np.float32([-0.32, -0.60, -0.74])
        if "moles" in self.points:
            d, r = dots("moles", 1)
            size = 1.1 + 1.5 * r[:, 0] ** 2
            m = 1 - smooth(0.75, 1.15, d[:, 0] / size)
            tint += m[:, None] * np.float32([-0.85, -1.15, -1.2])
            high += 0.35 * m
        if "wrinkles" in marks and self.where("wrinkles", None):
            w, k = self.where("wrinkles", p), much("wrinkles")
            deep = self.crease("wrinkles", 0, p, 2.2) * smooth(-0.5, 0.3, noise(p + 8, 80))
            high -= k * w * (0.20 * deep + 0.08 * self.crease("wrinkles", 1, p, 1.3))
            tint += (k * w * (0.05 * noise(p + 5, 24) - 0.13 * deep))[:, None] * np.float32([0.7, 1.1, 1.1])
            if "wrinkles" in self.points:  # the spots of age
                d, r = dots("wrinkles", 1)
                m = 1 - smooth(0.6, 1.15, d[:, 0] / (1.8 + 3.4 * r[:, 0] ** 2) + 0.22 * noise(p, 3))
                tint += m[:, None] * np.float32([-0.16, -0.30, -0.38])
        if "rough" in marks and self.where("rough", None):
            w = self.where("rough", p) * much("rough")
            high += w * (0.16 * noise(p, 2.4) + 0.12 * noise(p + 6, 5))
            tint += (w * 0.10 * noise(p + 2, 16))[:, None] * np.float32([0.5, 1.2, 1.2])
        if "leathery" in self.points:
            w = self.where("leathery", p) * much("leathery")
            near, edge, r = cells("leathery")
            crease, fold = np.exp(-((edge / 1.0) ** 2)), self.crease("leathery", 0, p, 2.6)
            high += w * (0.35 * (1 - crease) - 0.8 * fold)
            tint += (w * (-0.30 * crease - 0.26 * fold + 0.10 * noise(p, 42) + 0.05 * (r - 0.5)))[:, None]
        if "scaly" in self.points:
            w = self.where("scaly", p)
            near, edge, r = cells("scaly")
            rim = np.exp(-((edge / 1.3) ** 2))
            high += w * (0.9 * np.clip(1 - (near / 6.0) ** 2, 0, 1) - 0.35 * rim)
            tint += (w * (0.5 + 0.5 * much("scaly")) * (-0.62 * rim + 0.30 * (r - 0.5) + 0.12 * noise(p, 70)))[:, None]
        if "warty" in self.points:
            d, r = dots("warty", 2)
            size = 1.3 + 2.4 * r**1.6
            m = np.clip(1 - (d / size) ** 2, 0, 1)
            high += (m * size * 0.5).max(1)
            tint += (0.10 * m.max(1) - 0.28 * np.exp(-(((d / size - 1.1) / 0.25) ** 2)).max(1))[:, None]
        if "spotted" in self.points:
            d, r = dots("spotted", 2)
            m = (1 - smooth(0.8, 1.05, d / (5.5 + 9 * r) + 0.16 * noise(p, 7)[:, None])).max(1)
            tint += m[:, None] * np.float32([-0.75, -0.72, -0.68])
        if "mottled" in marks and self.where("mottled", None):
            n = noise(p, 40) + 0.55 * noise(p + 17, 16) + 0.25 * noise(p, 6)
            tint += (self.where("mottled", p) * much("mottled") * (0.10 - 0.55 * smooth(-0.05, 0.4, n)))[:, None]
        if "striped" in marks and self.where("striped", None):
            t = p[:, 1] / 74 + 0.55 * noise(p, 95) + 0.12 * noise(p, 24) + 0.35 * np.abs(p[:, 0]) / 100
            m = smooth(0.25, 0.5, np.sin(2 * np.pi * t))
            if self.bones is not None:  # a belly is plainer than a back
                m = m * (1 - 0.6 * np.maximum(region(p, self.bones, "belly"), region(p, self.bones, "chest")))
            tint += (self.where("striped", p) * (0.4 + 0.6 * much("striped")) * m)[:, None] * np.float32([-0.85, -0.82, -0.78])
        return high, tint

    def any(self):
        return any(k in self.points or k in ("wrinkles", "rough", "mottled", "striped") and self.where(k, None) for k in self.marks)


def painted(pics, v, faces, tex, skin, much):
    """What `skin` has, onto the pictures of a part. `much`: how much of it, dot by dot (a picture, or one number). Changes the pictures."""
    import cv2

    import hands
    import paint as pt

    whole = pics["colour"].shape[0]
    A = pt.Atlas(np.asarray(v, np.float32), faces, tex, whole)
    got = np.zeros((whole, whole, 4), np.float32)
    for j in range(0, whole, 256):
        m = A.mask[j : j + 256]
        if m.any():
            high, tint = skin.at(A.pos[j : j + 256][m])
            got[j : j + 256][m] = np.concatenate([high[:, None], tint], 1)
    got = pt.grow(got, A.mask, 8)
    room = np.pad(A.uv.reshape(-1, 3, 2) * whole, ((0, 0), (0, 0), (0, 1)))
    size = lambda q: np.linalg.norm(np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0]), axis=1).sum()  # noqa: E731
    dot = float(np.sqrt(size(A.verts[A.tris]) / size(room)))
    much = much if np.isscalar(much) else cv2.resize(np.asarray(much, np.float32), (whole, whole))[..., None]
    gy, gx = np.gradient(got[..., 0], dot)
    orig_colour = np.asarray(pics["colour"], np.float32)
    new_colour = pt.enc(np.clip(hands.lin(orig_colour) * np.exp(got[..., 1:] * much), 0, 1)).astype(np.float32)
    pics["colour"] = new_colour if np.isscalar(much) and much > 0 else np.where(much > 0, new_colour, orig_colour)
    normal = np.asarray(pics["normal"], np.float32).copy()
    normal[..., :2] -= 0.5 * np.clip(np.stack([gx, gy], 2), -0.9, 0.9) * much
    pics["normal"] = normal
    return dot


def placed(pics, body, marks, bones, bare, free):
    """Scars, and single moles and birthmarks that were given a place on the body. `bare`: optional full-resolution 0..1 skin mask; `free`: which corners are bare skin."""
    import paint as pt
    from face.maths import vertex_normals
    from neck import drawn_on

    n, done = vertex_normals(body.verts, np.array(body.faces)), []
    taken = pt.Atlas(body.verts, body.faces, body.tex, pics["colour"].shape[0]).mask
    for key in ("birthmark", "moles", "scars"):
        if len(done) >= MAX_PLACED:
            break
        if key not in marks or key == "moles" and not marks[key]["one"]:
            continue
        m, spots = marks[key], []
        for place, side in m["at"]:
            if place in ("face", "hand"):
                continue
            if place == "body":
                spots += [(p, "left" if i % 2 == 0 else "right") for i, p in enumerate(SPREAD[: {0.45: 3, 0.75: 5}.get(m["much"], 8)] if key == "scars" else ("shoulder",))]
            else:
                spots += [(place, side or "left")] + ([] if m["one"] or side else [(place, "right")])
        for i, (place, side) in enumerate(dict.fromkeys(spots)):
            if len(done) >= MAX_PLACED:
                break
            got = spot(body.verts, n, free, bones, place, side)
            if got is None:
                print(f"skin: no bare place for a {key} on the {side} {place}")
                continue
            turn = (0.65, -0.5, 1.1, -0.9, 0.35, 1.3, -0.2, 0.9)[i % 8] * (1 if side == "left" else -1)
            if key == "scars":
                long = (34, 27, 31, 24, 36, 29, 33, 22)[i % 8]
                drawn_on(pics, body, *got, long + 7, taken, scar(turn, long, 2.5, i + 1.0), mask=bare)
            else:
                size = 13.0 if key == "birthmark" else 2.6
                drawn_on(pics, body, *got, size * 1.6 + 2, taken, blot(size, (-0.28, -0.62, -0.66) if key == "birthmark" else (-0.85, -1.15, -1.2), 0.0 if key == "birthmark" else 0.6, i + 1.0), mask=bare)
            done.append(f"{key} {side} {place} at {got[0].round()}")
    if done:
        print("skin: " + "; ".join(done))
    return done
