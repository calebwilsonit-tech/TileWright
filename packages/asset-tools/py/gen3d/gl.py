"""A small off-screen renderer (OpenGL through moderngl): where every pixel is on a mesh, and what it looks like. Millisecond renders, so a
fit can look at its work as often as it likes. Y up, the camera looks along -Z of its own frame."""

import math

import numpy as np

_ctx = None


def ctx():
    global _ctx
    if _ctx is None:
        import moderngl

        _ctx = moderngl.create_context(standalone=True, backend="egl")
        _ctx.enable(moderngl.DEPTH_TEST)
    return _ctx


VERT = """#version 330
uniform mat4 view; uniform mat4 proj; uniform bool flat_uv;
in vec3 p; in vec3 n; in vec2 t; in vec3 c;
out vec3 wp; out vec3 wn; out vec2 uv; out vec3 col;
void main(){ wp=p; wn=n; uv=t; col=c; gl_Position = flat_uv ? vec4(t*2.0-1.0, 0.0, 1.0) : proj*view*vec4(p,1.0); }"""
FRAG = """#version 330
in vec3 wp; in vec3 wn; in vec2 uv; in vec3 col;
layout(location=0) out vec4 o_pos; layout(location=1) out vec4 o_nrm; layout(location=2) out vec4 o_uv; layout(location=3) out vec4 o_col;
void main(){ o_pos=vec4(wp,1.0); o_nrm=vec4(normalize(wn),1.0); o_uv=vec4(uv, gl_FrontFacing?1.0:0.0, 1.0); o_col=vec4(col,1.0); }"""


def camera(angle=0.0, up=0.0, centre=(0, 0, 0), distance=1000.0, fov=20.0, aspect=1.0):
    """`angle`: degrees round towards the model's left (+X); `up`: degrees above. Returns view, projection and where the eye is."""
    a, b = math.radians(angle), math.radians(up)
    d = np.array([math.sin(a) * math.cos(b), math.sin(b), math.cos(a) * math.cos(b)])
    eye = np.asarray(centre, float) + d * distance
    z = d
    x = np.cross((0, 1, 0), z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    view = np.eye(4)
    view[:3, :3] = np.stack([x, y, z])
    view[:3, 3] = -view[:3, :3] @ eye
    near, far = distance * 0.2, distance * 3
    f = 1 / math.tan(math.radians(fov) / 2)
    proj = np.array([[f / aspect, 0, 0, 0], [0, f, 0, 0], [0, 0, (far + near) / (near - far), 2 * far * near / (near - far)], [0, 0, -1, 0]])
    return {"view": view, "proj": proj, "eye": eye}


def normals(v, t):
    n = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    out = np.stack([np.bincount(t.ravel(), np.repeat(n[:, k], 3), len(v)) for k in range(3)], 1)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-20)


class Mesh:
    def __init__(self, verts, tris, norm=None, uv=None, colour=None):
        """`uv` and `colour` may be per corner (3 * triangles rows) or per vertex."""
        self.tris = np.asarray(tris, np.int64)
        v = np.asarray(verts, float)
        self.norm = normals(v, self.tris) if norm is None else norm
        i = self.tris.ravel()
        pick = lambda a, k: np.zeros((len(i), k), "f4") if a is None else np.asarray(a, "f4")[i] if len(a) == len(v) else np.asarray(a, "f4")  # noqa: E731
        data = np.concatenate([v[i].astype("f4"), self.norm[i].astype("f4"), pick(uv, 2), pick(colour, 3)], 1).astype("f4")
        c = ctx()
        self.prog = c.program(vertex_shader=VERT, fragment_shader=FRAG)
        self.buf = c.buffer(data.tobytes())
        self.vao = c.vertex_array(self.prog, [(self.buf, "3f 3f 2f 3f", "p", "n", "t", "c")])

    def draw(self, cam=None, size=(1024, 1024), cull=False, behind=False):
        """`behind`: the furthest surface instead of the nearest. {pos, nrm, uv, front, col, mask}, row 0 at the top (in texture space, `cam=None`, row 0 is v = 0)."""
        import moderngl

        w, h = size
        c = ctx()
        tex = [c.texture((w, h), 4, dtype="f4") for _ in range(4)]
        fbo = c.framebuffer(tex, c.depth_renderbuffer((w, h)))
        fbo.use()
        fbo.clear(depth=0.0 if behind else 1.0)
        c.depth_func = ">" if behind else "<"
        self.prog["flat_uv"].value = cam is None
        if cam is not None:
            self.prog["view"].write(cam["view"].T.astype("f4").tobytes())
            self.prog["proj"].write(cam["proj"].T.astype("f4").tobytes())
        c.enable(moderngl.CULL_FACE) if cull else c.disable(moderngl.CULL_FACE)
        self.vao.render()
        out = [np.frombuffer(t.read(), "f4").reshape(h, w, 4) for t in tex]
        for t in tex:
            t.release()
        fbo.release()
        if cam is not None:
            out = [a[::-1] for a in out]
        pos, nrm, uv, col = out
        return {"pos": pos[..., :3].copy(), "nrm": nrm[..., :3].copy(), "uv": uv[..., :2].copy(), "front": uv[..., 2] > 0.5, "col": col[..., :3].copy(), "mask": pos[..., 3] > 0.5}

    def free(self):
        self.vao.release(), self.buf.release(), self.prog.release()


