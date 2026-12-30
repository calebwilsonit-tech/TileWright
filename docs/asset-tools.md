# 3D asset tools

The engine can drive Blender to make 3D models: run a modelling script, export a GLB, render preview pictures and measure the
mesh. The built-in assistant has these as tools, and `tilewright-assets` gives outside AIs (and people) the same ones from a
terminal. Both go through one tool layer, `packages/asset-tools`. The [live MCP server](MCP.md) exposes the same tools to external clients.

## Generate in the editor

Open a 3D project, choose **Models… → Create or optimize 3D**, and install Blender if needed.
Choose **Code** for the built-in human, elf, orc, goblin and alien presets, a full drawn character sheet,
or a turned prop. Words such as “blue elf” select a preset and colour. A drawing on a plain background supplies
a palette and proportions, or a rotational profile for a prop. A supplied sheet takes precedence over the prompt.
The [character guide](../packages/asset-tools/py/face/drawn/guide.md) covers more complex drawings.
For a different procedural object use a reviewed Blender script.

Choose **Local models** for general text generation. You can also give just a PNG, JPEG or WebP from the project,
or use it with text as a style reference. For objects, FLUX.2 klein 4B draws a front view and uses it to draw both
sides and the back. BiRefNet cuts out the subject. Pixal3D builds the shape from the four views
and Direct3D-V3 1.1 refines it. The worker closes the surface, projects the reference colours onto visible surfaces,
fills hidden areas with Pixal3D colour and levels the result. If either model runs out of GPU memory at high
resolution, the worker retries that stage at its native 512 resolution with the same references and seed.
Creatures and other assets are static. Only generated output goes into the game.

### A local character

A **character** is an adult humanoid with a generated face, hair and body on the engine's own skeleton. Say who
it is, then “wearing” and the clothes: “a woman of forty with a round face and short red hair, wearing a green
wool coat and black boots”. A drawing sets the face, colours and style, with or without words.

1. FLUX.2 klein draws a portrait, the same head without hair, and the whole figure from both sides. Pixal3D and
   Direct3D-V3 make 3D forms of the head, the hair and the body.
2. The engine's measured head (the one `make_face` builds) has its sliders turned until it looks like the
   generated one, and is then laid onto its surface. Eyes, lids, teeth, tongue, brows, lashes and the 52 face
   shapes go through the same movement, so a closed lid still lies on its eye.
3. Head and body are painted from the pictures and from new pictures of their other sides. The body is sized by the
   face in its own picture, and goes round the neck; the neck keeps its shape. Where no collar covers it, the body's
   skin is laid onto the head's neck in one clean ring, takes its colour and shine there, and flows into it.
4. The hair is laid as about 5,000 small cards of single strands, in four layers. Ten pictures of the hair, each also
   drawn with the hair in flat green, say where it grows, which way it lies and what colour it has. It thins out at the
   hairline and the nape.
5. A generated body has its hands in half a fist, so they are cut off at the wrist and new ones are built: a hand
   sculpted in code with five separate fingers, sized by the face and shaped by the subject (man, woman, elf, orc,
   goblin or alien, and fuller, plainer ones for a drawn figure), then painted from six pictures of that very hand
   and brought to the skin colour of the face. A sleeve ends in a clean cuff round the wrist; a bare arm goes over
   into the hand. Words such as "gloves" give gloved hands without nails.
6. The body is thinned in Blender, tied to 55 named bones with fingers, and given idle, walk and run. How close the arms
   hang is measured on its own clothes.
7. The finished file is read back. It is refused unless it has 52 face shapes and 55 bones, and no tongue or
   tooth comes through the lips in any of 710 mouth poses.

It takes about an hour on an 8 GB card (56 minutes measured on an RTX card of that size, three levels included).

The result is `<name>.glb` with `<name>.recipe.json` beside it, about 125,000 triangles with pictures of 4096 pixels.
`--texture 2048` makes a smaller file, and the lighter levels (`-lod1`, `-lod2`) are baked as for other models. In
those, each strip of hair that stays shows the strands of several, and the whole hair is painted onto the scalp under
them. The face sliders in the recipe can be turned afterwards in the Inspector or with `edit_model`; the generated
form, hair, pictures and clothes stay. That makes `<name>-v2.glb` from the first file, tests its mouth again, and
needs Blender but not the local models. Keep the first file. The neck has no sliders, because it is fitted to the
collar. A `--triangles` target or a `--use` preset reduces the model itself, and then it has no face sliders.

