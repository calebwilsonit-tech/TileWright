# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Makes a human face from measurements and settings, exports it as a GLB and measures the file.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402

import tw_common  # noqa: E402
from face import build  # noqa: E402

job = tw_common.job()
tw_common.empty_scene()
made = build.make(job.get("args") or {}, folder=job["outDir"])
bpy.ops.export_scene.gltf(
    filepath=job["glb"], export_format="GLB", export_yup=True, export_apply=False, export_cameras=False, export_lights=False, export_extras=True, export_skins=True,
    export_morph=True, export_morph_normal=True, export_morph_tangent=False, export_try_sparse_sk=True, export_try_omit_sparse_sk=True, export_animations=False, export_image_format="AUTO",
)
print("TW: triangles by part: " + ", ".join(f"{k} {v}" for k, v in made["triangles"].items()))
tw_common.write_json(job["report"], tw_common.model_report(job["glb"], job.get("maxTriangles")))
