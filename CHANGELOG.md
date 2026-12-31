# Changelog

## 0.11.0 (2026-12-31)

- Update README for v0.11.0 release
- Document api.net, api.ai, and api.features in plugin extension-points docs
- Improve studio UI workflows and courtyard tutorial
- Check and link project scripts, fix runtime visuals and validate 3D exports
- Use standard URL(import.meta.url) for rally-car.glb so Playwright Node loader parses all E2E specs
- Preserve alpha-cutout textures on wind custom shadow materials
- Add automatic GPU wind for foliage, hair and clothing with scene and mesh controls
- Base target assignment on saved.hasBody so face-only full captures preserve modelClip
- Close remaining video_to_animation post-save, undo, containment, mocap ownership, and detection edge cases
- Harden video_to_animation safety, TOCTOU containment, mocap ownership, lazy loading, and seek/trim handling
- Add video_to_animation AI/MCP tool, trim + SLERP seamless looping, and 55-bone Mocap Studio support
- README: update Desert Rally in-editor car screenshot
- Remove 10m floor in skyDomeScaleForCamera so very small far planes never clip sky
- Skip impossible component queries and stop physics sweeps at immediate contact
- Enforce template path/symlink containment, keep sky dome inside camera far plane, and guard IBL generation
- Desert Rally: wire code-built rally car GLB, fix vehicle rest stability and 3D lighting/LOD defects
- Pace exported 3D frames against GPU completion and verify distinct draws after releasing editor scene
- Avoid rendering the hidden game canvas and competing editor during outfit export checks
- Overlap garment reads and LOD updates while preserving layer order and cleanup
- README: show botanical oak tree and berry shrub foliage with LODs
- Harden local 3D drawing prep, Comfy OOM/retry handling, foliage fallbacks, and leaf-card reduction
- Click the scaled SVG group so its own text remains a valid pointer target
- Target scaled state cards, exercise both dialog exits, use hosted game GL and trim per-villager allocations
- Wire universal triangle reduction across asset kinds and add botanical leaf-card foliage
- Fix local object turnaround, projection alignment, depth bleed, and stderr filter
- Wait for first full draw/RAF cycle before bounded E2E tick-rate checks
- Allow Windows TokenOwner alongside TokenUser in ACL ownership assertion
- Fix Windows MCP ACL lockdown, textured cliff skirts, and E2E coverage
- README: show redesigned Home hub and studio UI; invalidate shader read token on edit
- Enforce thumbnail containment, skip discard capture, and clean up dock/shader lifecycles
- Compute creature pre-deformation protection mask at full atlas resolution
- Click template card in packaged-export E2E and poll exported game ticks
- Fix base-body validation, underwear/creature masking, and mark parsing
- Keep launch selections visible, respect modal focus and verify persisted dock widths
- Batch flat ground on mixed maps, eliminate Play DOM thrash, and stabilize cylinder colliders
- Simplify flat terrain geometry and throttle idle 3D editor renders
- Polish narrow docks, Mocap controls, terrain brush, Face3D sliders, Panels menu, Tutorial thumb, and 3D hint
- Cache 2D terrain/shape textures and fix remaining Windows E2E races
- Fix remaining Linux and Windows CI failures
- Implement UI review v2 fixes across inspector, docks, modals, Home, shaders, and tools
- Exclude 3D trigger sensors in character, spring-arm, and wheel queries
- Honor Electron's native MCP switches and diagnose session startup
- Use Electron's Windows PID and clean up stray test apps
- Synchronize E2E actions and capture Windows startup diagnostics
- Update e2e selectors, snapshots, and cellToClient margin for redesigned viewport
- Ease muscular shaping near wrists, calm muscular normal depth, soften scars
- Update e2e selectors for redesigned layout and add ui-redesign e2e tests
- Polish modal z-index, Light-theme badge contrast, dock sizing, and compat sample thumb
- Add thumbnail Asset Browser, empty-scene CTA, 2D/3D separation, and SVG icons
- Add Editor menu bar, slim toolbar, 6-panel layout, and full-size Tools tabs
- Redesign Home page as Hub with continue banner, templates, and thumbnails
- Capture and serve real project and sample thumbnails for Home Hub
- Add monochrome SVG icon set and orange-accent dark/light theme styles
- Pictures are told left and right as they see it, and scars as healed ones
- Add e2e regression tests for four UI bugs
- Show plain idle prompt in Code Watch pane when not playing
- Close 2D tutorial across projects and show 3D Scene Tree for 3D projects
- Use theme tokens in ModelImporterModal and SceneTreePanel
- Fix accessibility palette event collision and Escape in command palette
- Bodies follow the words for build and skin
- Creatures' base bodies get the same even skin
- Calmer base bodies: no warts, overhang, slit navel, wrinkles or neck ridge
- README: outfits
- Remove duplicate Pixi rendering and preserve Windows path aliases
- Fix profile-scoped MCP discovery and wait for E2E state changes
- Synchronize E2E input and preserve the Linux snapshot canvas size
- Stabilize Electron startup and software rendering on CI
- Clothes in games: docs, changelog and the look marker tested in Blender
- Run the full Electron suite in parallel CI shards
- Clothes in finished games: known slots, saved outfits, dressed lighter copies, no leaked buffers
- Garment files keep project paths only, and older hair and skin look as they did
- Keep the MCP download fixture pending until canceled
- Fix hosted Electron rendering and Windows CI failures
- Lighter copies: a clean neck line, painted skin where the full body was covered; garments: no holes at thick arms, no cut edge seen inside a jacket
- README: the asset tools are in the main branch now
- Garments: a slimmer boot toe that keeps its shape, laces that stay on a narrow ankle
- Garments: jeans that fit and taper, laced boots with a welt and a heel, shirts that give way to the arms, no mirror scraps in armpits
- Lighter copies: an open edge stays where it was, and what a neck covers is not baked black
- Hair cards are lit as hair: soft ends without holes in the canvas, light that goes round and through, shine along the strands; painted scalps no longer glow red; garments have a lining
- Garments: cloth crushed into itself is eased flat
- Outfits: end-to-end test through MCP, the Inspector and a running game; docs; the limb test names its colour
- Garments: stout bodies. The arms make room for the cloth, sharp skin no longer dents it, a sleeve's end leaves the flank whole, lighter meshes hang on the right bones
- Garments: sleeves end where a ball of a hand begins, a wide skirt stays out of the sleeves, flat faces keep one colour at openings
- Drawn characters: mitten hands are no longer inside out
- Outfits: no cracks between flat faces, no slivers of big ones, and more kept where one can look in under a jacket
- Outfits: an inner layer goes under the folds of the cloth over it, not only at its own corners
- Docs: clothes
- Outfits: tests of the garment tools and their cards
- Outfits: actions for event rows, and tests of dressing, clinging and hems on boots
- Garments: shade cloth as it lies opened, not as it is crushed; hems end above the instep
- Outfits: worn in the editor, by scripts and by the assistant; inner layers go along with the cloth over them
- Asset tools: make, fit and list garments, from the command line too
- Runtime: a model can wear garments, tucked under each other and taken off again
- Garments: cut to a body, dropped onto it with a cloth solver, painted (first working piece)
- README: a locally made character
- Base bodies: accept a plain 'a man of thirty-five' as an adult age
- Base bodies: only words and numbers that are understood, checked by the worker too
- Male base bodies: flat nipples of a real size, and a face in the body's tone
- Base bodies to put clothes on, and bare necks without a seam
- Generated people get built hands with separate fingers, and arms that hang
- Lighter levels keep full hair and separate fingers
- Improve local object generation with multi-view references
- The paired-window test waits for the save it checks
- A test for hair in lighter levels; the memory a character needs
- Local characters: no hair where the portrait shows skin, a level collar at the back, whole strands in lighter levels, painting within 15 GB
- Local characters: closing a surface goes a size coarser when the graphics card is full; memory needs measured
- Local characters: the colour step reads the form's picture features, 3 GB less memory and a third faster
- Local characters: light hair keeps its own colour, crowns close, loose scraps go
- Local characters: strand cards replace the hair shell; painting takes less memory; each step within 14 GB of RAM and 4 GB of swap
- WIP: hairlines taper, no hair on ears, collar lining smooth
- WIP: the body sized by its picture, collars lined, hair kept off ears and forehead
- WIP: heads as deep as they should be, necks of their own shape, hair as strand cards led by the pictures
- Local models: RAM and swap share one 21 GB allowance; measured time and memory in the docs
- Local characters: the real-Blender test goes through the recipe and edit_model
- Local models may use 6 GB of swap beside their RAM cap, and say so when memory runs out
- Docs: edit_model says it turns the face of a local character
- Local characters: a stored head without a body finishes without clips
- Generated hair: the painter is told the shade the portrait has
- Generated bodies: the neck is known by the face's skin, a hand misread as bent back is looked at again, no cropped hair under the generated one
- Generated hair: the red shadow behind the ears is skin
- Generated heads: lids open as far as in the picture, not as misread off blank eyes
- Local characters: a real-Blender test of finish and face sliders; the old body-under-procedural-head path is gone
- Generated faces: end-to-end tests with fakes, and docs
- Local characters run the new stages from CLI, editor, MCP and assistant; face sliders on the finished file
- Local characters: the generated head, hair and body on the engine's moving head
- Warn in every generation frontend when a baked level exceeds its triangle target
- Import generated bodies before building face materials so Blender can set up all glTF inputs
- Leave chin clearance for lower teeth on drawn sheets without a specified mouth position
- Test the interactive CLI lifecycle, drawing inputs and full offline pipeline sequencing without downloads
- Stage local meshes on the checked disk, fit the collar and exercise rig and viewport LODs in Blender
- Harden install readiness and resumable fetches, expose CLI shortcuts and support full drawn sheets
- Exercise the independent consent window and model lifecycle from MCP and fix offline levelling
- Record the verified new-project compatibility flag in generated template hashes
- Bake measured per-level textures and load compatible GLB distance tiers without merging UVs
- Route text and drawing generation through procedural recipes or the offline FLUX, Pixal3D and Direct3D worker
- Manage an optional pinned Linux generation environment with independent licence approval, controls and hardware checks
- Feet that would dig into the floor roll less; two whole casts are tested in the editor
- Every generated character, face and creature keeps one recipe beside it, with sliders and colours the editor and edit_model can change
- Collars fit the neck, wrists stay covered, and the walk check no longer counts legs in an open hem
- Measured heads wear a real body: anatomy, clothes grown from it, bare feet, five peoples; the crude lofted bodies and old heads are gone
- Every example character has a body; clips are checked for the floor, sliding feet and limbs through clothes; teeth in a wide jaw are no false alarm
- Drawn characters have the whole skeleton, hands with fingers, shoes and boots, hems that hang with the legs, and idle, walk and run; render_model shows moments of a clip
- One set of looks in the engine, not two that both drew the ink line
- Documents say what is checked in a mouth, and goblin lock saved with the mended mouth
- The tongue is fitted five times faster and comes out fuller: the real check decides, and a tight mouth gets a slimmer tongue first
- Tongue lies behind teeth that stand back; grim style's teeth a little shorter
- The tongue also keeps clear of the front teeth; cheek lift is a setting
- Every shipped head is tested for a tongue or tooth through the lips; smiles no longer fold the skin at the corners
- Tongue and teeth stay behind the lips: laid on the real lips of every head, checked in 710 poses, and a face that pokes through is refused
- Keep the graph canvas visible in a low dock; fix a race in the build test
- Fix the second review's findings on the asset tools and dynamic dirt
- Straighter knees and cleaner lofted feet
- Tests: choose the projects folder before reopening a copy from it
- Humanoid styles keep the stylised and cartoon heads themselves, now the face recipe has other kinds
- Characters no longer stop on the invisible floor when a new game's ground defines where they stand
- Characters rest with a still face in every game, an end-to-end test from sheet to 3D view, and docs
- Toon shade tint and unlit materials are drawn in the engine
- The engine draws toon light, ink lines, plain colour and skin light where a model asks for them; example characters, tested in Blender
- Docs and prompt for the character tools, face3d, clips and material looks
- Eyes stay out of toon bands; ink line set back so it does not show through creases
- Asset tools: read a drawing, make a character from a sheet, compare the two, save a style; elf, orc and alien heads
- Three more styles, a band piece, and outlines given clockwise no longer run round twice
- Keep approved MCP plans across built-in chat resets
- Harden MCP discovery, approvals, and assistant file boundaries
- Asset tools: rewriting an identical script needs no "replace"; dirt test waits for the model
- Editor: change and rebuild a generated model from the Inspector with undo; assistant cards; end-to-end test of clips, face and rebuild
- Character sheets: styles as files, a guide to writing them, two styles
- Drawings: read one into outlines, build a character on them, and compare the two from the same place
- Asset tools: fix the review's findings on approval, kept files, overwriting and the CLI
- Engine: imported clips play and cross-fade, pose retargeting works on any rest pose, face shapes from scripts and capture, toon and ink looks
- Restore the API name lists, re-recorded by mistake
- Merge follow-up: the new face layout, its settings list, sub-package copying, and toon/ink as material extras
- Drawn characters: a sheet of outlines, features and a style becomes a head with 52 face shapes
- Character recipe fields from the head recipe's own settings list; recipe tests
- Character styles: shoulders, toes, stoop, ink outline and flat facet colours
- Dynamic dirt: a seeded dirt mask, one how-dirty value per object, gathered by driving and washed by water and rain
- Test: the splash default for new and older games
- Older projects keep the "Made with Tilewright" card off
- Drive installed 3D startup through the visible editor
- Index the MCP guide and harden packaged smoke cleanup
- Preserve pending MCP proposals across editor saves
- Document MCP setup and exercise live and packaged editors
- Face recipe: one contract for every kind of head; the measured one behind it, and the goblin locked
- Expand shared 3D, project, and play tools
- Restore legacy 3D physics behavior and keep queries current
- Character recipe: wear the face recipe's head; styles as data, with a lofted body kit
- Assistant realism: undo only its own change, keep edits made while waiting, refuse what a model ignores
- Model recipes: a character tool and settings kept beside generated models
- Bridge stdio MCP calls into Tilewright’s assistant
- Face recipe: styles as one fold-free map of the measured head, with checks on every result
- Character recipe: art style and body proportions as inputs
- README: newer rally car render
- Character recipe: hair in locks, a cleaner hairline and half the triangles
- make_face: the face recipe as an asset tool, from settings to a GLB
- Character recipe: body, hands, clothes, skeleton, skin weights and clips
- Face recipe: thicker nostril walls, nose-to-cheek valley, softer brows, a cropped head of hair
- Asset tools: keep a script's extra GLBs (LODs), and test the tools end to end
- Face recipe: 52 face shapes, teeth, tongue, painted skin, brows and lashes
- Face recipe: a measured head surface with lid, lip, nostril and ear loops
- Character recipe: a head sculpted, textured and face-animated in code
- Assistant: read the 3D look and make a scene realistic
- README: show the first asset made with the engine's asset tools
- Stand bodies on the ground, and sample terrain on the drawn triangles
- Ask in the main process before the window runs a model script
- Asset tools: managed Blender, a typed tool layer, CLI and assistant tools
- Document 3D physics and vehicles
- Vehicle inspector, and a Desert Rally that drives as a real car
- Replace the 3D physics with Rapier and add raycast vehicles
- Fix the remaining end-to-end failures on Linux
- Automated runs answer the unsaved-work and script-trust prompts (development builds only)
- Fix bugs found by the test run and the review
- Update compatibility and headless test coverage
- Teleports and respawns move 3D objects too
- Keep restricted script sources out of editor compilation paths
- Remember script trust for the canonical project folder
- Keep playback controls visible at desktop widths
- Fix toolbar, 2D workspace and tutorial tool visibility
- Guard project transitions and require project script trust
- Separate assistant and plugin provider credentials
- Export: the game's Steam app ID, motion-capture files only when the webcam is used, zips without a zip program
- Travel between 3D scenes: arrive at the asked place and take the new scene's terrain, sky, fog and lights
- Keep a 3D player's position and facing in save games; test that the starters export
- Fix test project isolation and editor navigation
- Make lint pass: skip vendored MediaPipe files and fix the remaining errors
- Realism kit, visible light beams, Desert Rally starter, pad legends, project fonts, kept values and rain