def project(points, cam, size):
    """Pixels (x, y from the top left) and depth in front of the camera."""
    w, h = size
    p = np.asarray(points, float) @ cam["view"][:3, :3].T + cam["view"][:3, 3]
    q = p @ cam["proj"][:3, :3].T + cam["proj"][:3, 3]
    q = q[:, :2] / -p[:, 2:3]
    return np.stack([(q[:, 0] + 1) / 2 * w, (1 - q[:, 1]) / 2 * h], 1), -p[:, 2]


def sky(verts, tris, points, normals, reach, ways=160, size=640):
    """How open each point is, 0..1: the share of the sky over it with nothing nearer than `reach` in the way. Seen from `ways` directions."""
    i = np.arange(ways) + 0.5
    up, turn = 1 - 2 * i / ways, math.pi * (1 + 5**0.5) * i
    r = np.sqrt(1 - up * up)
    m, fr = Mesh(verts, tris), frame(np.asarray(verts, float), 4.0, 1.02)
    seen, total = np.zeros(len(points)), np.zeros(len(points))
    p = np.asarray(points, float) + normals * reach * 0.012
    for d in np.stack([r * np.cos(turn), up * 0.9999, r * np.sin(turn)], 1):
        cam = camera(math.degrees(math.atan2(d[0], d[2])), math.degrees(math.asin(d[1])), **fr)
        depth = m.draw(cam, (size, size))
        _, z = project(depth["pos"].reshape(-1, 3), cam, (size, size))
        z = np.where(depth["mask"], z.reshape(size, size), 1e12)
        xy, far = project(p, cam, (size, size))
        x, y = np.clip(xy.astype(int), 0, size - 1).T
        gap = far - z[y, x]  # how much nearer the thing in the way is
        w = np.clip(normals @ d, 0, None)
        slack = 1.5 * np.ptp(verts, 0).max() / size
        shut = np.where(gap > slack, np.clip(1 - gap / reach, 0, 1), 0)
        seen += w * (1 - shut)
        total += w
    m.free()
    return seen / np.maximum(total, 1e-9)


def clay(b, cam, colour=(0.62, 0.6, 0.58), back=(0.93, 0.93, 0.93), key=(-0.45, 0.6, 0.7), eye_light=0.35):
    """A studio-lit look at plain clay, 8-bit."""
    n = b["nrm"] * np.where((b["nrm"] * (cam["eye"] - b["pos"])).sum(-1, keepdims=True) < 0, -1, 1)
    r = cam["view"][:3, :3].T
    way = lambda d: (r @ (np.array(d) / np.linalg.norm(d)))  # noqa: E731
    k = np.clip(n @ way(key), 0, 1) * 0.75 + np.clip(n @ way((0.8, 0.1, 0.5)), 0, 1) * 0.25 + np.clip(n @ way((0, 0, 1)), 0, 1) * eye_light + 0.12
    c = np.clip(np.asarray(colour) * k[..., None], 0, 1) ** (1 / 2.2)
    c = np.where(b["mask"][..., None], c, np.asarray(back))
    return (np.clip(c, 0, 1) * 255).astype(np.uint8)


def frame(verts, fov=20.0, room=1.12):
    lo, hi = verts.min(0), verts.max(0)
    c = (lo + hi) / 2
    return {"centre": c, "distance": float(np.linalg.norm(hi - lo) / 2 * room / math.sin(math.radians(fov) / 2)), "fov": fov}


def sheet(path, verts, tris, angles=((0, 0), (40, 5), (90, 0), (180, 0)), size=640, norm=None):
    """A strip of clay views, to look at."""
    from PIL import Image

    m = Mesh(verts, tris, norm)
    fr = frame(np.asarray(verts, float))
    cams = [camera(a, u, **fr) for a, u in angles]
    Image.fromarray(np.concatenate([clay(m.draw(c, (size, size)), c) for c in cams], 1)).save(path)
    m.free()


if __name__ == "__main__":
    import sys

    import trimesh

    m = trimesh.load(sys.argv[1], process=False, force="mesh")
    sheet(sys.argv[2], np.asarray(m.vertices), np.asarray(m.faces))