Give the face two visible eyes, a nose and a mouth. Hats, helmets, masks and glasses are left off, hair below the
shoulders is cut short, and the hands stay open and empty. Look at the hairline, the collar and the wrists before you
use a character close up. Hair that lies on the neck in the picture of the whole figure counts as a collar there. The likeness to a drawing is not guaranteed. When a face cannot be read or a pose fails, nothing is saved; try
another `--seed`.

#### Build and skin, in your own words

A body follows these words. They are read before “wearing”, and only where they are about the body: “a strong jaw” and “an old
scar” do not make it strong or old, and “no freckles” makes none.

| Say | What changes |
| --- | --- |
| soft, flabby, plump, chubby, fat, overweight; heavy, stout, belly | Muscles are smoothed away, a heavy belly may hang over |
| nothing | The calm default: muscles are there, but gentle |
| lean, fit, strong, toned, athletic | A little more definition |
| muscular, defined, burly, powerful | Clear chest, belly, arm, back and leg muscles |
| very muscular, ripped, shredded, hulking, bodybuilder | As big and as sharply cut as it goes |
| slightly, somewhat / very, extremely | Less or more of any of these |
| freckles, moles | Scattered over the body, freckles most where the sun gets |
| scar, birthmark, one mole, with a place | There: chest, shoulder, arm, forearm, back, belly, side, thigh, knee, shin or calf, left or right. Without a place, or with one on the face, it is up to the portrait |
| scarred, many scars | Three to eight, over the whole body |
| an age over 50, wrinkled, weathered | Lines and looser skin, and spots from the sixties on |
| leathery, rough, scaly, warty | Relief and colour of the skin, for people and creatures |
| spotted, mottled, striped | Patterns in the skin's own colour, darker |
| tattoo | Whatever the pictures show. What it looks like cannot be promised, nor that it goes on round an arm |

How big somebody is, and everything on the face, comes from the generated pictures. On a base body the definition of the muscles and
the marks on the skin are then laid over the surface itself (`py/gen3d/asked.py`, `torso.py`, `skinmarks.py`), so they do not
depend on the seed. A character with clothes is as its pictures show it: the words are told to every picture, and what they ask for
is no longer evened out on bare arms. Other words, such as a face shape, still reach the pictures but nothing checks them.

#### Base bodies, to put clothes on

`base: true` (`--base` on the command line) makes the default figure of a game: a standing adult in plain, tight, slate-grey
underwear (boxer briefs, or a bra and briefs), or a creature (orc, goblin, alien) with one smooth, blank surface. In the editor it
is the “Base body” tick of a Local character. It has the
same skeleton, face, hands, sliders and clips as every local character. It is asked for in words alone, and only says who it
is: “a 40 year old man of stocky build with short grey hair”. The underwear is always worded by the engine. A description may
only have the words the engine knows for age, build, skin, face and hair (`py/gen3d/base_body.json`), and every number in it has
to be an age of 21 or over, a size or a count; anything else is refused, not guessed at. So are drawings and photos, so nobody's
picture can be undressed. Without an age the figure is drawn as 35, and its adult age is part of every picture's wording (the
picture model takes no negative prompt). Anything with a human word in it, and every elf, gets the underwear: “an orc woman” does,
“a woman with an orc scar” does, “a green orc” does not. The worker checks all this again by itself. Its edges are laid out by measure, the same left and right, not taken from the generated pictures, which never quite
agree; a body on which it cannot be found is refused. A man's nipples, generated as lumps, are taken off the mesh and painted
back flat, 26 by 21 mm. The figure is drawn with a shaved head, so that no hair hides the shoulders; the hair comes from the portrait.

#### Clothes to put on, take off and swap

A **garment** is an asset of its own: `assets/garments/<name>.garment.json` beside one mesh for each body it fits, each with two
lighter copies. Make one with `make_garment` (**Clothes** in the Inspector of a 3D character, the in-engine AI, an MCP client), or:

```sh
tilewright-assets garment tee --kind t-shirt --body assets/models/hero.glb --body assets/models/grub.glb
tilewright-assets fit assets/garments/tee.garment.json --body assets/models/new.glb
tilewright-assets garments
```

