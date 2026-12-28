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
| `make_humanoid` | `call make_humanoid '{"name":"ada","style":"cartoon"}'` | no: settings only |
| `character_guide`, `read_drawing`, `compare_drawing` | `call read_drawing '{"drawing":"art/hero.png"}'` | no |
| `make_character`, `save_style` | `call make_character '{"name":"owl","sheet":{…},"style":"facet"}'` | no: a sheet is only data |
| `read_model_recipe` | `call read_model_recipe '{"model":"assets/models/ada.glb"}'` | no |
| `edit_model` | `call edit_model '{"model":"assets/models/ada.glb","changes":{"outfit.top":"#aa2222"}}'` | no: settings only |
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

## Characters

`make_humanoid` builds a clothed, rigged character from settings, entirely from the engine's own code (no script, no downloaded
meshes, textures, rigs or clips). It wears a head from the face recipe and adds the body, hands, clothes, hair and clips.

| Style | What it is | Triangles | File |
| --- | --- | --- | --- |
| `realistic` | A measured adult in sculpted, painted clothes and strand-card hair | about 126,000 | 32 MB |
| `stylised` | Animated-film proportions, smooth fitted forms, soft gradients | about 61,000 | 13 MB |
| `cartoon` | Big head, short body, huge shoes, toon light and an ink line | about 54,000 | 11 MB |
| `goblin` | A stooped, wiry creature with knotted joints and bare feet | about 50,000 | 13 MB |
| `lowpoly` | Few, faceted polygons with one flat tone to a face | about 8,000 | 3 MB |

Every style has the same things, which is what makes them interchangeable:

- **Skeleton**: 55 bones: `hips`, `spine`, `chest`, `upperChest`, `neck`, `head`, `jaw`, `leftEye`, `rightEye`, and for `left`
  and `right`: `Shoulder`, `UpperArm`, `LowerArm`, `Hand`, `ThumbMetacarpal`/`Proximal`/`Distal`,
  `Index`/`Middle`/`Ring`/`Little` + `Proximal`/`Intermediate`/`Distal`, `UpperLeg`, `LowerLeg`, `Foot`, `Toes`.
- **Clips**: `idle`, `walk`, `run`, in place. The result text gives the walking speed to move the character at.
- **Face**: the 52 ARKit blendshapes under their usual names.

Settings are style, seed, body proportions (height, head size, neck, torso, leg and arm length, shoulder and hip width, hand and
foot size, girth), every face and skin setting of the face recipe, hair and outfit colours. A style is one entry of data in
`packages/asset-tools/py/character/looks.py`; add one there and to `CHARACTER_STYLES` in `recipe.ts`.

### Head and body

A head is used through one call, `face.make(args)`, which returns meshes, the bones `neck`, `head`, `jaw`, `leftEye`,
`rightEye`, and landmarks including `neckRing` (the loop at the bottom of the neck). `py/character/head_join.py` seats that
ring on the body, moves the skeleton's head bones to the head's joints, and takes over the weights and face shapes. Any head
made to that contract fits.

### Recipes and editing

A generated `ada.glb` has `ada.recipe.json` beside it: the tool, its input and the fields that may be changed (key, label,
group, type, range and present value). Select the model in the editor and the Inspector shows those fields under **Change this
generated model**; rebuilding writes `ada-v2.glb` beside the old file and points every object in the open scene at it, as one
step that Undo takes back. Prefabs and other scenes are not repointed.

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

An imported model's clips are chosen with **Animation clip** in the Inspector (`mesh3d.modelClip`), or from a script with
`me.animate('walk')`; changing the clip while the game runs cross-fades. Face shapes are set with the `face3d` component
(`{ weights: { jawOpen: 0.5 }, autoBlink: true }`), from a script with `me.face({ mouthSmileLeft: 1 })`, or by face capture,
which wins over the component for the shapes it sends. Capture and recorded motion drive the body of any skeleton with the
usual bone names, whatever pose it was modelled in.

Materials may carry what glTF cannot say, in their extras, and the engine draws it: `tw_shading: "toon"` with `tw_bands`
and `tw_shade` (the darkest band's tint), or `tw_shading: "unlit"`, and `tw_outline` (metres) with `tw_ink`.
`tw_subsurface` is kept but not drawn yet.

Keep games and their models in the game's own folder, never in the engine repository.