## Unreleased

- **Characters in any style, from a drawing or from words**: `make_character` builds a 3D character from a sheet of outlines, features and a style, never from a human base. `read_drawing` numbers the shapes of a drawing so that they become the model's shapes, `compare_drawing` lays the model over it and says what to correct, and `save_style` keeps how something is drawn for other characters. Every one has the 52 ARKit face shapes, bones and about 30 sliders. Five styles and seven example characters come with it. See docs/asset-tools.md.
- **Realistic heads**: `make_face` builds a human, elf, orc, alien or goblin head from about 60 settings, with eyes, teeth, tongue, painted skin and the same 52 shapes.
- **Whole characters that walk**: every character with a body has the same 55-bone skeleton with fingers, and idle, walk and run clips worked out for its own legs and temper. Its walk is tried out before it is handed over: no feet through the floor, no sliding, no legs through the clothes. `render_model` shows moments of a clip.
- **Realistic people and creatures**: `make_humanoid` dresses a realistic adult, an elf, an orc, a goblin or an alien, with clothes grown from the body under them so that they fit any build.
- **Local characters with a generated face**: `generate_asset` with the local method now makes the face and the hair too, not only the body. The engine's own head is fitted to the generated one, so the 52 face shapes, the skeleton, the face sliders and the 710-pose mouth test stay.
- **Local characters with real hands**: the generated half fists are replaced by hands built in code, with separate fingers on the finger bones, painted for that person and matched to the face's skin. Arms hang by the body, feet stand under the hips, and hands keep their fingers in lighter levels.
- **Base bodies**: `generate_asset` with `base` (`--base`) makes a standing adult in plain tight underwear, or a creature with a smooth blank body, for clothes to be put on later. From words only, adults only: a description may have only words and numbers the engine understands, and the worker checks it again. The editor's Local models panel has a tick for it. A man's chest is flat, with nipples of a real size.
- **Calmer base bodies**: new ones keep their muscles but lose what the generated form carves too deep: warts and folds on the ribs, a chest that hangs over, a slit for a navel. Bare skin is one even tone with fine lines of its own instead of wrinkles and blotches from the pictures, and neck and wrists go over into it without a ridge.
- **Bodies follow the words**: build from soft, heavy and lean over athletic to very muscular, and freckles, moles, scars (with a place), birthmarks, tattoos, wrinkles with age, and leathery, rough, scaly, warty, spotted, mottled or striped skin are now kept or made instead of smoothed away. Without such words a body is as calm as before. The list is in docs/asset-tools.md.
- **Clothes that go on, come off and swap**: `make_garment` cuts, sews and paints a T-shirt, shirt, trousers, shorts, jacket or boots to fit each body, realistic or drawn, in Blender and without downloads. Characters wear them in layers (`mesh.outfit`, `me.wear`, `me.takeOff`, two event actions, the Inspector's Clothes section, the assistant and MCP clients), and skin and inner layers are kept from showing through. Underwear is part of the body and stays. Exported games know every garment's slot, a saved game brings back what the player wore, and nobody is seen before their clothes are on. Jeans are cut to waist, seat and thigh and narrow to the hem; boots have a welt, a heel, a toe cap, eyelets and laces. See docs/asset-tools.md.
- **Hair in the engine's own view** is lit strand by strand and has soft edges: no black rims and no red speckles on the back of the head. It is for characters made from now on (their materials say `tw_look: 2`), as is light under skin that keeps the skin's own colour. Models made before and imported ones look exactly as they did: make a character again to get it.
- **Mitten hands of drawn characters** are no longer built inside out, which gave them dark blots at the tips. Make a character again to get it.
- **Changing "baked model LODs" is seen at once** in an open 3D view, without opening the project again.
- `tilewright-assets render --out` checks the names of all pictures it will write, those of poses and moments of a clip too, before it starts.
- **Bare necks without a seam**: where no collar covers it, a generated body now flows into the head's neck in shape, colour and shine. Painting a body needs 6 GB of memory instead of 17.
- **Full hair in lighter levels**: strips of hair that stay take in the strands of those that go, lie in one smooth layer, and the scalp under them carries the whole hair's picture, so no bald patches show.
- **No gap at the neck in lighter levels**: the open neck and wrists of a thinned body are laid back onto the head and hands, and no shade from under the head is left on it.
- **Local objects from multiple views** use front, side and rear references for the shape and project reference colours onto the finished mesh. A GPU memory error at high resolution triggers a retry at the model's native 512 stage.
- **Sliders for generated characters**: select one in the editor and change its shape, colours, style or walk; it is made again as a new version, and Undo goes back.
- **No tongue or tooth through a lip**: tongue and teeth are fitted to each head's own lips, every head is tested in 710 added-up poses, and one that pokes through is refused.
- **Models can say how they are drawn**: toon light with a tinted shade, ink outlines, plain unlit colour and skin light, from a GLB's material extras.
- `render_model` can pull faces (`poses`), and `check_model` warns about a file that starts with face shapes already pulled.
- **3D physics is now Rapier**: tumbling rigid bodies, continuous collision, convex, triangle mesh and heightfield colliders, joints, deterministic 60 Hz replay. Only colliders are solid; `raycast` ignores bare meshes unless given a tag or `includeVisuals`.
- **Vehicles**: raycast suspension, tyre slip curves per surface, engine and gears, brake, handbrake, anti-roll, wheel models; `game.vehicle3d` for scripts, Inspector controls and four presets. The chase camera follows cars, and the Desert Rally starter drives as one. See docs/physics-3d.md.

## 0.10.0 (2026-12-13)

- **Full 3D Gameplay Systems**: Added real 3D Physics & Colliders (Box/Sphere/Capsule/Mesh, rigidbodies, trigger volumes, sub-stepped `moveAndSlide3D`, raycasting), FPS mouse-look & TPS spring-arm wall-avoidance cameras, multi-level 3D NavMesh A* pathfinding, HRTF 3D Spatial Audio, SLERP animation crossfading, runtime Bone Sockets, and Inverse Kinematics (2-bone arm/leg IK, head look-at, foot planting)
- **Advanced 3D Visuals & Environments**: Full PBR texture map slots (Albedo, Normal, Roughness, Metalness, AO, Emissive), stylized shaders (`Standard`, `Toon`, `Hologram`, `Water`, `Fresnel Glow`, `Custom GLSL`), PMREM IBL environment reflections, Post-Processing (`EffectComposer` + Unreal Bloom, Vignette, Color Grading, Chromatic Aberration), sculptable heightmap **3D Terrain**, animated **3D Water**, and GPU-instanced **Scatter**
- **3D Prefabs, Subtree Duplication, Broad Formats & Live Hot-Reload**: Added 3D child-tree Prefabs (`+ Prefab` in Scene Tree), full subtree duplication, `.stl`, `.ply`, `.fbx`, and `.obj` model loading (drag-and-drop & URL), and live external-edit project hot-reload (`project:watch`) for seamless editing with Claude or external code editors
- **Mixed 2D + 3D / HD-2D & 2.5D Support**: Live Sprite Studio → 3D bridge (`Sprite3D` billboards, cards, and decals with crisp pixel art & cutout 3D shadows), Tile Studio art on 3D blocks, `topDown` / `sideScroller` / `hd2d` cameras, 2.5D behaviors, and **2.5D Side-Scroller** & **HD-2D Top-Down** starter templates
- **2D Sprite → Rigged 3D Character**: Turn any Sprite Studio drawing or imported PNG into an inflated smooth 3D or chunky voxel 3D character with an auto-generated 17-bone humanoid skeleton compatible with live AI Mocap, 3D Animator, IK, bone sockets, and 1-click `.GLB` export (with built-in tips)
- **Cleaner, More Intuitive Studio UI**: Decluttered 3D viewport toolbar into 4 compact glassmorphic pill groups + `View ▾` and `+ Add ▾` popovers, collapsible accordion cards and categorized `+ Add 3D Component` drawer in the Inspector, grouped `+ 3D Node` menu with `Shift+Click` multi-select in the Scene Tree, and refined dark/light styling

## 0.9.0 (2026-12-12)

- **Tilewright 3D Engine**: Added a full Three.js WebGL2 3D renderer, Godot-style hierarchical 3D Scene Tree, interactive Move/Rotate/Scale gizmos, Orbit & Fly cameras, PBR materials, 3D lights, 3D cameras, 3D particles, and 3D world environment while keeping 100% of Tilewright's no-code behaviors, event sheets, logic graphs, UI designer, and TypeScript scripting
- **Built-in AI Face & Body Motion Capture Studio**: Offline-bundled MediaPipe Pose (33 3D joints), Face (478 landmarks + 52 ARKit blendshapes + head pose), and Hand tracking with 3 dedicated capture modes (**Full Both**, **Body Only**, and **Face + Voice** with synced microphone/audio recording), Track Merger, and triggerable one-off Face + Voice monologues
- **Improved Depth & Anti-Jitter Tracking**: Far-range head yaw/pitch/roll tracking, scale-normalized forward/back & side-to-side tracking, 2D foreshortening arm depth reconstruction, continuity-preserving limb swing solver, visibility gating, and 1-frame spike rejection
- **3D Keyframe Animator**: No-code pose & animation studio with hand prop previews (Pistol, Rifle, Sword), 1-click pose & animation templates, limb sliders, mirror L/R, and live webcam pose stamping
- **Sculpted Stylized Avatars, Online 3D Models & "Put Myself in Game"**: Upgraded stylized 3D humanoid with 6 presets, 1-click Webcam Face Scan self-avatar, Drag-and-Drop + direct HTTPS URL importer for `.glb`/`.gltf`/`.vrm` models (auto-scaling, ground-aligning, and auto-requesting ARKit blendshapes for Ready Player Me), and AI 3D model maker launchpad
- **Built-in 3D Optimization Engine**: Quality-preserving face-count mesh simplifier slider (per-object & global), configurable 3-tier distance LOD, spatial chunked TileMap culling, frustum + distance + software occlusion culling, 1-click performance presets, live Stats HUD, LOD Heatmap, and Frozen Culling Frustum visualizer
- **Linux Packaging**: Added `dist:linux` AppImage and tar.gz release packaging

## 0.8.3 (2026-11-30)

- Ignore games/nightgarden in engine repository
- Bundle steamworks.js into Windows installer resources and exported games
- Wire real steamworks.js optional dependency, P2PSessionRequest, Rich Presence, and BigInt lobby counts
- Steam online play (lobbies, invites, friends, P2P relay) alongside LAN

## 0.8.2 (2026-11-30)

- Plugins can ask what the engine can do (api.features), starting with sprite-display
- Sprites can be shown smaller than drawn (meta.display)

## 0.8.1 (2026-11-30)

- Draw at the screen's own density, so pixel art stays sharp on scaled displays

## 0.8.0 (2026-11-30)

- Tests catch up with the UI revamp: golden pictures with the two-line toolbar, the video settings explained, and the exported game checked for the editor's assistant (not its own AI clients)
- The Panels menu lives in the status bar, so the toolbar keeps its one line
- Docs: art scripts
- Art scripts: sprites kept as their strokes, rebuilt and dyed into variants
- Test: the manual's panel list reads the PANELS table
- A closed panel can always come back: the Panels menu, Show panel commands, Reset layout
- Test: Ollama's context and the fallback when graphics memory runs out
- A model on this computer: Ollama's own chat, a 32K context, fewer layers on the graphics card when it runs out of memory
- AI from OpenAI, Gemini or a model on this computer, beside Claude
- Screen layers can bend the view of the world (worldView)
- Claude through Claude Code, and painting in the sprite studio

## 0.7.0 (2026-11-29)

- Sprites a plugin makes while the game runs (api.sprite)
- Claude for games takes requests up to the API's document size

## 0.6.0 (2026-11-29)

- Games can ask Claude with the player's own key (api.ai), and the plugin starters know scene sources
- Screen layers with nothing of their own to draw no longer crash the renderer
- Scenes a plugin makes while the game runs (api.sceneSource)

## 0.5.0 (2026-11-29)

- Hosting and joining games on the network, battle-map ground, and Pixi for outside plugins

## 0.4.5 (2026-11-27)

- Full controller bindings and auto-switching Keyboard/Xbox/PlayStation HUD legend
- Add Undo, Gentle Hint, Par celebration banner, 3 nocturne tracks, Living Conservatory, Photo Mode, and Milestones

## 0.4.4 (2026-11-27)

- Conservatory garden builder: firefly jar, Garden shop, place/lift/move pieces, four garden sizes
- Rebuild Nightgarden project cleanly after v0.4.3 release

## 0.4.3 (2026-11-27)

- Sync generated Nightgarden project files
- Full-screen borderless Settings and Controls UI with clean frameless sliders
- Full-screen Rooms chooser, Main menu button, and working Conservatory hub shortcut
- Nightgarden: use full-screen scene darkness instead of height-0 region darkness (removes offset shade box)
- Nightgarden: open front diorama walls to eliminate wall-fade shade box and remove HUD chip borders
- Nightgarden: redo all 30 rooms as walled gardens with 0-100 difficulty scaling, add The Travers Conservatory hub, Herbarium, Par medals, and Elizabeth's dedication
- Botanical UI: scope panel rule to top-level boxes (fixes Full screen toggle) and fit Settings sliders inside rows

## 0.4.2 (2026-11-27)

- Nightgarden UI: full-screen editorial main menu, full-height pause drawer, hard corners, and borderless typographic items

## 0.4.1 (2026-11-27)

- Updater: use rate-limit-free github.com /releases/latest redirect and RELEASE.json instead of api.github.com (fixes 403)

## 0.4.0 (2026-11-27)

- Botanical UI plugin and Nightgarden custom conservatory UI (fireflies, brass plaques, SVG filigree, embossed keycaps)

## 0.3.0 (2026-11-27)

- UI revamp: add optional Studio UI theme for Tilewright editor and polish Nightgarden screens and HUD
- Release script: avoid shell splitting paths with spaces when invoking gh

## 0.2.1 (2026-11-27)

- Editor: add built-in in-app updater checking GitHub Releases, with download progress, SHA-256 verification, and one-click install

## 0.2.0 (2026-11-27)

- Update package-lock.json for @tilewright/plugin-room-camera
- Nightgarden: finish Chapters 4 and 5 (41 rooms), add sound effects and music, require Tilewright 0.2.0
- Nightgarden: five chapters (36 rooms), its own plate script, levels raised by one
- Nightgarden: a light-and-shadow puzzle game, its checks, and the Room camera plugin
- Web export: games for web browsers (itch.io, a website)
- UI animations keep a widget placed by its middle where it is
- Export splash: a studio picture and a Made with Tilewright card; a wipe animation for widgets
- Tile outline: a dark line along the edges of a tile's blocks where they meet air or another tile, none between its own blocks
- README shows Gravity Courier: the editor playing it mid-flip, and four of its rooms
- MIT license and a README for the repository
- UI: screens fade out when they close, and {host.dice.<screen>} gives a new 1-99 each time a screen opens

## 0.1.0 (2026-11-05)

- Docs index lists releasing.md, behaviours.md regenerated for the lantern post hint, the window-size text is in the list of fixed texts
- Versions: release script, installed-version check, a version in the editor and a project's engine requirement
- Lantern post: a hint setting, so a game can hang its own prompt over it instead of the "E: rest" text
- Prompts can follow the device: {host.pad}, {host.xbox}, {host.ps} and {host.switch}
- Menus: a ui_back action goes back like Esc, and ui_up/down/left/right move the choice like the move buttons
- UI fit: a style that makes a screen follow the window, an interface-size setting, and a window-size setting for exported games
- Exported games and "Run in a window" start again: the game page takes the door from api.ts instead of asking twice
- docs/behaviours.md: the melee attack's showSwing setting
- Animator.follow: plays whichever sprite the entity's Sprite names, so a script that swaps the picture swaps the animation
- Tile stairArt: a picture per way the stairs rise, drawn instead of the flat steps; tile art may name a frame (sprite#n) and the map is redrawn when it loads
- Melee attack: showSwing option turns the pale ground diamond off
- compat_flags.md: the samples have menuButtonsClose off
- The inventory and map buttons close the screens they open
- Update
- UI controls: map examples built in the designer (strategy overview with fog and units, a hand-drawn picture with pins from a table, a dungeon that fills in room by room); marker pieces are clickable
- UI controls: scrolling examples (carousel, credits roll, chat log, paged grid) built in the designer; page buttons go a page at a time; the end of the content is the last page; list sources can be typed in the designer; bound variables carry page, pages and count
- UI controls: e2e that no game screen shows a browser control at four screen shapes, and that the engine's long screens keep the chosen row in view
- UI controls: the Storytender parchment map and the corner minimap built in the designer and played with a pad; fog layers cover the part of the map they name; places carry their distance from where the player is; the inspector edits what happens when a widget is pointed at
- UI controls: styled slider and drop-down e2e (keys, pad, mouse, touch, four screen shapes); two thumbs that overlap pick the one that goes the way the pointer goes; Back belongs to an open list
- UI controls, step 5: plugin examples and starters for map layers, marker sources, fog rules and control parts; e2e for a long settings screen (keys, pad, mouse, touch, four screen shapes)
- UI controls, step 4: the designer's inspector for scrolling, sliders, pop-up lists, fields, tick boxes, tabs and the map; four starting styles; part picker; state previews; the canvas plays the project's flags; the engine's UI buttons join the game's controls through the plugin host
- UI controls, step 3: the Map widget (layers, fog rules, markers, navigation, actions, events, bindings) and the extension points for map layers, marker sources, fog rules and UI parts; UI input actions
- UI controls, step 2: the engine draws scrolling, sliders, pop-up lists and fields from parts (DOM, pointer, keys, pad, focus follows); smoke tests in the real editor
- Last for usage
- UI controls, step 1: the logic of scrolling and of sliders, pop-up lists, text and number fields, tick boxes, key bindings and tabs made of replaceable parts, behind the flags uiScroll and uiControls; nothing changes for a project without them
- Parchment UI kit: the real pages, built with general tools: a binder inventory, a parchment map with chapters and waypoints, a pause menu with Travel and Restart pages, a title whose New game picks a difficulty locked for the save, a heads-up display; a recipe for each; the Quick Action Change a player setting; choosing a widget with the keys runs its pointed-at actions
- Cleanup: state machines and behaviour trees leave the same record as every other logic (breakpoints, a What fired panel for all kinds), the case for not merging their executors, deprecated aliases documented, the leftover pack wording, and before/after numbers for startup, load, memory and export
- Assistant: plans with checkpoints (steps ticked off, stop between steps, back to the start of a step), and tools for the Console, a measured run, the whole-project check and the saved playthroughs; the project is saved quietly before a copy is taken; docs
- Assistant: what uses what (in the project index and a project_references tool), drawing with layers, editable shapes, SVG and fills that opens in the studio, draw_tile and tile_template for tiles that are painted with at once, and provider pictures that go through the tile import (cut, fitted to the iso template, colours matched)
- Assistant reads more of the project: PDFs as documents (or their text), BMP/PSD/Aseprite/SVG as PNG and big pictures made smaller with their size and colours in words, a search tool, pictures drawn from scenes, screens, conversations and tiles, sounds as levels and a waveform, MP3 length, loop points; tool results are checked before they go to the API
- Blocks tool: the hotbar remembers shape, way round and solidity, not only the tile; the ghost is drawn as the real stair or ramp
- Gravity in the editor and scripts: the turn time in scene settings, a picture for each way gravity pulls, the swept blocks in the debug view, a problem event for a bad gravity direction; the gravity room spec presses the buttons
- Timed gravity: a body turns over a quarter of a second and waits for room (flag timedGravity, off for older projects); saves keep which way gravity pulls; the nine templates' exported project.json hash gains the flag
- The plugin SDK is a deliberate list (about 240 names) that every plugin that ships is written against; the old whole-engine SDK is plugin-sdk/legacy; the package builds into a publishable folder; a plugin can say which older id it replaces
- Plugin manager: install from the hub, an explicit Update, which projects use a plugin, what stops working before one is turned off or removed, an offer to find a missing plugin, and an Inspector placeholder for the settings of a plugin that is not on
- A starter plugin for every extension point: npm create tilewright-plugin -- --starter <name> makes the matching example as a plugin of its own; --starters lists them; the starters are generated from the examples and tested
- Plugin platform: the Parchment UI kit is a plugin that ships (and exports), exports follow dependencies, first-party manifests name their editor parts, samples come from the manifest, the Last Storytender sample is format 2, the assistant is given every plugin tool
- Items, minigames and lighting belong to their plugins: kinds of data (api.dataKind, dataEditor), a carrier for what the player carries, full-screen modals, the plugins' own checks; AI folder is navigation; docs of plugins live with the plugins; e2e specs started with the test handles
- Collision layers the project names: a list in Project settings (collisionLayers in project.json), joined with the engine's and the plugins' for scripts and the Inspector's new Layer and Meets fields
- Lighting is a plugin's: the model of lights and shadows and the layer that draws the darkness moved into the lighting plugin; the renderer draws any screen layer a plugin adds (api.screenLayer, data in runtime.plugin); scripts ask isLit of the plugin; the SDK keeps the old names through its legacy list
- Defeat is asked of the plugins (api.defeatCheck): the engine no longer reads health; the combat plugin says an object is defeated when its health has run out
- The heads-up display's pieces belong to the plugins that own their data: a widget says it is a piece (hud), the interface layout lists the pieces of the plugins that are on, and the engine knows only messages and the project's own counters, bars and texts
- Core neutrality: the neutral test reads every text file and every test of the core, follows relative imports into plugins, and knows the reference game's other words; travel and autosave from plugins go through generic events (travel-request, the autosave flag); the reference game's checks and objects are tested with its plugin
- Compat: every project in the corpus is exported (files copied, scripts compiled, game.json written), the exported game is opened the way the player opens it and played with the same buttons as the project: the checkpoints must match
- Gravity diagnosis: skipped only when the owner's project or its Gravity Flip script is absent, never by what the walk finds
- Golden pictures: a missing one fails in CI instead of being written, a system with none says it skipped, and a workflow makes the Linux ones
- Compat corpus: six older samples as they were (format 1, no flags) and a project with no list of plugins, so the code older projects use stays tested
- Keys that the engine and its plugins share on purpose are not a warning of the project: older samples load without the new Controls warnings
- The rebuilt menus are checked against the old ones: the same presses played in 4cd481c and here, every difference listed with a reason; first row chosen on open, wrap-around, next-row navigation and left/right on choices (the menuKeys flag for screens made before); Continue gets the focus; keys listed with commas
- The first save of a project made in an older format keeps a copy of the old project file in .tilewright/backup-format-<n>, and the person is told
- Back closes a menu you made even when it does not take the buttons (flag backClosesMenus, on for new projects; the rule has a test for every combination of role, Back setting, takes-buttons and opens-on-start); a screen with the keyboard focus takes the interact press from the game
- The assistant always asks before deleting, changing plugins or using the network, even at the 'do it' level; a plugin cannot make its own tool skip the question by calling it read
- The assistant does not read or list files that may hold secrets (.env, *.pem, *.key, SSH and cloud credentials, .git); the person can add patterns in Project settings
- Picture-provider keys stay in the main process: a provider asks for a request with {{key}} and the main process makes it, to a host the plugin may reach, with the key blanked out of the answer
- Plugins from outside cannot reach the door to the computer: it is handed over once at startup, test handles exist only in tests, the main process works out who asks to run a program, a try-out in a worker and a watchdog keep a hanging plugin from freezing the editor; a hostile plugin test
- Gravity diagnosis test: skip when the owner's project no longer has the script it describes
- Blocks tool: a cell whose floor was taken out can be pointed at, so a block can be put back; nothing to take away there
- App logo: a block with a tiled top, drawn by scripts/make-icon.mjs; the installer, the zip and the exe use it
- Project format 2: the list of plugins is called plugins (packs in format 1, migrated); assistant tools list_plugins/set_plugins and the new screen fields; the Pack API is deprecated; manual says plugin and asset pack; perf numbers in the cleanup audit
- Link the cleanup audit
- Sandbox: a folder that is new may be written into, and a link to a folder above the project is still refused; the editor's specs know the pause row; dead exports removed; cleanup audit
- Assistant: pictures you attach, file and project index tools, drawing and picture providers, permission levels with plans and roll back, a cost limit per run, blocks and gravity tools, plugin tools
- Link the compatibility flags page; keep the cause of a refused path
- Assistant: a sandbox for every path (links, streams, device names), file readers (sounds honestly), project index and file tools
- PROGRESS, DECISIONS and a page for the compatibility flags
- The Parchment UI kit (a plugin that re-skins the game's screens), screen priorities, recipes for screens and plugins
- Re-baseline the code templates (the loaded game's health)
- Loading a save restores health (compat flag loadRestoresHealth, on for new projects); the designer offers the new fields
- Docs: screens that come with plugins
- The pause button is a visible Quick Action in new projects (compat flag pauseAction); the press that opens a screen is not also Back
- Keep the core neutral: the designer tests load the plugins through the editor's composition root
- Customize, compare and revert the plugins' screens in the UI designer; roles; the library keeps whole screens
- The game's own screens are ordinary designer screens: title, pause, inventory, map, save, load, settings, controls, travel and the heads-up display
- Screens by role, list sources (saves, controls, places, quick slots, plugin lists) and the requests screens can make
- Plugin platform docs: guide, every extension point, a test that keeps the api listed
- npm create tilewright-plugin, a test harness for plugins
- Exported games carry plugins other people wrote (game part only); the player has no editor parts
- Script API 1.2.0: collision layers by name, plugin layers included
- Plugins reach the Inspector, tiles, UI designer and export dialog
- Example plugins keep their starters out of the New project list
- Plugins in the editor: manager tab with approval, versions and missing plugins; panels, tools, import and export commands; sandboxed editor parts; end-to-end test
- Plugin store, manager, permission-checked editor view and a worker sandbox for the editor parts of plugins other people wrote
- Plugin loader with approval of exact code; one example plugin for every extension point
- Step 6: starters come from the plugins that need them; the reference game's sample ships with its plugin; templates are not defaults
- Units walking onto a hill under the block physics stand on the block they overlap (regression test); SDK surface baseline; e2e starters get the packs they were built with
- JSON import attributes for plugin manifests; the engine is one chunk in the editor build
- The core is neutral: no plugin imports, none of the reference game's words; assistant notes and wording
- Playbot: moves, strategies and bridges come from plugins; compat baselines re-taken for the controls check and the new-project default
- The screens seam: plugins provide the game UI factory, strings and autosave events; travel placement is core
- Plugin checks for the Problems panel
- Prefabs come from plugin editor parts; editor loads bundled plugins with their editor parts
- Core words and legacy plugin list: world-map unlock rules and checkpoints come from plugins
- Events and buttons come from the plugins that have them; core input is only the buttons every game has
- Behaviour tree and state machine models become core authoring formats; neutral-core test added
- First-party game modules move into plugin packages (combat, inventory, story, ai, lighting, storytender, turns, controls, sim, prebuilt screens) on the public SDK
- Scripts reach combat and story through plugin methods; plugin systems run at named stages
- Plugin-added groups for plates and zones, ghost layers for gates, echo layer out of the core
- Prep: story, lighting and interaction code split by owner
- lint
- Prep for plugin relocation: path walking, pickups and projectiles in their own files
- Plugin workspaces: SDK facade, bundled-plugins root, first-party plugin skeletons
- Plugin host: manifests, semver ranges, permissions, extension tables, crash records
- Gravity: pictures for other gravities, the fade seen in the real window, the owner's proposal kept out of git
- The gravity room: a sample of mixed blocks walked under every gravity by the bot, and the fixes it found
- Blocks tool, Minecraft style: face highlight and ghost, drag lines/walls/floors, Shift-drag boxes, right-click removes, middle-click copies, R turns, hotbar 1-9
- Block physics: bodies are boxes tested against every solid block, under gravity in any of six directions
- Gravity on walls, part 1: the fade rule that hid blocks wrongly, compat flags, the diagnosis
- compat: the ui-showcase sample's screens file gained the new Back fields when the editor saved it (intended)
- Back works on the screens you made: one press is handled by one screen
- Compatibility corpus: npm run compat records and checks every sample, template and the owner's projects
- .
- Update to packaging files.
- Regenerated tile sample link records
- Phase 2 summary in PROGRESS.md; the pit test points until the pointer is really over the pit
- A game with a player keeps needing one; templates are chosen by clicking the whole card
- Phase 2: decisions, known issues, samples and recipes, genre audit outcome
- Phase 2: exported genre samples run with no editor; 200 walking villagers hold 60 fps; villagers walk to the doorstep of solid buildings (they could not reach them before) and failed searches are cheap
- Phase 2: tile and props showcase (grass edge set, cliff, animated water with a shore, snow recolour, tree, window and guitar, library, a house from the library, a set and a code pack from the hub, credits); animations keep every frame when clipped, edge sets start from an animated tile, canopy fade can be read, library panels refresh together
- Phase 2: the community Asset Hub - self-hostable hub server (accounts, publishing, search, ratings, reports, moderation, code packs held back), Hub panel, licences and credits file for exported games, docs and hosting steps
- Phase 2: UI showcase sample (title, settings with sliders and key remap, pause, bound HUD, inventory grid with drag and drop; keyboard, mouse and gamepad); menus react to every simulation step, modal start screens sit on top
- Phase 2: real-time strategy sample (box select, orders, mine, barracks, enemy camp) built in the editor and won by the playbot
- Phase 2: point-and-click sample (verbs, hotspots, a conversation, an item, a locked door) built in the editor and played by the playbot
- Phase 2: tower defence sample (waves from a table, road, build menu, archer towers and cannons, upgrade, lives and gold) built in the editor and won by the playbot; towers can hurt the enemy side; more event choices for simulation events
- Phase 2: roguelike sample (seeded dungeon each run, loot rolled from a table, permadeath and new run, goal), roll-a-table action, scene-starts condition, generated objects keep their prefab tags, checker fixes, smarter bot turns
- Phase 2: colony builder sample (build menu from a table, producers, villagers, speed-up clock, goal of 20 people) built in the editor and finished by the playbot; resources made by producers are known to the checker; build menu buttons choose their own row
- Remove debugging spec
- Phase 2: tactics sample built in the editor and played by hand and by the playbot; quick clicks and key taps are no longer lost between frames; hearts text fixed
- Phase 2: PointerBot - the playbot plays with a mouse, screens and turns
- Phase 2: genre templates (action adventure, tactics, builder, roguelike, point and click), assistant tools for packs, tables, variables, procedural maps and interface screens, mocked four-genre test
- Phase 2: personal asset library - packs, versions, folders and tags, link or copy, pack files, Library panel
- Phase 2: tile studio (presets, guides, tiling preview, tile properties, animated tops, side art, variants, 47-piece edge sets, recolour, slicing), tall props with fading canopies and scatter with spacing, wall and floor attachments, structures (box select, fill, hollow, copy, save, place turned)
- Phase 2: UI designer (screens, widgets, layout, states, animations, bindings picker, UI prefabs, lists and grids with drag-and-drop, minimap, hand, turn bar, focus order, screen flow, in-world UI), interface runtime, table edits in saves, legacy packs for old projects
- Phase 2: one logic system at three levels - quick actions, wires through event/action/logic nodes with live glow, and a Blueprint-style graph; conversion to and from event sheets, breakpoints, problem fixes, docs and tests
- Phase 2: simulation helpers (producers and resources, calendar with day/night and seasons, wave spawner from a table, path follower, utility-agent villagers, cellular automata), docs and tests
- Phase 2: procedural maps (rooms and corridors, caves, islands, towns), scatter rules, seeds and new runs, the Generate panel
- Phase 2: tiles are drawn in chunks near the camera so very large maps open at once
- Phase 2: block-by-block cells (gaps, arches, per-face tiles), their physics, drawing, the Blocks tool with slicing and x-ray
- Phase 2: the pointer as game input, four isometric views, control schemes (click to move, hotspots, grid cursor, RTS selection with flow-field crowds, camera rig, builder with ghost footprints)
- Phase 2: the scene clock (real time, pause, 2x-8x, by turns) and the turn-based pack: queue, action points, grid movement, attacks with height advantage, unit AI
- Phase 2: data tables, custom components and behaviours, custom events, shared value names with arithmetic, Data panel
- Phase 2: packs and the plugin API; Storytender mechanics and the engine's modules are packs; an empty project has nothing in it
- Phase 2 step 1: genre audit
- Final pass: docs, known issues, project settings button in the Inspector, steadier story deletes and e2e workers
- Title screen, project settings, controls editor, interface layout and theme editor, assistant tools for them
- Inline text formatting in conversations, choices and messages
- Assistant: tools for minigames, skins, the world map, the sound mix, single event rows and prefabs
- Sprite studio: turn by any angle and scale a selection
- Undo and redo for story edits, as steps of the same history
- Tile art: sprites and imported PNGs cover the top of tiles
- Puzzle solver: searches echo, plate, lever and crate plans by playing them with the player's buttons
- Lantern fuel (light as a resource with a HUD bar) and event blocks for echoes, light and word puzzles
- World map: a drawn map editor (Story -> Map) and a map screen in the game with travel
- Behaviour trees with an editor, ranged enemy attacks, hearing muffled by walls, guards keeping apart
- Mixer: buses with a voice bus and ducking, per-sound settings and variants, music loop points, sounds that come from a place
- Vector layers in the sprite studio: rectangles, ellipses and paths that stay editable
- Per-height collision: blockers that cover only some levels, overlay seen at any height
- Minigames: timing bar, repeat the pattern, match the pairs
- Cosmetic skins, assistant story tools
- State machines for enemies and bosses, with a graph editor
- Hot reload while playing, and the game in a window of its own
- Dialogue graph canvas and cutscene timeline
- docs: fix a damaged line in the recipes
- Localization (language files, Translations dialog) and video settings
- Autotiling with a visual rule editor, and Walls / Decoration / Lights layers
- PROGRESS: final summary (seven acceptance criteria, what is weak, what next)
- M14 (part 2): sound and music engine, hit feel (hit-stop, shake, particles), event actions, sound assets, sample game
- M14 (part 1): tutorial, generated reference docs and recipes, accessibility settings, golden pictures, determinism and speed checks
- M13: acceptance slice built through the UI and finished by the playbot; multi-scene bot with fighting, bridges in the checks, gates in a row, later-room crate puzzles
- M12: export to a standalone game (runtime copy, game shell, compiled scripts, crash screen and log), export dialog with project checks, BUILDING.md, CI build job
- PROGRESS: tick the Explain / Fix buttons
- M11: Claude assistant (main-process SDK client, keychain key storage, validated tools, approved changes as single undo steps, mock-API tests)
- M10: code window (Monaco, script behaviours, breakpoints, watch, convert events to code)
- M9: puzzle checks (bypass, soft-lock), project check, crash reports, debug overlays and speed meter, the playbot and playthroughs
- M8: story systems - Story panel (items, dialogues, cutscenes), game UI and pause menu, saves, scene travel, remapping and gamepad, hub-and-cave e2e sample
- M8 (part 1): dialogue graphs, items and inventory, cutscene timeline, save/load format, checkpoints, portals, NPCs, gamepad input, freeze/scripted modes
- M7: A* pathfinding, health and combat (quill, dodge), patrol/vision/chase guards, boss phases, HUD, patrol path tool, e2e stealth and boss sample
- Fix flaky e2e specs: pause through the store while stepping, wait for the async save
- M6: echoes, lighting with shadows, light sensors, growing objects, sentence stones, formattable text blocks, two e2e samples
- M5: no-code logic - behaviours, signals and wires, event sheets, prefabs with overrides, platforms, plate/gate/crate sample e2e
- M4: sprite studio, animation system, sprite sheets, Aseprite/PNG import, tweens, animated sprites in the world
- M3: editor shell, world painter, project manager, undo/redo, play-in-editor, tools, validators, e2e built-through-the-UI sample
- Fix unused constant in M2 e2e spec (lint)
- M2: heights, stairs/ramps, cliffs, pits, bridges, ledges, triggers, colliders, occlusion fade, multi-level sample
- M1: runtime core - iso math, ECS, fixed timestep, input, camera, depth sort, Pixi renderer, walking-square sample
- M0: verified Electron smoke test, update progress and known issues
- M0: monorepo scaffold, tooling, Electron shell skeleton, state docs, CI

