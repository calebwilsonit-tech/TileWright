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
| `make_character` | `character owl --sheet owl.json` | no: it only takes data |
| `character_guide` | `guide` | no |
| `read_drawing` | `drawing owl.png` | no |
| `compare_drawing` | `compare owl.glb` | no |
| `save_style` | `style lino-print --settings lino.json` | no: it only takes data |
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

`render` also takes `--closeup x,y,z,radius` to look at one part, `--poses poses.json` to pull faces and `--backfaces` to paint inside-out faces red. `check` warns
about no UVs or materials, open and non-manifold edges, degenerate faces, a budget overrun and untouched primitives. The
numbers do not say whether a model looks good: render it and look.

## Characters

`make_character` builds a character from a **sheet**: a JSON object with its outlines, eyes, mouth, hair, clothes and the way it is
drawn. Nothing in it starts from a human head, so a style is not a coat of paint: a rubber toy, a cut-paper owl and a grim relic have other
shapes, other eyes, other meshes and other materials. What they share is what a game needs: the 52 ARKit face shapes under their usual
names, the engine's bone names, and lids and lips that close.

There are three ways to begin:

```sh
# 1. from a drawing: its shapes become the model's shapes
tilewright-assets drawing art/owl.png                # numbers every patch of colour and stroke, and gives a picture of them
tilewright-assets character owl --sheet owl.json --drawing art/owl.png
tilewright-assets compare assets/models/owl.glb      # the model over the drawing: what is missing, what should move and how far

# 2. from words: write the sheet (or have an AI write it) in a style that is there
tilewright-assets character fox --sheet fox.json --style storybook-gouache

# 3. from words, in the style of a drawing: read the drawing, write down how it is drawn, and use that for someone new
tilewright-assets style my-ink --settings my-ink.json
tilewright-assets character postman --sheet postman.json --style my-ink
```

`tilewright-assets guide` prints how to write a sheet and a style, with every key, its range and its default; `--style NAME` and
`--example NAME` print one of those that come with the engine. The guide is [guide.md](../packages/asset-tools/py/face/drawn/guide.md).
The engine reads outlines, colours and line widths out of a drawing by itself. Deciding that a patch is an ear and not a leaf, and what the
back looks like, is up to whoever writes the sheet: the assistant, another AI or you.

**Afterwards**, everything stays adjustable. `<name>.character.json` beside the model keeps the sheet, and making it again keeps whatever you
leave out:

```sh
tilewright-assets character owl --adjust eyeSize=1.2 --adjust headWidth=0.9 --replace
```

**How it looks in the game.** A GLB's materials can only describe real surfaces, so the rest is written in the materials' extras, which the
engine reads from any GLB, whoever made it:

| Extra | Meaning |
| --- | --- |
| `tw_shading` | `"toon"`: light in steps. `"unlit"`: the plain colour |
| `tw_bands`, `tw_shade` | how many steps, and the tint of the darkest (`#rrggbb`) |
| `tw_outline`, `tw_ink` | an ink line of this many metres, and its colour |
| `tw_subsurface` | light under skin, 0 to 1 |

## Realistic heads

`make_face` builds a head from measurements instead: a human by default, or `elf`, `orc`, `alien` or `goblin` (`"kind"`). The shape is a
smooth surface through measured cross-sections, with loops of edges round the eyes, mouth, nostrils and ears. It comes with eyeballs, teeth,
tongue, brows and lashes, painted skin, the 52 face shapes and the bones `neck`, `head`, `jaw`, `leftEye` and `rightEye`. It has no body.

```sh
tilewright-assets face ada                                # an average adult: assets/models/ada.glb and ada.face.json
echo '{"face":{"jawWidth":0.9,"folds":1.8},"skin":{"tone":"#8a5a40","hairColor":"#1c1512"}}' > elder.json
tilewright-assets face elder --settings elder.json
tilewright-assets call make_face '{"name":"grub","kind":"goblin"}'
```

`tilewright-assets tools` lists every setting with its range. They come from one table, `py/face/measured/settings.json`, with a name, a group,
a range and a step for each, ready to be shown as sliders; `py/face/drawn/adjust.json` is the same for characters. The editor has no
slider panel for them yet. Heads are real size: turn on **the model's own size** in the game.

### What is checked before a head is saved

A game adds face shapes up, so a mouth that looks right in one shape can be wrong in two. Every head and character is tested in 710 poses: each
of the 52 shapes at half and full, and every mouth, cheek and jaw shape with the jaw closed, half open and open and the tongue in, half out and
out. If the tongue or a tooth goes through a lip or the skin in any of them, the model is not saved, and the error names the worst pose and what to
change. The tongue and the teeth are fitted to each head's own lips first (`py/face/tongue.py`), so this is rare. Because shapes add up in
straight lines, `tongueOut` also opens the jaw by itself, by a quarter to two thirds.

To run the same test on every head that ships: `python -m face.mouths` in `packages/asset-tools/py`.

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
