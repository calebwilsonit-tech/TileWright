# 3D asset tools

The engine can drive Blender to make 3D models: run a modelling script, export a GLB, render preview pictures and measure the
mesh. The built-in assistant has these as tools, and `tilewright-assets` gives outside AIs (and people) the same ones from a
terminal. Both go through one tool layer, `packages/asset-tools`. There is no MCP server yet.

## Blender

The engine manages its own copy of the official portable Blender (the version and checksums are pinned in
`packages/asset-tools/src/release.ts`). It is not part of Tilewright: it is downloaded when first needed, about 390 MB, into the
person's app data (`~/.local/share/tilewright/tools/blender`, `%LOCALAPPDATA%\TileWright\tools\blender`), and nothing unpacks
unless its SHA-256 matches. download.blender.org is tried first. It sometimes answers a program with a browser check, so
Blender's official mirrors are tried next; the same checksum applies to them. Blender runs as a separate process with its own
settings folder, offline, and without the environment's keys and tokens.

`TILEWRIGHT_BLENDER` points at a Blender of your own; `TILEWRIGHT_BLENDER_DIR` moves the managed one.

Blender is GPL. The engine never loads it or imports `bpy`; the Python files that run inside it (`packages/asset-tools/py`) are
GPL-licensed and say so. A model you make is yours.

## Tools

| Tool | Command | Asks first? |
| --- | --- | --- |
| `blender_status` | `status` | no |
| `install_blender` | `install` | yes (a download) |
| `run_model_script` | `run script.blender.py --name car` | **yes, every time** |
| `render_model` | `render car.glb --angles front,left` | no |
| `make_face` | `face ada --settings ada.json` | no: it only takes numbers and colours |
| `check_model` | `check car.glb --max-triangles 50000` | no |

```sh
npm run build -w @tilewright/asset-tools
alias tilewright-assets="node $PWD/packages/asset-tools/bin/tilewright-assets.mjs"
cd /path/to/your-game
tilewright-assets install
tilewright-assets run barrel.blender.py --name barrel     # assets/models/barrel.glb, and the script beside it
tilewright-assets render assets/models/barrel.glb --clay  # the shape alone
tilewright-assets help                                    # every option; "tools" lists the input schemas as JSON
```

`render` also takes `--closeup x,y,z,radius` to look at one part and `--backfaces` to paint inside-out faces red. `check` warns
about no UVs or materials, open and non-manifold edges, degenerate faces, a budget overrun and untouched primitives. The
numbers do not say whether a model looks good: render it and look.

## Faces

`make_face` builds a realistic adult head from settings: no script, no downloaded parts. The shape is a smooth surface through
measured cross-sections, with loops of edges round the eyes, mouth, nostrils and ears. It comes with eyeballs, teeth, tongue,
brows and lashes, painted skin, the 52 ARKit face shapes under their usual names and the bones `neck`, `head`, `jaw`, `leftEye`
and `rightEye`, so face capture and lip sync drive it as it is.

```sh
tilewright-assets face ada                                # an average adult: assets/models/ada.glb and ada.face.json
echo '{"face":{"jawWidth":0.9,"folds":1.8},"skin":{"tone":"#8a5a40","hairColor":"#1c1512"}}' > elder.json
tilewright-assets face elder --settings elder.json
```

`tilewright-assets tools` lists every setting with its range. The head is real size: turn on **the model's own size** in the game.
Skin in the game is a normal PBR material. glTF has no way to say that light goes into skin, so the material carries the note
`tw_subsurface` in its extras; the preview renderer uses it, the game does not yet.

## Permission

A modelling script is a program: it can do anything your account can, so it is treated like the assistant's other risky
actions. The assistant shows the whole script on a card and waits, at every permission level; the editor's main process then
asks once more in a system box, because project scripts and plugins run in the same window as the card. The command line asks `y/N`, and
where nobody can be asked it refuses unless `--allow-run` is given. An outside AI should be given `--allow-run` only if its own
command approval, or you, already cover it. Files are read and written only inside the project.

## Using a model in a game

Models are Y up, 1 unit = 1 metre, and face **+Z** with their left at **+X** (in the Blender script: face **-Y**). Name moving
parts and put each one's origin at its pivot; a car's wheels are `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr`.

A `gltf` 3D node scales a model shorter than 0.4 m or taller than 4 m to the height of a person, and centres it and stands it on
the ground, unless **the model's own size** is on (`modelOwnSize`). Turn it on for a vehicle or anything built to real size.

Keep games and their models in the game's own folder, never in the engine repository.
