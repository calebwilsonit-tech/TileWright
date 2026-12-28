# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender (bpy is GPL), as a separate program from the engine. For model scripts: `import tw_dirt`.
"""
Where dirt lands on a model: a seeded mask the engine blends dust and mud over, by one "how dirty" value per object.

The mask is one picture per material, in the material's own UVs:
  red    how much dust settles there
  green  how readily mud clots there (the engine shows mud where green is high enough for how dirty the object is)
  blue   the tone and height of the clots
The model stays clean: the mask is only extra data in the GLB (`material.extras.tilewrightDirt`). See docs/dirt.md.

In a model script:

    import tw_dirt
    masks = tw_dirt.bake(objects, seed=7, wheels=[(1.3, 0.33, 0.33), (-1.25, 0.33, 0.33)])
    # the model the run makes gets them by itself; for a GLB the script writes itself (a lower level of detail):
    tw_dirt.embed(os.path.join(TW_OUT_DIR, "car-lod1.glb"), masks)

The same seed gives the same splashes; another seed gives another car's. A script that already knows where its texels
are on the model can call `mask()` or `wheel_mask()` itself and pass the pictures (from `picture()`) to `embed()`.

The vehicle's frame, everywhere here: x forward, y to the side, z up, in metres.
"""

import json
import math
import re
import struct
import zlib

import numpy as np

# masks for the model the run exports after the script has finished (see tw_model.py)
PENDING = {}


def attach(masks):
    """Give these masks (by material name) to the model the run exports."""
    PENDING.update(masks)


