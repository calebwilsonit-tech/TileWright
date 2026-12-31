# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Upgrades a local vegetation GLB with curved alpha-tested botanical leaf cards & bark PBR.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import foliage  # noqa: E402
import tw_common  # noqa: E402

job = tw_common.job()
seed = 1 if job.get("seed") is None else int(job["seed"])
if job.get("model"):
    stats = foliage.upgrade_local_vegetation(job["model"], job["glb"], job.get("prompt", ""), seed, job.get("height"))
else:
    stats = foliage.build_procedural_vegetation(job["glb"], job.get("prompt", ""), seed, job.get("height"))
report = tw_common.model_report(job["glb"])
report["foliage"] = stats
tw_common.write_json(job["report"], report)
