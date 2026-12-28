"""One clean closed surface out of a generated shell with holes, inner layers and flipped triangles.  python solid.py in.glb out.glb [cells across] [plug]"""
import shutil
import sys

from comfy import Comfy, Graph


def solid(src, out, cells):
    with Comfy() as c:
        g = Graph()
        mesh = g.Get3DComponents(model_3d=g.Load3DAdvanced(model_file=c.give(src, "3d/"), viewport_state={}, width=512, height=512))
        m = g.RemeshMesh(mesh=mesh, resolution=cells, sign_mode="solid", sign_mode__fill=20.0, sign_mode__qef=False, band=1.0, project_back=1.0, fix_poles=False, smooth_iters=1, drop_small_components=0.01, precluster_max_verts=20000000)
        keep = g.SaveGLB(mesh=m, filename_prefix="solid")
        files, facts = c.run(g)
        shutil.copyfile(files[keep.name][0], out)
    return facts


if __name__ == "__main__":
    src = sys.argv[1]
    if "plug" in sys.argv:  # an open bust
        import tempfile

        import raw

        src = tempfile.mkdtemp() + "/plugged.glb"
        raw.plug(sys.argv[1], src)
    cells = next((int(x) for x in sys.argv[3:] if x != "plug"), 768)
    while True:
        try:
            print(solid(src, sys.argv[2], cells))
            break
        except SystemExit as e:  # other programs hold a part of the graphics memory
            if "out of memory" not in str(e) or cells <= 512:
                raise
            cells = cells * 3 // 4
            print(f"solid: the graphics card is full, again with {cells} cells across", flush=True)
