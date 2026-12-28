## Baked distance models, 2026-12-28

New projects use authored GLB levels to avoid merging vertices across texture seams.
Existing projects keep the old merger until the owner enables bakedModelLods in Compatibility.
The only baseline changes are the 13 generated project.json hashes. Removing that single
flag reproduced the old hash in every case. Samples, saved projects and play traces are unchanged.