def smooth(a, b, x):
    """Smooth step from 0 at a to 1 at b (a may be the larger)."""
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Noise:
    """Value noise that a seed decides."""

    def __init__(self, seed):
        rng = np.random.default_rng(seed)
        self.table = rng.random(65536).astype(np.float32)
        self.shift = rng.uniform(0, 64, 3)

    def __call__(self, p):
        p = p + self.shift
        i = np.floor(p).astype(np.int64)
        f = (p - i).astype(np.float32)
        f = f * f * (3 - 2 * f)
        out = np.zeros(len(p), np.float32)
        for dx in (0, 1):
            for dy in (0, 1):
                for dz in (0, 1):
                    h = (((i[:, 0] + dx) * 73856093) ^ ((i[:, 1] + dy) * 19349663) ^ ((i[:, 2] + dz) * 83492791)) & 0xFFFF
                    out += self.table[h] * (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
        return out

    def fbm(self, p, octaves=4):
        out, total, amp = np.zeros(len(p), np.float32), 0.0, 1.0
        for k in range(octaves):
            out += self(p * (2**k) + 17.3 * k) * amp
            total += amp
            amp *= 0.55
        return out / total


def mask(P, N, *, seed=1, wheels=(), lo=None, hi=None, protect=None):
    """
    The mask of points on a vehicle's body: (n, 3) values from 0 to 1.

    P, N     (n, 3) positions and normals in the vehicle's frame.
    wheels   (forward, centre height, radius[, arch radius]) of each axle: spray behind them and dirt round the arches.
    lo, hi   the corners of the whole model (default: of P). Heights and widths are judged against them.
    protect  (n,) 1 where the paint should stay readable (lettering, a freshly wiped pane).
    """
    noise = Noise(seed)
    lo = P.min(0) if lo is None else np.asarray(lo, np.float32)
    hi = P.max(0) if hi is None else np.asarray(hi, np.float32)
    tall = max(float(hi[2] - lo[2]), 0.1)
    half = max(float(max(abs(lo[1]), abs(hi[1]))), 0.1)
    x, y = P[:, 0], P[:, 1]
    h = P[:, 2] - lo[2]
    flank = smooth(0.63 * half, 0.85 * half, np.abs(y))
    spray, arch = np.zeros(len(P), np.float32), np.zeros(len(P), np.float32)
    for wheel in wheels:
        forward, centre, radius = wheel[:3]
        around = wheel[3] if len(wheel) > 3 else radius * 1.23
        back = (forward - radius * 1.1) - x
        spray += smooth(-0.06, 0.12, back) * np.exp(-np.maximum(back, 0) / 0.55) * smooth(0.6 * tall, 0.24 * tall, h) * flank
        ring = np.hypot(x - forward, P[:, 2] - centre) - around
        arch += smooth(0.16, 0.02, ring) * smooth(-0.06, -0.01, ring) * flank
    tail = smooth(lo[0] + 0.24, lo[0] + 0.02, x) * smooth(0.77 * tall, 0.31 * tall, h)
    low = smooth(0.57 * tall, 0.15 * tall, h)

    n1 = noise.fbm(P * 3.4)
    fine = noise.fbm(P * 13.0, 3)
    streak = noise.fbm(P * np.array([2.0, 11.0, 17.0]), 3)
    dust = low**1.5 * smooth(0.18, 0.85, n1) * 0.95
    dust += spray * smooth(0.25, 0.75, streak) * 0.9 + arch * (0.15 + fine * 0.6) + tail * (0.12 + n1 * 0.62 + fine * 0.2)
    dust += 0.14 * smooth(0.55, 0.95, N[:, 2]) * smooth(0.35, 0.75, n1)  # settled on the flat tops
    dust += 0.55 * smooth(-0.3, -0.8, N[:, 2]) * smooth(0.6 * tall, 0.35 * tall, h)  # underneath
    dust += 0.11 + 0.2 * n1 + 0.05 * fine  # a film over everything, for a filthy vehicle

    # mud: thickest where the wheels throw it, always ragged (clumps and grain), with drops beyond its edges. Smooth round
    # patches look like stickers, so nothing here is one size of noise on its own.
    where = np.clip(smooth(0.42 * tall, 0.17 * tall, h) * 0.75 + spray * 0.85 + arch * 0.65 + tail * 0.45, 0, 1)
    clumps = noise.fbm(P * np.array([7.0, 11.0, 11.0]), 3)
    grain = noise.fbm(P * 38.0, 3)
    mud = where * (0.2 + 0.8 * smooth(0.3, 0.72, 0.5 * clumps + 0.5 * grain))
    reach = np.clip(spray + arch * 0.8 + low * 0.7 + tail * 0.5, 0, 1) * smooth(0.75 * tall, 0.45 * tall, h)
    drops = smooth(0.7, 0.8, noise(P * 55.0)) * smooth(0.35, 0.65, noise(P * 6.0))
    mud = np.maximum(mud, drops * reach * 0.9)
    mud = np.maximum(mud, 0.5 * smooth(0.76, 0.86, noise(P * 34.0)) * smooth(0.5, 0.75, noise(P * 4.0)) * smooth(0.9 * tall, 0.45 * tall, h))  # flecks

    if protect is not None:
        dust *= 1 - 0.72 * protect
        mud *= 1 - 0.85 * protect
    tone = noise(P * 55.0) * 0.6 + noise.fbm(P * 7.0, 3) * 0.4
    return np.stack([np.clip(dust, 0, 1), np.clip(mud, 0, 1), np.clip(tone, 0, 1)], 1).astype(np.float32)


def wheel_mask(P, radius, *, seed=1, protect=None):
    """The mask of points on a wheel, about its own centre (x and z in the plane it turns in): the same all the way round."""
    noise = Noise(seed + 101)
    r = np.hypot(P[:, 0], P[:, 2])
    n1, fine = noise.fbm(P * 14.0, 3), noise(P * 160.0)
    dust = smooth(0.55 * radius, 0.92 * radius, r) * (0.3 + 0.6 * smooth(0.3, 0.75, n1))
    dust += 0.22 * smooth(0.45, 0.8, n1) + 0.12 * smooth(0.55, 0.85, fine) + 0.08
    mud = smooth(0.82 * radius, radius, r) * (0.3 + 0.7 * smooth(0.42, 0.75, noise.fbm(P * 30.0, 3)))
    mud = np.maximum(mud, 0.6 * smooth(0.3 * radius, radius, r) * smooth(0.68, 0.8, noise(P * 55.0)))
    if protect is not None:
        dust *= 1 - 0.75 * protect
        mud *= 1 - 0.85 * protect
    tone = noise(P * 55.0) * 0.6 + noise.fbm(P * 7.0, 3) * 0.4
    return np.stack([np.clip(dust, 0, 1), np.clip(mud, 0, 1), np.clip(tone, 0, 1)], 1).astype(np.float32)


# ---------------------------------------------------------------- pictures


def picture(values):
    """A (height, width, 3) array of 0 to 1, rows as Blender keeps them (row 0 is v = 0), as the bytes of a PNG."""
    h, w = values.shape[:2]
    # 64 levels are plenty for a mask, and compress far better than 256
    rgb = (np.round(np.clip(values[::-1, :, :3], 0, 1) * 63) * 255 / 63).round().astype(np.uint8)
    rows = np.empty((h, 1 + w * 3), np.uint8)
    rows[:, 0] = 1  # each byte as its difference from the pixel to the left
    flat = rgb.reshape(h, w * 3)
    rows[:, 1:4] = flat[:, :3]
    rows[:, 4:] = flat[:, 3:] - flat[:, :-3]

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows.tobytes(), 9)) + chunk(b"IEND", b"")


