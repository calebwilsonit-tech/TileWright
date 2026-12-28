# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Makes a character with the face recipe (measured or drawn), exports it as a GLB and measures the file.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402

import tw_common  # noqa: E402
import face  # noqa: E402

job = tw_common.job()
tw_common.empty_scene()
args = job.get("args") or {}
if job.get("drawing"):
    from face.drawn import trace  # noqa: E402

    args["drawing"] = trace.read(tw_common.picture(job["drawing"]), limit=int(job.get("colours") or 12))[0]
if job.get("onlyRead"):  # is this sheet or style written as it should be?
    from face.drawn import sheet  # noqa: E402

    sheet.read(args["sheet"], style=args.get("style"), adjust=args.get("adjust"), drawing=args.get("drawing"), styles=args.get("styles"))
    tw_common.write_json(job["report"], {"good": True})
    sys.exit(0)
made = face.make(args, folder=job["outDir"])
bpy.ops.export_scene.gltf(
    filepath=job["glb"], export_format="GLB", export_yup=True, export_apply=False, export_cameras=False, export_lights=False, export_extras=True, export_skins=True,
    export_morph=True, export_morph_normal=True, export_morph_tangent=False, export_try_sparse_sk=True, export_try_omit_sparse_sk=True, export_animations=bool(made["speeds"]), export_animation_mode="NLA_TRACKS", export_force_sampling=True, export_influence_nb=4, export_image_format="AUTO",
)
print("TW: triangles by part: " + ", ".join(f"{k} {v}" for k, v in made["triangles"].items()))
report = tw_common.model_report(job["glb"], job.get("maxTriangles"))
report["face"] = made["checks"]
report["speeds"] = made["speeds"]
report["warnings"] += [f"face: {w}" for w in made["checks"]["wrong"]]
tw_common.write_json(job["report"], report)
