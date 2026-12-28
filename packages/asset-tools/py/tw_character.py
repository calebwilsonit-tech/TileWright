# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Builds a character from the recipe's settings and exports it as a GLB.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import tw_common  # noqa: E402
from character import build, style  # noqa: E402

job = tw_common.job()
tw_common.empty_scene()
spec = job.get("spec") or {}
_, _, facts = build.build(spec, job["outDir"], spec.get("seed", 1))
build.export(job["glb"])
used = style.resolve(spec)
used.setdefault("seed", 1)
tw_common.write_json(job["report"], {"facts": facts, "settings": build.settings_used(used)})
