# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Measures a GLB.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tw_common  # noqa: E402

job = tw_common.job()
tw_common.write_json(job["report"], tw_common.model_report(job["model"], job.get("maxTriangles")))