def embed(path, masks):
    """
    Add masks to a GLB file, in place. `masks` maps material names to PNG bytes (see `picture`); materials that share
    the same bytes share one picture. A name matches its copies too ("paint" matches "paint.001"). Returns how many
    materials were given a mask.
    """
    with open(path, "rb") as f:
        data = f.read()
    magic, _, _ = struct.unpack_from("<III", data, 0)
    if magic != 0x46546C67:
        raise ValueError(f"{path} is not a GLB file")
    size = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + size])
    at = 20 + size
    binary = bytearray(data[at + 8 : at + 8 + struct.unpack_from("<I", data, at)[0]]) if at < len(data) else bytearray()

    made, count = {}, 0
    for material in gltf.get("materials", []):
        name = material.get("name", "")
        png = masks.get(name, masks.get(re.sub(r"\.\d{3}$", "", name)))
        if png is None:
            continue
        if png not in made:
            binary += b"\0" * (-len(binary) % 4)
            gltf.setdefault("bufferViews", []).append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(png)})
            binary += png
            gltf.setdefault("images", []).append({"bufferView": len(gltf["bufferViews"]) - 1, "mimeType": "image/png", "name": f"dirt_{name}"})
            gltf.setdefault("textures", []).append({"source": len(gltf["images"]) - 1})
            made[png] = len(gltf["textures"]) - 1
        material.setdefault("extras", {})["tilewrightDirt"] = {"version": 1, "mask": made[png]}
        count += 1

    binary += b"\0" * (-len(binary) % 4)
    gltf.setdefault("buffers", [{}])[0]["byteLength"] = len(binary)
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    out = struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(binary))
    out += struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(binary), 0x004E4942) + bytes(binary)
    with open(path, "wb") as f:
        f.write(out)
    return count


# ---------------------------------------------------------------- from Blender objects


