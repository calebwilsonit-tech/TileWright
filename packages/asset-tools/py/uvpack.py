"""A layout for a texture: python uvpack.py in.npz out.npz   (runs outside Blender; xatlas, MIT)
in: v0,t0,v1,t1 … the parts that share one picture, size, padding. out: uv0,uv1 … one place per triangle corner, 0..1, no piece over another."""
import sys

import numpy as np
import xatlas

d = np.load(sys.argv[1])
size, pad = int(d["size"]), int(d["padding"])
n = sum(k.startswith("t") for k in d.files)
A = xatlas.Atlas()
for i in range(n):
    A.add_mesh(d[f"v{i}"].astype(np.float32), d[f"t{i}"].astype(np.uint32))
c, p = xatlas.ChartOptions(), xatlas.PackOptions()
c.max_cost, c.max_iterations = float(d["cost"]), 3
c.normal_deviation_weight, c.roundness_weight, c.straightness_weight = 1.6, 0.02, 4.0
c.normal_seam_weight = 2.0
p.resolution, p.padding, p.bilinear, p.rotate_charts = size, pad, True, True
A.generate(c, p, False)
out = {}
for i in range(n):
    _, ind, uv = A[i]
    out[f"uv{i}"] = uv[ind].astype(np.float32)
# more than one page: the texels were guessed too large; everything is asked for again a little smaller
scale = p.texels_per_unit
if A.atlas_count > 1:
    s = A.texels_per_unit * 0.97
    while A.atlas_count > 1:
        B = xatlas.Atlas()
        for i in range(n):
            B.add_mesh(d[f"v{i}"].astype(np.float32), d[f"t{i}"].astype(np.uint32))
        p.texels_per_unit = s
        B.generate(c, p, False)
        A, s = B, s * 0.93
    out = {f"uv{i}": A[i][2][A[i][1]].astype(np.float32) for i in range(n)}
# the page may come out other than square: it is laid into the square without stretching
wide = max(A.width, A.height)
for k in out:
    out[k] = out[k] * np.array([A.width, A.height]) / wide
print(f"UVPACK {A.chart_count} pieces, page {A.width}x{A.height}, {A.utilization * 100 if np.isscalar(A.utilization) else np.array(A.utilization) * 100} % used, {A.atlas_count} page(s)")
np.savez(sys.argv[2], **out)
