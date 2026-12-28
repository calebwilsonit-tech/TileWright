# How to make a character from a drawing, from words, or from both

A character is one **sheet**: a JSON object that says what shapes it is made of, where they are, and how it is drawn. A **style** is the
same kind of object with the character left out, saved under a name so that others can be made to match. There is no list of looks to pick
from and nothing starts from a human being: whatever you can draw as outlines, you can build. Every sheet comes out as a GLB with the 52
ARKit face shapes and named bones, because the builder works those out from the sheet's own eyes, mouth, brows and jaw.

## The one measure

Everything is in **hundredths of the head's height**, whatever the character's real size.

- `y`: 0 at the bottom of the chin, 100 at the top of the skull (hair, hats and horns go above, the body goes below 0).
- `x`: 0 on the middle line. **Positive is the character's left, which is on the right in the picture.**
- `z`: 0 in the middle of the head, positive towards the viewer.

`headSize` says how many millimetres the head really is (a person's is 230).

## The three ways to start

**A drawing of the character.** Call `read_drawing`. It gives back the drawing with every patch of colour and every ink stroke numbered, and
its palette and line width. Look at the picture and decide what each number *is*. Then put `"frame": {"crown": [px, py], "chin": [px, py]}` in
the sheet: the pixels of the top of the skull and the bottom of the chin. From then on an outline can be `{"region": 7}` (the drawing's own
shape, exactly), `{"region": [7, 9]}` (both as one, for example an ear and its inside), `{"px": [[...]]}` (points you read off the drawing, in
pixels), and a line can be `{"stroke": 2}`. Build it, call `compare_drawing`, look, correct, and repeat (see below).

**Words alone.** Pick or write a style first, then write the shapes yourself in the measure above. Decide on the silhouette before anything
else: a character should be recognised from its outline.

**Words, and a drawing that is only for the style.** Call `read_drawing` and write down *how it is drawn*, not what is in it: line width and
colour, how light falls, texture, how round, straight or shaky the shapes are, how eyes, noses, mouths and brows are built, how big the head is
against the body, how strong the colours are. Save that with `save_style`. Then write a new character that uses `"style": "that-name"`: its own
silhouette, hair, clothes and colours. Do not copy the drawing's subject.

What goes in a style: `palette` (its ink, eye and mouth colours), `colours`, `hand`, `line`, `shading`, `surfaces`, `passes`, `facets`, `density`, and
its usual `eyes`, `nose`, `mouth`, `brows`, `marks` and head proportions. What stays in the character: `head.front`, `hair`, `ears`, `pieces`, `body`, and
its own colours. A sheet is laid over its style: objects are merged key by key, lists and outlines are replaced, `null` takes something away.

## Outlines

A closed line, given in any of these ways:

- `[[x, y], ...]`: curved through the points, but a corner stays a corner wherever the line turns by more than about 50 degrees.
- `{"half": [[x, y], ...]}`: only the left half, from the top to the bottom; the other half mirrors it. Best for heads and torsos.
- `{"points": [...], "smooth": false}`: straight edges, exactly as given. For teeth, shards, badges, low-poly.
- `{"ellipse": [x, y, rx, ry]}`, and `"square": 4` to make it boxy.
- `{"region": n}` or `{"px": [...]}` with a frame.
- a name: `round`, `square`, `tall`, `almond`, `drop`, `leaf`, `bean`, `half`, `dome`, `diamond`, `triangle`, `box`, `slit`, `star`, `heart`, `crescent`. A name, or
  `{"points": [...], "unit": true}`, is a shape within -1..1 that is put in place by `at` and `size`.

An outline drawn from the side (`side`, or any piece with `"plane": "side"`) has points `[z, y]`.

## The parts

**head**: `front` is the skull and face *without* hair and ears. Give `side` too when the profile matters (a snout, a flat back, a big brain
case); otherwise `depth` and `square`. `bumps` shape the skin itself: cheeks, eye sockets (`out` below 0), brow ridges and wrinkles (`path` and
`wide`), a soft nose that belongs to the face.

**eyes**: three ways to build them.
- `set`: an opening in the skin with an eye behind it: people, animals, anything with lids and a white.
- `bead`: a solid shape lying on the skin, from a dot to a tall glossy oval: storybook, mascots, toys, buttons.
- `ball`: balls that stand out of the head, with lids that slide over them: rubber cartoons, frogs.

Whatever is on the eye is a list of `layers`, first to last, each a flat shape: iris, a darker ring under it, pupil, lights (`"still": true`).
`upper`, `lower` and `fold` are the drawn lid lines; `wing` and `lashes` make an eye's character more than anything else does.

**nose**, **brows**, **ears**, **hair**, **pieces**: lists of pieces. Brows and ears are mirrored by themselves. A piece is one of:

| kind | what it makes | good for |
|---|---|---|
| `solid` | an outline blown up like a cushion, or a plate with `plump` near 0 | ears, leaves, fins, badges, beards, small noses |
| `form` | a volume from its front and side outlines | hats, muzzles, hoods, big hair, scarves, boots |
| `strand` | a line with a width that changes along it | locks of hair, brows, whiskers, tentacles, scars, stitches, horns |
| `ball` | a ball or an egg | noses, buttons, berries |
| `wedge` | a nose of a few planes | low-poly, carved wood |
| `cap` | a layer over the top of the head, down to an edge you give round it | scalp hair under the locks, hoods, helmets, moss |
| `band` | a ring that fits the head, from an edge you give round it (`edge`, as a cap's) up to `tall` above it | headbands, crowns, hat bands, bandages |
| `tuft` | many strands from a line of roots | fringes, ponytails, manes, grass, spikes |

`follows` says what a piece moves with. Noses follow the `skin` and brows the `brow` already. A beard follows the `skin`, a fang the `upperLip`, half a
moustache the `upperLip`, a hat the `head`, a glove `leftHand` (its mirror image then follows the right). Pieces that follow the face lie on it,
and their `z` is how far off it they are.

**mouth**: it is always a real opening, with whatever `lips`, `teeth`, `tongue` and `ink` the style has. `open` is how far it can open, `act` how
much it exaggerates. The builder lays the tongue on the lower lip and keeps the teeth behind the lips for every face shape, alone and added up, and
opens the jaw as far as the tongue needs. A mouth in which that cannot be done is refused with the pose that failed: open it further, make the
teeth shorter or the lips thinner, or leave the tongue out.

**marks** paint the skin of the head: blush, freckles, stripes, a mask, war paint.

**body**: a `torso` form, `arms` and `legs` as lines with widths, and pieces that follow its bones. Leave it out for a head. Every body gets the
whole humanoid skeleton (fingers too, however few it shows) and `idle`, `walk` and `run` clips made for its own legs.

- Each limb has an `end`. Hands: `hand` (four fingers and a thumb), `fingers` (as many as `fingers` says), `mitten`, `ball`. Feet: `shoe`, `boot`
  (`shaft` is how far up the shin), `bare` (with `toes`), `foot`. `none` if you make it from pieces that follow the hand or foot.
- `over` is a sleeve or a trouser leg over the limb, down to `until`. Give it another colour than the limb and there is a wrist or an ankle.
- A belt, a hem or a collar is a piece of `kind: "band"`: it goes round whatever is there and takes its size from it.
- Clothes that hang (a skirt, a coat, a robe) follow `cloth`: they bend with the back and go partly with the nearer leg. Something stiff follows
  one bone. A hem lower than the knee hides the legs, and only what shows below it is built.
- `motion` is how it moves: `bounce`, `swing`, `sway`, `stoop`, `tempo`. A heavy one sways and is slow, a nervous one is quick with little swing.
  It is as much a part of the character as its nose.

## The look

- `shading.kind`: `toon` (steps of light; `shade` is what the colour is multiplied by in the dark, so give it a hue), `pbr` (real light: `rough`,
  `coat`, `soft`, `metal`), `flat` (no light: paper, signs). `surfaces` makes exceptions by colour name, or for `eye`, `eyeWhite`, `lid`, `lips`, `teeth`,
  `mouthInside` and `ink`.
- `line`: the ink outline round every shape. Pieces lying on the face have it drawn round them.
- `passes`: painted texture, in order: `wash`, `grain`, `brush`, `hatch`, `speckle`, `gradient`, `grime`, `cracks`, `mottle`. Few and weak is
  usually right.
- `facets`: flat faces everywhere. Pair it with `hand.angular` and outlines of few points.
- `hand`: `round`, `angular`, `wobble`, `swell`. The same hand draws everything, which is what makes shapes belong together.
- `colours`: brings a new character's colours into the style's range of saturation and brightness.

Decide these as one idea, not one by one. "A lino print", "a vinyl toy", "a cave painting" each settle the line, light, texture, colours and
the way an eye is built. A style is only different when the *shapes* are different: if yours is a person with another shader, start again from
how that style would draw an eye, a nose and a silhouette.

## Checking your work

1. The report names what is wrong: lids that do not close, lips that do not meet, face shapes that do nothing. Fix all of it.
2. Look at it with `render_model` from the front, the side and behind, and with `poses` such as
   `{"open": {"jawOpen": 1}, "smile": {"mouthSmile": 1}, "blink": {"eyeBlink": 1}, "angry": {"browDown": 1, "mouthFrown": 1}}`.
3. With a drawing, `compare_drawing` shows the drawing, the model seen from the same place, and the drawing's edges over the model: red is
   missing, blue is too much. `silhouette` and `regionScore` are 1 when they agree; `places` says where they do not, in the sheet's own measure;
   each region says how to `move` it (add this to its place) and `resize` it (multiply its width and height by this). Correct the sheet and
   compare again until nothing you can see is off. If the drawing pulls a face, put it in `expression`; if it is not from straight ahead, put its
   angle in `view` and draw your outlines as they would be from the front.
4. Look at it walking: `render_model` with `"clip": "walk"` from the front-left and the left. The report gives how far anything goes through the
   floor (`throughFloor`, mm), how much a standing foot slides a frame (`footSlide`, mm) and which share of the limbs comes out through the clothes
   (`throughClothes`), and lists what is too much under `wrong`. What it cannot tell you is whether it walks like *this* character.
5. Ask of every part: would the person who drew this have drawn it like that?

## Changing it afterwards

`adjust` holds sliders that work on every character, whatever its outlines: head width and depth, jaw, eye size and spacing, nose, mouth, hair
volume, line width, texture, limbs. `character_guide` lists them with their ranges. With `edit_model` (or the sliders the editor shows for a
selected model) those, every colour of the `palette`, the style and `motion` can be changed without touching the sheet; the changed model is saved
beside the old one. So give the palette good names: they are what a person will see.

## When no part does what you need

The parts are functions in `face/drawn/pieces.py`: `@kind("name")` on a function that gives a list of `Part`s in millimetres adds a new kind. A
modelling script run with `run_model_script` can `import face`, register its own kind and call `face.make({"sheet": ...})`.