def raster(uv, size):
    """
    Which triangle covers each texel centre, and where in that triangle it is. `uv` is in texels. A picture repeats, so
    coordinates outside it (tiled or shifted UVs) land on the texels they wrap round to.
    """
    ids = np.full((size, size), -1, np.int32)
    bary = np.zeros((size, size, 2), np.float32)
    for t, (a, b, c) in enumerate(uv):
        d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(d) < 1e-9:
            continue
        x0, x1 = int(math.floor(min(a[0], b[0], c[0]) - 0.5)), int(math.ceil(max(a[0], b[0], c[0]) - 0.5))
        y0, y1 = int(math.floor(min(a[1], b[1], c[1]) - 0.5)), int(math.ceil(max(a[1], b[1], c[1]) - 0.5))
        # one repeat of the picture at a time; a triangle tiled many times over has covered it after the first few
        for ty in range(y0 // size, min(y1 // size, y0 // size + 3) + 1):
            for tx in range(x0 // size, min(x1 // size, x0 // size + 3) + 1):
                left, right = max(x0, tx * size), min(x1, tx * size + size - 1)
                low, high = max(y0, ty * size), min(y1, ty * size + size - 1)
                if right < left or high < low:
                    continue
                gx, gy = np.meshgrid(np.arange(left, right + 1) + 0.5, np.arange(low, high + 1) + 0.5)
                w1 = ((gx - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (gy - a[1])) / d
                w2 = ((b[0] - a[0]) * (gy - a[1]) - (gx - a[0]) * (b[1] - a[1])) / d
                hit = (w1 >= -0.02) & (w2 >= -0.02) & (w1 + w2 <= 1.02)
                yy, xx = np.nonzero(hit)
                ids[yy + low - ty * size, xx + left - tx * size] = t
                bary[yy + low - ty * size, xx + left - tx * size, 0] = w1[hit]
                bary[yy + low - ty * size, xx + left - tx * size, 1] = w2[hit]
    return ids, bary


def dilate(img, filled, steps=8):
    """Grow the painted islands into the gaps, so mip maps don't pull in the background."""
    for _ in range(steps):
        for axis, shift in ((0, 1), (0, -1), (1, 1), (1, -1)):
            grown = np.roll(filled, shift, axis) & ~filled
            ys, xs = np.nonzero(grown)
            if axis == 0:
                img[ys, xs] = img[(ys - shift) % img.shape[0], xs]
            else:
                img[ys, xs] = img[ys, (xs - shift) % img.shape[1]]
            filled |= grown


def bake(objects, *, seed=1, wheels=(), size=1024, forward=(0, -1, 0), is_wheel=lambda obj: obj.name.lower().startswith("wheel")):
    """
    Masks for Blender mesh objects, by material name. They are attached to the model the run exports, and returned
    for `embed`ding into other GLBs. Every material needs UVs that don't overlap
    (an unwrapped atlas); an object without a UV map is unwrapped here. Objects `is_wheel` picks are treated as
    turning wheels about their own origin. `forward` is the model's front in Blender (a model facing +Z in the engine
    faces -Y here).
    """
    import bpy
    from mathutils import Vector

    f = Vector(forward).normalized()
    side = Vector((0, 0, 1)).cross(f)
    frame = np.array([tuple(f), tuple(side), (0, 0, 1)], np.float32)
    meshes = [o for o in objects if o.type == "MESH" and len(o.data.polygons)]
    bpy.context.view_layer.update()
    seen, tris = set(), {}
    lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
    for obj in meshes:
        mesh = obj.data
        world = np.array(obj.matrix_world, np.float32)
        verts = np.array([tuple(v.co) for v in mesh.vertices], np.float32)
        placed = (verts @ world[:3, :3].T + world[:3, 3]) @ frame.T
        lo, hi = np.minimum(lo, placed.min(0)), np.maximum(hi, placed.max(0))
        if mesh.name in seen:
            continue  # wheels that share a mesh share its mask
        seen.add(mesh.name)
        if not mesh.uv_layers:
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.003)
            bpy.ops.object.mode_set(mode="OBJECT")
        uvs = mesh.uv_layers.active.uv
        wheel = bool(is_wheel(obj))
        points = (verts @ world[:3, :3].T) @ frame.T if wheel else placed  # a wheel's about its own centre
        turn = np.linalg.inv(world[:3, :3])
        mesh.calc_loop_triangles()
        normals = np.array([tuple(n.vector) for n in mesh.corner_normals], np.float32) @ turn @ frame.T
        normals /= np.maximum(np.linalg.norm(normals, axis=1), 1e-9)[:, None]
        for t in mesh.loop_triangles:
            material = obj.material_slots[t.material_index].material if obj.material_slots else None
            if material is None:
                continue
            tris.setdefault((material.name, wheel), []).append(([tuple(uvs[i].vector) for i in t.loops], points[list(t.vertices)], normals[list(t.loops)]))

    by_name = {}
    for (name, wheel), list_ in tris.items():
        by_name.setdefault(name, []).append((wheel, list_))
    masks = {}
    for name, groups in by_name.items():
        # one picture for each material, whatever wears it: the wheels and the body may share one
        out, filled = np.zeros((size, size, 3), np.float32), np.zeros((size, size), bool)
        for wheel, list_ in groups:
            uv = np.array([a for a, _, _ in list_], np.float64) * size
            p = np.array([b for _, b, _ in list_], np.float32)
            n = np.array([c for _, _, c in list_], np.float32)
            ids, bary = raster(uv, size)
            where = ids >= 0
            if not where.any():
                continue
            t = ids[where]
            w1, w2 = bary[where, 0][:, None], bary[where, 1][:, None]
            P = p[t, 0] * (1 - w1 - w2) + p[t, 1] * w1 + p[t, 2] * w2
            if wheel:
                radius = float(np.hypot(p[..., 0], p[..., 2]).max())
                out[where] = wheel_mask(P, radius, seed=seed)
            else:
                N = n[t, 0] * (1 - w1 - w2) + n[t, 1] * w1 + n[t, 2] * w2
                out[where] = mask(P, N, seed=seed, wheels=wheels, lo=lo, hi=hi)
            filled |= where
        if filled.any():
            dilate(out, filled)
            masks[name] = picture(out)
    attach(masks)
    return masks
