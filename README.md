# Tilewright 3D

**Build 3D, 2.5D/HD-2D, and 2D isometric games without writing code — and write TypeScript whenever you want more.**

Tilewright 3D is a free, open-source game engine and all-in-one studio for **Windows** and **Linux**. Build 3D worlds with a Godot-style Scene Tree, drop in characters or 3D models, drive them live with **built-in offline AI Face & Body Motion Capture**, turn 2D sprites into rigged 3D characters, wire up gameplay with no-code behaviors and event sheets, press Play, and export a standalone game anyone can run.

> **Latest Release:** `v0.11.0` — Native installers & portable builds available for **Windows** (`.exe` / `.zip`) and **Linux** (`AppImage` / `.tar.gz`) on the [Releases page](https://github.com/calebwilsonit-tech/TileWright/releases).

![The Tilewright Home hub](docs/images/home-hub.jpg)

![The Tilewright studio editor with 3D viewport, grouped Tools menu, and live Custom GLSL preview](docs/images/editor-studio-ui.jpg)

![The Tilewright editor playing Gravity Courier](docs/images/editor-gravity-courier.png)

*Tilewright combines a clean studio viewport, Scene Tree, Inspector, Sprite & Tile Studios, UI Designer, and built-in Playbot/diagnostics — supporting both full 3D worlds and 100% of original 2D isometric Tilewright projects.*

---

## Assets made by the engine

Tilewright and its AI (in-editor or via MCP) can build game-ready 3D assets themselves — either procedurally by script or with optional local GPU models — with automatic 3-tier LOD triangle reduction across characters, creatures, vehicles, weapons, props, vegetation, buildings, and terrain.

![Studio render of the rally car](docs/images/rally-car-studio.jpg)

![The rally car driving on sand in the Tilewright editor](docs/images/rally-car-in-editor.jpg)

With the optional local models installed, the engine also makes whole characters on your own graphics card, with a 55-bone skeleton, 52 ARKit face shapes, separate fingers, and walk, run and idle clips:

![A character made locally by Tilewright, seen from four sides](docs/images/local-character.jpg)

Clothes go on and come off in the editor and in a running game:

![A dressed character in the Tilewright engine, standing, turning and walking](docs/images/outfits.jpg)

Trees and shrubs get layered alpha-tested leaf cards, volumetric canopy normals, automatic GPU wind motion, and 3-tier LODs whether generated locally or by script:

![A gnarled oak tree and bushy berry shrub made with Tilewright botanical foliage and LODs](docs/images/vegetation.jpg)

---

## Highlights

### Full 3D Game Engine (No-Code + Code)
- **Scene Tree, Gizmos & Prefabs:** Hierarchical 3D node tree with `Shift+Click` multi-select, subtree duplication, reusable 3D Prefabs, interactive Move/Rotate/Scale gizmos with grid & surface snapping, and clean collapsible inspector panels.
- **3D Physics, Vehicles, NavMesh & Spatial Audio:** Box/Sphere/Capsule/Mesh colliders, rigidbodies, trigger volumes, raycasting, 3D vehicle suspension physics with rest stability and dynamic dirt painting (including the **Desert Rally** starter), multi-level 3D NavMesh A* pathfinding, and Web Audio HRTF 3D spatial sound.
- **Cameras & Gameplay Behaviors:** Orbit/Fly editor cameras plus FPS mouse-look, TPS spring-arm wall-avoidance, non-isometric Top-Down, 2.5D Side-Scroller, and HD-2D cameras, paired with ready-to-use 3D gameplay behaviors (controllers, shooters, projectiles, NavAgents, state machines).
- **Modern Visuals, Realism Kit & Automatic Wind:** Full PBR texture maps (Albedo, Normal, Roughness, Metalness, AO, Emissive) with a built-in material texture picker, stylized shaders (`Toon`, `Hologram`, `Water`, `Fresnel Glow`, `Custom GLSL` with live compile-before-apply), 1-click **"Make it realistic"** lighting/sky/IBL/shadows, automatic GPU wind motion for hair, foliage, and clothing, Post-Processing (Unreal Bloom, Vignette, Color Grading, Chromatic Aberration), sculptable heightmap **3D Terrain**, animated **3D Water**, and GPU-instanced **Scatter** foliage/props.
- **IK, Outfits & Bone Sockets:** 2-bone limb IK, head look-at IK, foot-planting IK, swappable runtime outfits, and bone sockets for attaching weapons, hats, or props to any character bone.

### Built-in AI Face & Body Motion Capture, Video-to-Animation & 3D Animator
- **100% Offline MediaPipe Tracking:** Captures 33 3D body joints, 478 face landmarks, 52 ARKit facial blendshapes, head pose, and hand landmarks right from your webcam — including live preview and retargeting onto 55-bone generated characters — with no external services required.
- **Video-to-Animation Clips:** Turn `.mp4` or `.webm` videos into trimmed, seamless SLERP-looped character animation clips right from the AI assistant or MCP (`video_to_animation`).
- **Three Capture Modes + Voice Sync:** Record **Full (Face + Body)**, **Body Only**, or **Face + Voice** (synced microphone audio for one-off monologues and dialogue clips), combine takes in the **Track Merger**, and crossfade animations smoothly with SLERP blending.
- **Depth & Anti-Jitter Solver:** Far-range head tracking, scale-normalized depth, 2D foreshortening arm depth reconstruction, continuity-preserving limb solver, visibility gating, and spike rejection.
- **3D Keyframe Animator:** Create pose and action clips without code using limb sliders, L/R mirror, hand prop previews (pistol, rifle, sword), starter templates, and live webcam pose stamping.

### Redesigned Studio UI & Local MCP
- **Modern Studio Workspace:** Redesigned Home hub with real 3D project thumbnails, grouped Tools menu, drag-resizable docks with persistent named layouts, keyboard-accessible navigation, and unified Light/Dark themes.
- **Checked TypeScript Project Scripting:** Shared checked module graphs between Play and exported games, with typed 2D/3D APIs and live reload.
- **Local MCP for AI Clients:** Edit the open scene, generate 3D assets and animations, write and check scripts, drive Play, and capture screenshots from Claude Code, Codex, or other MCP clients. [MCP setup](docs/MCP.md)

### Mix 2D & 3D + Turn 2D Sprites into Rigged 3D Characters
- **HD-2D, Top-Down & 2.5D Side-Scrollers:** Place live **Sprite Studio** animations directly into 3D scenes (`Sprite3D` billboards, cards, or ground decals with crisp pixel art and silhouette shadows) and map **Tile Studio** art onto 3D blocks. Includes built-in **2.5D Side-Scroller** and **HD-2D Top-Down** starter templates.
- **2D Sprite → Rigged 3D Character:** Convert any Sprite Studio drawing or PNG image into a smooth inflated 3D (*Monster Mash*-style) or chunky voxel 3D character with an auto-generated 17-bone humanoid skeleton — immediately compatible with live AI Mocap, 3D Keyframe Animator, IK, bone sockets, and 1-click `.GLB` export.

### 3D Models, Self-Avatars & External AI/Code Hot Reload
- **Wide 3D Format Support:** Drag-and-drop or import via HTTPS URL: **`.glb`**, **`.gltf`**, **`.vrm`**, **`.fbx`**, **`.obj`**, **`.stl`**, and **`.ply`** — with auto-scaling, ground alignment, and Ready Player Me ARKit blendshape support.
- **"Put Myself in Game":** 1-click Webcam Face Scan self-avatar and stylized humanoid presets.
- **Live External-Edit Hot Reload:** Edit project scenes, JSON, or scripts from external tools (like Claude or VS Code) and watch the open Tilewright editor reload your changes automatically.
- **Local MCP for AI clients:** Edit the open scene, write and check scripts, drive Play, and capture screenshots from Claude Code or Codex. [MCP setup](docs/MCP.md)

### Built-in 3D Optimization Engine
- **Quality-Preserving Mesh Simplifier:** Per-object and global triangle-reduction sliders right in the Inspector.
- **Distance LOD & Culling:** Configurable 3-tier distance LOD, spatial chunked TileMap culling, frustum + distance + software occlusion culling, 1-click performance presets, live Stats HUD, LOD Heatmap, and Frozen Culling Frustum visualizer.

### Every Original 2D Isometric Feature Intact
- **6-Direction Gravity:** Walk on floors, walls, and ceilings with automatic sprite orientation ([blocks and gravity](docs/blocks-and-gravity.md)).
- **No-Code + Code:** Behaviors, event sheets, wires, logic graphs, and TypeScript scripts with breakpoints ([logic](docs/logic.md), [code window](docs/code-window.md)).
- **Complete Studio:** Sprite Studio, Tile Studio, UI Designer (menus, HUDs, inventories, maps), dialogue, cutscenes, sound/music, Playbot automated testing, built-in AI assistant, Plugin SDK, and 1-click standalone game export.

![Four rooms of Gravity Courier](docs/images/gravity-courier-rooms.png)

*Rooms from **Gravity Courier**, a 60-room gravity puzzle game built in Tilewright.*

---

## Download & Install

Grab the latest pre-built binaries from **[GitHub Releases](https://github.com/calebwilsonit-tech/TileWright/releases)**:

### Windows
- **Installer (recommended):** Download `Tilewright-<version>-win.exe` and run it.
- **Portable:** Download `Tilewright-<version>-win.zip`, extract, and run `Tilewright.exe`.

### Linux
- **AppImage (recommended):** Download `Tilewright-<version>-linux.AppImage`, make it executable, and run:
  ```bash
  chmod +x Tilewright-*-linux.AppImage
  ./Tilewright-*-linux.AppImage
  ```
- **Tarball:** Download `Tilewright-<version>-linux.tar.gz`, extract, and run `./tilewright`.

---

## Build from Source

Requires **[Node.js](https://nodejs.org) 20+** and **[Git](https://git-scm.com)**.

```bash
git clone https://github.com/calebwilsonit-tech/TileWright.git
cd TileWright
npm ci
npm run build
npm run start -w @tilewright/editor
```

### Development & Packaging

```bash
npm run dev         # Start editor with live reload
npm run dist:win    # Build Windows NSIS installer (.exe) and portable .zip
npm run dist:linux  # Build Linux AppImage and .tar.gz
```

> Run `npm run build` again before using **Run in a window** or **Export**, since those use the built standalone game player. See [BUILDING.md](docs/BUILDING.md) for packaging details.

---

## Documentation

Full documentation lives in [`docs/`](docs/README.md):

| I want to... | Read |
| --- | --- |
| Learn the editor | [editor.md](docs/editor.md) |
| Browse all built-in behaviors | [behaviours.md](docs/behaviours.md) |
| Browse all event sheet blocks | [event-blocks.md](docs/event-blocks.md) |
| Make something specific (a lever door, a boss...) | [recipes.md](docs/recipes.md) |
| Design menus and HUDs | [ui-designer.md](docs/ui-designer.md) |
| Make a 3D scene look realistic | [realism.md](docs/realism.md) |
| Connect external AI clients via MCP | [MCP.md](docs/MCP.md) |
| Draw sprites and tiles | [sprite-studio.md](docs/sprite-studio.md), [tile-studio.md](docs/tile-studio.md) |
| Export a standalone game | [export.md](docs/export.md) |
| Write a plugin | [plugins/](docs/plugins/README.md) |
| Understand the runtime & physics | [runtime.md](docs/runtime.md), [physics.md](docs/physics.md) |

---

## Project Layout

| Folder | What is in it |
| --- | --- |
| `packages/runtime` | Core engine: 3D & 2D renderers, physics, NavMesh, spatial audio, IK, Sprite→3D, AI mocap, saves |
| `packages/editor` | Electron studio editor and standalone exported game player |
| `packages/behaviors` | Built-in 3D, 2.5D, and 2D behaviors, event blocks, and TypeScript scripting API |
| `packages/plugins/*` | Bundled plugins shipped with Tilewright |
| `packages/plugin-sdk`, `packages/create-tilewright-plugin` | SDK and scaffolding for custom plugins |
| `packages/exporter`, `packages/playbot`, `packages/assistant` | Standalone exporter, automated playbot, and in-editor AI assistant |
| `samples/` | Playable sample games across genres |
| `e2e/` | End-to-end Playwright tests driving the real editor |
| `docs/` | Engine and editor documentation |

---

## Testing

```bash
npm test            # Unit & integration tests (vitest)
npm run typecheck   # TypeScript type-checking across all workspaces
npm run test:e2e    # Builds the editor, then runs Playwright E2E tests
```

---

## Contributing

Bug reports, ideas, and pull requests are welcome — open an issue describing what you saw or would like to see. If you build a game with Tilewright 3D, please share it!

## License

[MIT](LICENSE). You can use Tilewright for anything, including commercial games; just keep the license notice with copies of the engine's code.