| Kind | Slot | Layer | Own settings |
| --- | --- | --- | --- |
| `boots` | feet | 10 | `height` |
| `trousers`, `shorts` | legs | 20 | `length` (shorts) |
| `t-shirt`, `shirt` | top | 30 | `neck`, `sleeves`, `hem` |
| `jacket` | outer | 40 | `fabric` (canvas, leather), `open`, `sleeves`, `hem` |

All have `colour`, `loose` and `worn`. It needs Blender, no graphics card and no downloads: the garment is cut to the body's own
shape, sewn, and dropped onto it as cloth, so a tall, heavy or crooked body gets its own fit. A garment made for one body does not
go on another: `fit` makes it for the new one from the same settings, and the editor says who it does not fit.

**Style.** A garment is drawn as its wearer is: toon steps and ink lines on a toon character, flat faces on a faceted one, painted
cloth with weave, seams and wear on a realistic one. `style` (a drawn style by name, or written out) or `drawing` (a picture in the
project, for its colours and ink) says otherwise. Laces are cords on a realistic boot and painted on a drawn one. Only the drawing carries over, not the cut: a jacket is the same jacket on everybody,
with fewer and rounder shapes on a drawn body, and a drawing does not say what the garment looks like.

**In a game.** A character wears at most one garment a slot. The engine hides the skin under each garment, tucks the lower layer
under the upper one, and lets trouser hems rest on boots. That work is spread over several frames; what was worn stays on until
the new outfit is ready.

- In a script: `me.wear('tee')`, `me.takeOff('outer')` (a slot or a name), `me.outfit` (the list; assign one to change all at once).
- In event rows: **Put clothes on a 3D character** and **Take clothes off a 3D character**.
- On the node: `mesh.outfit`, a list of `.garment.json` files.

A saved game keeps what the player wears. For anybody else, tag the object `persistent`, as with everything else about them.

Underwear is painted into the base bodies and is not a garment, so nothing can take it off. A character that was made with clothes on
keeps those under whatever it puts on.

A garment is cut to the way its body stands and moves in its own idle, walk and run clips. In other poses (a deep squat, arms straight
up) cloth can still cut into cloth, mostly in the armpits. It moves with the skeleton: nothing swings or blows while the game runs.

### Optional installation

The panel checks the first NVIDIA GPU, system RAM and free space. Plan for about 38 GB of downloads, 55 GiB free
space, 24 GiB RAM and 8 GiB VRAM. Linux x86-64 requires a CUDA 13 capable driver, Python 3.12 or newer, flock,
a systemd user session and cgroup v2. Local generation on Windows still needs a native dependency lock,
process launcher and memory limits. The Code recipes use the regular Blender installation.

**Review licences and install** opens a separate editor window. Only a person can accept the terms there or in
an interactive CLI terminal. Passing `--allow-download` only approves the Blender download. The installer places
the notices and licences alongside its private files in `~/.local/share/tilewright/tools/local-3d`.
Read the [DINOv3 agreement](../packages/asset-tools/py/gen3d/DINOv3-LICENSE.md), including the prohibited
uses and trade controls. Redistribution of DINO Materials or derivatives requires the agreement and its terms.
Acknowledge DINO Materials in research publications that use them.

The [download manifest](../packages/asset-tools/py/gen3d/manifest.json) pins the bootstrap wheel, ComfyUI archive,
model revisions, file sizes and SHA-256 values. The installer checks hashes, uses a private uv-managed Python
and hashed binary wheels, and loads only safetensors weights. BiRefNet includes publisher Python code.
ComfyUI runs as a separate program bound to loopback with external API and custom nodes disabled, except one small
step of ours that saves memory (`comfy_views.py`). Inference is offline. Linux workers share a file lock, so heavy jobs
run one at a time, each in a systemd unit of its own. The unit leaves 3 GiB of the free RAM alone and is capped at
14 GiB of RAM and 4 GiB of swap. A character needs about 15 GiB of the two together for moments. Have 14 GiB free, or it
will not start. A job that asks for more than its cap is stopped, and nothing else on the computer with it. Close programs
that use much graphics memory too.

Cancel from the panel or press Ctrl+C in the terminal. Repeating installation rechecks completed downloads,
resumes partial files where the server supports ranges, and asks for the licences again. Uninstall removes
the private installation and partial downloads. Project files stay in place.

