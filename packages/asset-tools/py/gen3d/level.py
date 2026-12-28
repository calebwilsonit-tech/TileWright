"""Stands a generated thing on its own base: python level.py in.glb out.glb height-in-metres [standing]
`standing`: it stands right already (a figure); it is only sized and set on the floor.
A picture taken from above gives a leaning model. The flat it would rest on is found on its hull, and turned to the floor."""
import sys

import numpy as np
from scipy.spatial import ConvexHull

import raw


def turn_to(n, to):
    v, c = np.cross(n, to), float(n @ to)
    k = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + k + k @ k / (1 + c)


def part_walls(v, t, by=2.5e-4):
    """Both sides of a thin sheet lie in one place after the clean-up; each steps out by a hair, or whatever reads the surface finds either."""
    n = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    out = np.stack([np.bincount(t.ravel(), np.repeat(n[:, k], 3), len(v)) for k in range(3)], 1)
    normals = out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-20)
    return v + normals * by * float(np.linalg.norm(np.ptp(v, 0)))


def level(v, most=40.0):
    """Rotation that puts the model's base flat. The base is the widest resting place not further than `most` degrees from below."""
    p = v[:: max(1, len(v) // 200000)]
    h = ConvexHull(p)
    n, tri = h.equations[:, :3], p[h.simplices]
    area = np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1) / 2
    low = np.nonzero(n[:, 1] < -np.cos(np.radians(most)))[0]
    if not len(low):
        return np.eye(3), 0.0
    # every hull face votes for the ones that look nearly the same way
    # Count votes in blocks so a rounded base cannot allocate a quadratic matrix.
    candidates = n[low]
    threshold = np.cos(np.radians(7))
    votes = np.concatenate([(candidates[i:i+128] @ candidates.T > threshold) @ area[low] for i in range(0, len(low), 128)])
    best = candidates @ candidates[np.argmax(votes)] > threshold
    m = (n[low[best]] * area[low[best], None]).sum(0)
    m /= np.linalg.norm(m)
    return turn_to(m, np.array([0, -1.0, 0])), float(np.degrees(np.arccos(np.clip(-m[1], -1, 1))))


if __name__ == "__main__":
    v, t, c = raw.load(sys.argv[1], True)
    v = part_walls(v, t)
    R, by = level(v) if "standing" not in sys.argv else (np.eye(3), 0.0)
    v = v @ R.T
    if len(sys.argv) > 3:
        v = v * float(sys.argv[3]) / np.ptp(v[:, 1])
    lo, hi = v.min(0), v.max(0)
    v = v - np.array([(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2])
    raw.save(sys.argv[2], v, t, c)
    print(f"level: turned by {by:.1f} degrees, {np.ptp(v, 0).round(2)} m")
