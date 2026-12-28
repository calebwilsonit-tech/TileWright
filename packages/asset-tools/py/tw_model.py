# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Runs a modelling script in an empty scene, exports what it made as a GLB and measures the file.
import os
import runpy
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402

import tw_common  # noqa: E402

job = tw_common.job()
tw_common.empty_scene()
runpy.run_path(job["script"], init_globals={"TW_ARGS": job.get("args") or {}, "TW_OUT_DIR": job["outDir"]}, run_name="__main__")

if not any(o.type == "MESH" for o in bpy.context.scene.objects):
    raise SystemExit("The script made no meshes.")
bpy.ops.export_scene.gltf(filepath=job["glb"], export_format="GLB", export_apply=True, export_yup=True, export_cameras=False, export_lights=False)
if "tw_dirt" in sys.modules and sys.modules["tw_dirt"].PENDING:
    sys.modules["tw_dirt"].embed(job["glb"], sys.modules["tw_dirt"].PENDING)
tw_common.write_json(job["report"], tw_common.model_report(job["glb"], job.get("maxTriangles")))