```sh
tilewright-assets local status
tilewright-assets local install
tilewright-assets generate ranger --method code --kind character --prompt "green elf"
tilewright-assets generate jar --method local --kind prop --prompt "blue porcelain jar" --drawing art/style.png
tilewright-assets generate ann --method local --kind character --prompt "a woman of forty with short red hair, wearing a green coat"
tilewright-assets generate base-man --method local --kind character --base --prompt "a 35 year old man of athletic build with short dark hair"
tilewright-assets call edit_model '{"model":"assets/models/ann.glb","changes":{"face.jawWidth":1.05}}'
tilewright-assets reduce assets/models/jar.glb --name jar-small --kind prop --triangles 4000 --lods 1,0.4,0.12
tilewright-assets local uninstall
```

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
| `make_garment`, `fit_garment`, `list_garments` | `garment tee --kind t-shirt --body assets/models/hero.glb` | no: settings only |
| `make_humanoid` | `call make_humanoid '{"name":"grub","style":"goblin"}'` | no: settings only |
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

A sheet with a `body` becomes a whole character: the 55-bone skeleton with fingers, and `idle`, `walk` and `run` clips worked out for its own legs.
`render --clip walk` shows moments of a clip.

**Afterwards**, everything stays adjustable, in the editor too (see [Recipes and editing](#recipes-and-editing)). `<name>.recipe.json` beside the
model keeps the sheet, and making it again keeps whatever you leave out:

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
| `tilewrightShading` | `"hair"`: cards of hair, with softer edges |
| `tw_look` | `2`: hair that is cut out of its picture is lit strand by strand, and light under skin keeps the skin's own colour. Characters made before this was there lack it and look as they did |

## Realistic heads

`make_face` builds a head from measurements instead: a human by default, or `elf`, `orc`, `alien` or `goblin` (`"kind"`). The shape is a
smooth surface through measured cross-sections, with loops of edges round the eyes, mouth, nostrils and ears. It comes with eyeballs, teeth,
tongue, brows and lashes, painted skin, the 52 face shapes and the bones `neck`, `head`, `jaw`, `leftEye` and `rightEye`. It has no body.

```sh
tilewright-assets face ada                                # an average adult: assets/models/ada.glb and ada.recipe.json
echo '{"face":{"jawWidth":0.9,"folds":1.8},"skin":{"tone":"#8a5a40","hairColor":"#1c1512"}}' > elder.json
tilewright-assets face elder --settings elder.json
tilewright-assets call make_face '{"name":"grub","kind":"goblin"}'
```

`tilewright-assets tools` lists every setting with its range. They come from one table, `py/face/measured/settings.json`, with a name, a group,
a range and a step for each, ready to be shown as sliders; `py/face/drawn/adjust.json` is the same for characters. The
editor shows them as sliders. Heads are real size: turn on **the model's own size** in the game.

### What is checked before a head is saved

A game adds face shapes up, so a mouth that looks right in one shape can be wrong in two. Every head and character is tested in 710 poses: each
of the 52 shapes at half and full, and every mouth, cheek and jaw shape with the jaw closed, half open and open and the tongue in, half out and
out. If the tongue or a tooth goes through a lip or the skin in any of them, the model is not saved, and the error names the worst pose and what to
change. The tongue and the teeth are fitted to each head's own lips first (`py/face/tongue.py`), so this is rare. Because shapes add up in
straight lines, `tongueOut` also opens the jaw by itself, by a quarter to two thirds.

To run the same test on every head that ships: `python -m face.mouths` in `packages/asset-tools/py`.

### And that it can walk

A body is tried out too: its walk is played on the finished meshes, and a character that goes through the floor, whose standing foot slides, or
whose legs come out of its clothes says so in its report (`py/face/moves.py`).

## Realistic people and creatures

`make_humanoid` puts a head from `make_face` on a body made to its measure, dressed, from settings alone.

| Style | Who | Triangles |
| --- | --- | --- |
| `realistic` | An adult in a jacket, a shirt, jeans and laced boots | about 130,000 |
| `elf` | Tall and slight, in a long tunic, bracers and high boots | about 135,000 |
| `orc` | Broad and bare-armed, in hide | about 84,000 |
| `goblin` | Small, stooped and barefoot, in rags | about 89,000 |
| `alien` | Long-limbed, in a sleek suit | about 70,000 |

About half of that is the head; a game with many characters on screen should use drawn ones (7,000 to 46,000) or let the engine's own
level of detail take over. A style is one entry of numbers in `packages/asset-tools/py/character/looks.py`, and every number in it is a setting:
proportions, build (muscles, belly, chest, waist, knotted joints), clothes (jacket, tunic or suit; sleeves, hems, boots, cuffs, how worn and torn),
hair, face, skin, and how it walks. So an orc in a jacket or a heavy elf is a few changed settings, not another model.

How the body is made (`flesh.py`, `garments.py`): the trunk, arms, legs and bare feet are described as solid forms with muscles laid on them.
Clothes are that same body made a little thicker, hung with folds, cut off where they end and given a hem, so they fit any build. Skin is only
built where it shows. The head's neck always goes down into a collar or a scarf, and a cuff covers each wrist.

Every character of `make_character` and `make_humanoid` has the same things, which is what makes them interchangeable:

- **Skeleton**: 55 bones: `hips`, `spine`, `chest`, `upperChest`, `neck`, `head`, `jaw`, `leftEye`, `rightEye`, and for `left`
  and `right`: `Shoulder`, `UpperArm`, `LowerArm`, `Hand`, `ThumbMetacarpal`/`Proximal`/`Distal`,
  `Index`/`Middle`/`Ring`/`Little` + `Proximal`/`Intermediate`/`Distal`, `UpperLeg`, `LowerLeg`, `Foot`, `Toes`. (A drawn character without arms or
  legs has no bones for them.)
- **Clips**: `idle`, `walk`, `run`, in place. The report gives the speeds to move the character at, in metres a second; they are also in the
  skeleton's extra `tw_speeds`.
- **Face**: the 52 ARKit blendshapes under their usual names.

### Recipes and editing

A generated `ada.glb` has `ada.recipe.json` beside it: the tool, its input and the fields that may be changed (key, label,
group, type, range and present value). Select the model in the editor and the Inspector shows those fields under **Change this
generated model**. That works for models of `make_character` (sliders, the colours of its palette, its style, how it moves), `make_humanoid` and
`make_face`. Rebuilding writes `ada-v2.glb` beside the old file and points every object in the open scene at it, as one
step that Undo takes back. Prefabs and other scenes are not repointed.

## Levels of detail

**Reduce triangles** and `reduce_model` work independently of the model download. Give a project GLB and a new
output name. Pick hero, normal or background for a character, creature, vehicle, weapon, prop, vegetation or
building. A triangle count overrides the preset. Budgets are targets. Preserving shapes and joints can cost more.
Choose one through three decreasing ratios starting with 1. Every level is made directly from the source.
The reducer preserves face loops, interpolates weights and shape keys, thins leaf cards separately and rebakes
textures onto new UVs for collapsed surfaces. It uses xatlas for local generations and Blender UV tools otherwise.
The `-slim.json` report gives actual counts, surface error and silhouette overlap over 14 directions.

The base GLB declares how many siblings to load in its scene extras (`tw_lods` is 1 or 2). Keep
`<name>-lod1.glb` and `<name>-lod2.glb` beside it. A script can write compatible files in `TW_OUT_DIR`.
Use matching node and bone names. New projects use these at the Inspector's distance thresholds and keep
the nearest available level if one is missing. Old projects keep the original vertex merger until you enable
**Use baked distance models** in Compatibility.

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

An imported model's clips are chosen with **Animation clip** in the Inspector (`mesh3d.modelClip`), or from a script with
`me.animate('walk')`; changing the clip while the game runs cross-fades. `me.wear('tee')` changes its clothes. Face shapes are set with the `face3d` component
(`{ weights: { jawOpen: 0.5 }, autoBlink: true }`), from a script with `me.face({ mouthSmileLeft: 1 })`, or by face capture,
which wins over the component for the shapes it sends. Capture and recorded motion drive the body of any skeleton with the
usual bone names, whatever pose it was modelled in.

Materials may carry what glTF cannot say, in their extras, and the engine draws it: `tw_shading: "toon"` with `tw_bands`
and `tw_shade` (the darkest band's tint), or `tw_shading: "unlit"`, and `tw_outline` (metres) with `tw_ink`.
The whole list is in [Characters](#characters).

Keep games and their models in the game's own folder, never in the engine repository.
