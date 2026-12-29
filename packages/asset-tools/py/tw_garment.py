# SPDX-License-Identifier: GPL-3.0-or-later
# Runs inside Blender. Makes garments for one body (garment/). The job: {"body": path, "folder": where to write, "garments": [{"name", "kind", options}],
# "style": a drawn style's sheet or null, "wearer": the sheet of the style the body was made in, or null, "drawing": a picture or null, "size": pixels}.
import os
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tw_common  # noqa: E402

job = tw_common.job()
tw_common.empty_scene()

from garment.make import Fitting, Garment  # noqa: E402

began = time.time()


def say(line):
    print(f"GARMENT {time.time() - began:.0f}s {line}", flush=True)


found = None
if job.get("drawing"):
    from face.drawn import trace  # noqa: E402

    found = trace.read(tw_common.picture(job["drawing"]))[0]
fitting = Fitting(job["body"], job.get("style"), found, job.get("wearer"))
say(f"body measured ({fitting.style.said})")
made = []
for q in job["garments"]:
    tw_common.empty_scene()
    piece = Garment(fitting, q["kind"], q.get("options") or {}, int(q.get("seed") or 1), say)
    made.append({"name": q["name"], **piece.save(job["folder"], q["name"], int(job.get("size") or 2048))})
    say(f"{q['name']} done")
tw_common.write_json(job["report"], {"garments": made, "style": fitting.style.said, "seconds": round(time.time() - began, 1)})
