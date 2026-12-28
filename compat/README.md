# The compatibility corpus

Phase 3, Rule A: **nothing the owner has made may break.** This folder is how that is checked.

## What is in the corpus

| Kind | Where | In git |
| --- | --- | --- |
| sample | every folder of `samples/` | yes |
| template | every project under `templates/` | yes |
| legacy-sample | `compat/legacy-samples/`: six samples exactly as they were before phase 3 (format 1, the list called `packs`, no flags), and one project the harness builds with no list of plugins and no flags at all (the legacy fallback) | yes |
| code-template | every template of the New project dialog, built fresh into a temporary folder | yes |
| owner | every project in `compat/projects/` | no (they are the owner's; see `.gitignore`) |

## What is recorded for each project (`compat/baselines/<kind>/<name>.json`)

- **Loading:** every loader's complaints (should be none), and the whole-project check (the list Export insists on).
- **Per scene:** the scene round-trips through the file format; a trace of the game while a fixed list of buttons is
  pressed (walk four ways, run, jump, use, attack, dodge, menus) and while the mouse hovers, clicks, right-clicks and drags a
  box; a fingerprint every second of every object's name, tags and position and of the game's variables; a save is
  written, read back and applied to a fresh game.
- **Scenarios** (`compat/scenarios/`): extra button lists for what one project is about. The owner's gravity puzzle
  presses its switches and walks on the wall and the ceiling.
- **Scripts:** each script type-checks against the script API exactly as the Code window does and compiles to the same code.
- **Saves and playthroughs** already in the project folder still open and still replay.
- **Export:** which files an export would ship (a hash of each, line endings ignored), and the manifest. And, in `compat/export.test.ts`, a real
  export of every project in the corpus (the files copied, the scripts compiled into `scripts.json`, `game.json` written, exactly as the
  Export button does before it puts the folder beside the player), the exported folder opened the way the player opens it, a game started
  on its first scene, and the same button list played in it and in the project: every checkpoint must be the same. (`e2e/m12-export.spec.ts` and
  `e2e/p2-export-samples.spec.ts` run exported games as programs.)
- **The script API** only grows (`baselines/script-api.json` keeps every name it ever had).
- **Pictures:** `e2e/compat-screens.spec.ts` opens each scene in the editor and compares it with a golden picture
  (one set per operating system, written the first time on a computer). Only Windows pictures (`*-win32.png`) are committed. In CI a missing
  picture is an error (`updateSnapshots: 'none'`), and a system that has none committed skips the test and says why, so a green Ubuntu run
  does not claim it compared anything it did not. To get the Linux pictures: Actions, CI, **Run workflow** (the job *update-golden-pictures*),
  download the artifact, and commit the `*-linux.png` files into `e2e/compat-screens.spec.ts-snapshots/`.

## Commands

```
npm run compat                      compare everything with its baseline
COMPAT_ONLY=Demo npm run compat     one project (also works for the pictures test)
COMPAT_UPDATE=1 npm run compat      write the baselines
```

A difference fails the run. The only good reasons to update a baseline are an **intended fix** (write it in
`DECISIONS.md` with the reason, and check that the project still works) or a new project in the corpus. Never update to
make a red run green without reading the difference.

### Baseline review, 2026-12-27

The nine pre-existing generated code-template baselines were refreshed for the
`menuButtonsClose` flag. Comparing their current `project.json` with the version
at baseline commit `e1e8aa6`, removing this one new flag reproduces each of the
nine old file hashes. New projects opt in; projects without the flag retain
its old, off behavior. The changed inventory checkpoints and subsequent movement
follow from the second inventory press closing the menu. The three new 3D/2.5D
code templates were baselined for the first time; these traces do not validate
3D rendering.

The existing sample and legacy-sample baselines were deliberately not refreshed.
For each of the 17 persisted sample baselines (10 samples, six legacy samples,
and the Storytender sample), reconstructing the old manifest without
`splashImage` and `madeWith` reproduces the stored hash. The current exporter
adds `splashImage: ""` and `madeWith: true` by default; a newly exported old
project therefore displays an additional branding card. Old exported manifests
are still read with `madeWith: false`. The generated no-list legacy project has
the same manifest-only failure. These differences require an explicit
compatibility decision before replacing historical expectations.

### Rapier physics compatibility flags

New projects opt into authored 3D ground and collider-only untagged script rays.
The generated templates record the two flags in their exported `project.json`.
The template file hashes were refreshed only where removing the two flags
reproduced the previous hash.

## Recorded changes

- 2026-12-27: starter-template baselines re-recorded. New projects get the `madeWithSplash` flag; `game.json` leaves
  out the splash picture and the card when unused; the 3D starters changed with the 3D camera, save and ground fixes.
  Samples and legacy samples were not re-recorded and match as before.

- 2026-12-28. New code templates opt in to baked distance models. Only the exported project.json hashes changed.
  Removing the bakedModelLods entry reproduced all 13 previous hashes. No persisted project baselines were changed.
