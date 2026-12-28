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

## Levels of detail

Files a script writes into `TW_OUT_DIR` as `<name>-lod1.glb`, `<name>-lod2.glb` and so on are kept beside the model. Keep the
same node names in each. The engine does not switch between them yet: it makes its own distance versions by merging nearby
vertices, which smears texture coordinates on a textured model.

## Dirt masks

A script can `import tw_dirt` to say where dust and mud should land on the model, for the engine to blend in while the game runs:
see [dynamic dirt](dirt.md).

## Permission

A modelling script is a program: it can do anything your account can, so it is treated like the assistant's other risky
actions, and asked about at every permission level. The assistant's card shows the whole script, the values it is given
(`TW_ARGS`), and which files it writes or replaces. The editor's main process then asks again in a window of its own with the
same things, because project scripts and plugins run in the same window as the card: no script runs in that window, and closing
it or pressing Escape means no. Characters that would not show are written out (`⟨U+202E⟩`), and a script that declares an
encoding other than UTF-8 is refused.

The command line shows the same and asks `y/N`; where nobody can be asked it refuses unless `--allow-run` is given, and for a
download unless `--allow-download` is. An outside AI should be given these only if its own command approval, or you, already
cover them.

The tools read and write only inside the project (on the command line `--project`, which the script file and `--out` must be
in). They leave alone what `project.json` keeps from the assistant (`assistantDeny`) and the usual names of files with secrets,
also when a link or a glTF's own file references lead there, or when the tools are pointed at a folder inside the project (the
editor's tools only work in the project's own folder). A permitted script is not limited this way: it is a program.

## Replacing and undoing

Making a model again needs `replace` when either `<name>.glb` or `<name>.blender.py` is there. The files are written all at
once or not at all, and what they replace is kept in `.tilewright/asset-backups/` (the last ten runs). The card's **Undo this**,
or `tilewright-assets undo <id>`, puts them back, unless they have been changed since.

## Using a model in a game

Models are Y up, 1 unit = 1 metre, and face **+Z** with their left at **+X** (in the Blender script: face **-Y**). Name moving
parts and put each one's origin at its pivot; a car's wheels are `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr`.

A `gltf` 3D node scales a model shorter than 0.4 m or taller than 4 m to the height of a person, and centres it and stands it on
the ground, unless **the model's own size** is on (`modelOwnSize`). Turn it on for a vehicle or anything built to real size.

Keep games and their models in the game's own folder, never in the engine repository.
