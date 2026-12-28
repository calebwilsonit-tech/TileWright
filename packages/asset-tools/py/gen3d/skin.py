"""The clean outside of a messy generated mesh: seen from many sides, and all that was seen fused into evenly spread points that know which
way is out. Inner layers, flipped triangles and holes behind the surface never get in."""

import math

import numpy as np

import gl


def outside(mesh, centre, reach, step, views=70, size=1400, low=-0.75):
    """`mesh`: gl.Mesh; everything within `reach` of `centre`. `step`: how far apart the points end up. Returns points, normals, colours."""
    i = np.arange(views) + 0.5
    up, turn = 1 - (1 - low) * i / views, math.pi * (1 + 5**0.5) * i
    P, N, C, W = [], [], [], []
    for u, a in zip(up, turn):
        cam = gl.camera(math.degrees(a) % 360, math.degrees(math.asin(np.clip(u, -0.999, 0.999))), np.asarray(centre, float), reach / math.sin(math.radians(6)), 12.0)
        b = mesh.draw(cam, (size, size))
        p, m = b["pos"].astype(np.float64), b["mask"]
        dx, dy = np.zeros_like(p), np.zeros_like(p)
        dx[:, 1:-1], dy[1:-1] = p[:, 2:] - p[:, :-2], p[:-2] - p[2:]
        ok = m.copy()
        ok[:, 1:-1] &= m[:, 2:] & m[:, :-2]
        ok[1:-1] &= m[2:] & m[:-2]
        ok[[0, -1]] = ok[:, [0, -1]] = False
        pixel = 2 * reach / size
        ok &= (np.linalg.norm(dx, axis=2) < 9 * pixel) & (np.linalg.norm(dy, axis=2) < 9 * pixel)
        n = np.cross(dx[ok], dy[ok])
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-20)
        look = cam["eye"] - p[ok]
        look /= np.linalg.norm(look, axis=1, keepdims=True)
        face = (n * look).sum(1)
        good = face > 0.3
        P.append(p[ok][good].astype("f4")), N.append(n[good].astype("f4")), C.append(b["col"][ok][good]), W.append((face[good] ** 2).astype("f4"))
    P, N, C, W = np.concatenate(P), np.concatenate(N), np.concatenate(C), np.concatenate(W)
    key = np.floor((P - P.min(0)) / step).astype(np.int64)
    way = np.abs(N).argmax(1) * 2 + (N[np.arange(len(N)), np.abs(N).argmax(1)] > 0)  # both sides of an ear stay two surfaces
    size_ = key.max(0) + 1
    code = ((key[:, 0] * size_[1] + key[:, 1]) * size_[2] + key[:, 2]) * 6 + way
    _, back, count = np.unique(code, return_inverse=True, return_counts=True)
    total = np.bincount(back, W)
    mean = lambda a: np.stack([np.bincount(back, a[:, k] * W) for k in range(3)], 1) / total[:, None]  # noqa: E731
    p, n, c = mean(P), mean(N), mean(C)
    keep = count >= 3  # a speck seen once is noise
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    return p[keep], n[keep], c[keep]


def seen_only(v, t, views=60, size=2200, slack=1.2, rings=8, low=-0.9, solid=None):
    """The triangles that can be seen from somewhere outside (and a little way round every corner): hidden second layers would poke through
    once the mesh is thinned. `solid`: (corners, triangles) of what it sits on, which nobody can look through. Returns which triangles stay."""
    lo, hi = v.min(0), v.max(0)
    centre, reach = (lo + hi) / 2, np.linalg.norm(hi - lo) / 2
    m = gl.Mesh(v, t)
    block = gl.Mesh(*solid) if solid else None
    N = gl.normals(v, t)
    seen = np.zeros(len(v), bool)
    i = np.arange(views) + 0.5
    for u, a in zip(1 - (1 - low) * i / views, math.pi * (1 + 5**0.5) * i):
        cam = gl.camera(math.degrees(a) % 360, math.degrees(math.asin(np.clip(u, -0.999, 0.999))), centre, reach / math.sin(math.radians(6)), 12.0)
        b = m.draw(cam, (size, size))
        _, dz = gl.project(b["pos"].reshape(-1, 3), cam, (size, size))
        depth = np.where(b["mask"], dz.reshape(size, size), 1e9)
        if block:
            q = block.draw(cam, (size, size))
            _, dz = gl.project(q["pos"].reshape(-1, 3), cam, (size, size))
            depth = np.minimum(depth, np.where(q["mask"], dz.reshape(size, size), 1e9))
        todo = np.nonzero(~seen)[0]
        todo = todo[(N[todo] * (cam["eye"] - v[todo])).sum(1) > 0] if solid else todo
        xy, far = gl.project(v[todo], cam, (size, size))
        x, y = np.clip(xy[:, 0].astype(int), 0, size - 1), np.clip(xy[:, 1].astype(int), 0, size - 1)
        seen[todo[far < depth[y, x] + slack]] = True
    for _ in range(rings):
        near = seen[t].any(1)
        seen[t[near].ravel()] = True
    return seen[t].any(1)
