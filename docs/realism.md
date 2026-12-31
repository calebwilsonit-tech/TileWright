# Realism: twelve techniques, one prompt

"Make it realistic" tells an AI (or an engine) almost nothing. Naming the techniques does. This page has the prompt, and where each technique lives in Tilewright.

![The Desert Rally starter with everything off, and with everything on](images/realism-before-after.jpg)

**The built-in assistant** can do this: ask it to make the scene realistic. It reads the scene's lighting and materials (`get_3d_look`) and sets any of the twelve (`make_realistic`), as one change you can undo.

**Quick start:** new project, **Desert Rally (realism showcase)**. Or, in any 3D scene, select nothing and press **Inspector -> Realism -> Make it realistic**. It is one undo step, and it keeps your colours, your sun and your terrain.

## Wind in a 3D scene

Deselect all objects and open **Inspector → 3D World Environment**. The editor previews the breeze and Play pauses it with the game. Strength ranges from 0 (calm) to 2, direction runs from 0° (+X) through 90° (+Z) to 360°, and turbulence ranges from 0 to 1. Scenes without wind settings use 0.25, 35° and 0.4. Rain has its own drift setting.

Automatic motion uses the mesh and material names, generated hair and garment metadata, and cutout foliage. Name imported parts separately, for example `Bark` and `Leaves`. The top of hair and cloth stays pinned, while plants stay pinned at the bottom. Fitted shirts and jackets move less than capes. Give fabric enough vertices along its length to bend. The effect runs on the GPU and leaves collision shapes unchanged.

On a mesh, **Wind motion** can force **Hair**, **Cloth** or **Foliage** on the whole object, or disable it. **Wind scale** multiplies its response from 0 to 3. Use **Off** for a masked decal classified as foliage. For a custom vertex shader, use Three.js’s `transformed` position and `#include <project_vertex>` to receive wind.

The assistant and MCP share `get_3d_look` and `set_3d_environment`. Mesh edits use `windMode` and `windScale` in `update_3d_node`. A script can change the weather with `game.look3d({ windStrength: 1, windDirection: 90, windTurbulence: 0.7 })`. Each call replaces the previous look. Use `game.look3d(null)` to restore the scene.

## The twelve

| # | Technique | What it does | In Tilewright |
| --- | --- | --- | --- |
| 1 | Procedural noise | Turns flat colour into sand, rock, rust | Object: Realism -> **Procedural surface**, `material.surface`, `surfaceScale`, `surfaceColor`. Terrain: **Ground surface**, `env3d.terrain.surface` |
| 2 | Normal mapping | Cuts cracks and ripples without triangles | **Relief**, `material.surfaceBump` (or your own `normalMapAsset`) |
| 3 | Roughness map | Splits chrome from rust | **Roughness noise**, **Rust amount**, `material.surfaceRoughness`, `surfaceWear` (or `roughnessMapAsset`) |
| 4 | Ambient occlusion | Darkens gaps and contact points | Scene: Realism -> **Ambient occlusion**, `env3d.ambientOcclusion` |
| 5 | Soft directional shadows | Puts things on the ground | **Shadow softness**, `env3d.shadowSoftness` |
| 6 | Subsurface scattering | Sun shines through flags, leaves, wax | Object: **Light through (SSS)**, `material.subsurface`, `subsurfaceColor` |
| 7 | Planar reflection | Shows the scene again in the water | Terrain & Water -> **Reflections**, `env3d.water.reflections`, `reflectionStrength`, `reflectionQuality` |
| 8 | Water caustics | Rippling light on sunken things | **Caustics**, `env3d.water.caustics`, `causticsStrength` |
| 9 | Fresnel rim light | Traces the silhouette | Object: **Rim light**, `material.rimStrength`, `rimColor`, `rimPower` |
| 10 | Volumetric fog | Dust with depth and sun shafts | **Volumetric fog**, `env3d.volumetricFog` |
| 11 | Emissive bloom | Makes fire burn | **Emissive strength** on the object, **Bloom** in Post-Processing |
| 12 | ACES filmic tone mapping | Rolls bright light off instead of clipping | **Tone mapping**, `env3d.toneMapping` |

## The prompt

For Claude Code (or another coding AI) in any 3D project. Fill in the first line.

```text
Make this 3D scene look realistic: [SCENE, e.g. a desert car race at golden hour].
Do not change gameplay, camera, models or layout. Change only materials, light and post-processing.

Add these twelve techniques in this order. After each one, render the same camera angle with it off and on, look at both
pictures, and fix it before going on if the difference is wrong or cannot be seen.

SURFACES (generated in the shader from one shared height field, so colour, relief and roughness line up; no image files)
 1. Procedural noise: layered 3D noise in object space, in metres. Wind ripples and grain on sand, uneven sediment beds on rock,
    patches of rust on paint. Fade octaves finer than a pixel so nothing shimmers.
 2. Normal mapping: bend the normals by the slope of that height field, for ripples, cracks and pitted rust.
 3. Roughness map: vary roughness from the same field. Bare metal 0.1-0.2, paint 0.35, rust and sand above 0.9; rust is not metallic.

LIGHT
 4. Ambient occlusion: screen-space (GTAO), radius about 1 m, denoised. Dark under the car, in wheel arches, where rocks meet sand.
 5. Soft directional shadows: one low sun, 2048 shadow map, blurred edges, no acne, no floating objects.
 6. Subsurface scattering: thin cloth and leaves glow in their own saturated colour when the sun is behind them.
 7. Planar reflection: draw the scene from a camera mirrored in the water plane with a clip plane; ripple the lookup; strongest at
    grazing angles. Things above the frame must still appear in the water.
 8. Water caustics: animated bright cells multiplied into the SUNLIGHT on surfaces below the water line only, fading with depth.
    Shadowed areas get none.
 9. Fresnel rim light: a thin warm edge on silhouettes, pow(1 - N.V, 3), subtle.

AIR AND CAMERA
10. Volumetric fog: ray-march to scene depth. Density falls with height and drifts; the sun scatters forward through it; sample the
    shadow map at each step so cliffs cut real shafts.
11. Emissive bloom: flames and lamps emit well above 1.0 in HDR; bloom threshold about 1.0, so only they and sun glints glow.
12. ACES filmic tone mapping: render everything in linear half-float HDR and tone map ONCE, last. No clipped whites or crushed blacks.

RULES
- Order of passes: scene -> ambient occlusion -> fog -> bloom -> colour grade -> tone mapping and sRGB.
- Each technique has its own on/off switch and strength, and is off by default for existing content.
- With everything off, the picture must be identical to before, pixel for pixel. Prove it.
- Report the frame time with everything off and on, and which technique costs the most.
```

### For a Tilewright project

Tilewright already has the techniques, so an AI only has to set them. Open the project folder in Claude Code while the editor is open; the editor reloads the scene when the file changes.

```text
Make scenes/main.scene.json in this Tilewright project look realistic: [SCENE, MOOD, TIME OF DAY].
Edit only env3d and the mesh3d.material of entities. Keep every id, transform, behaviour and wire.

In env3d (colours are decimal numbers, 0xRRGGBB):
- low warm or cool sun to suit the mood: sunColor, sunIntensity 3-4, sunX/sunY/sunZ (the direction the light comes from)
- ambientIntensity about 0.35, so shadows stay dark; matching skyColor, horizonColor, fogColor
- "shadows": true, "shadowSoftness": 3, "toneMapping": "aces", "fogEnabled": false
- "ambientOcclusion": {"enabled": true, "intensity": 1, "radius": 1.2}
- "volumetricFog": {"enabled": true, "density": 0.014, "heightFalloff": 0.18, "sunScatter": 1, "noise": 0.5}
- "postProcess": {"enabled": true, "bloomEnabled": true, "bloomStrength": 0.4, "bloomThreshold": 1}
- if there is terrain: "surface": "sand" | "rock" | "dirt"
- if there is water: "reflections": true, "caustics": true, "waveHeight" at most 0.05 for a mirror

In each mesh3d.material, choose by what the object is:
- stone: "surface": "rock", "surfaceBump": 1.1, "roughness": 0.95
- old painted metal: "surface": "rust", "surfaceWear": 0.4, "metalness": 0.45, "roughness": 0.35, "rimStrength": 0.35
- bare metal: "metalness": 1, "roughness": 0.15
- cloth and leaves: "subsurface": 1.6, "subsurfaceColor": a brighter version of the colour
- fire and lamps: "emissive" and "emissiveIntensity": 3 to 5
```

## Beams you can see

A **spot light** with **Visible beam** above 0 (`light3d.beam`) shows its cone in volumetric fog: a lighthouse, a torch in mist, headlights. On water with reflections it also lights the patch it falls on. A spot light shines down its own -Y, so an X rotation of 90 points it along -Z. Up to three beams show at once, and objects do not cut shadows into them.

## Rain

**Rain** in the 3D World Environment's Realism card (`env3d.rain`: `enabled`, `drops`, `speed`, `wind`, `opacity`, `color`, `nearest`) falls around the camera in one draw call. Walls and roofs hide the rain behind them, but it does not know what is under a roof: set **Dry around the camera** to the size of the room the player stands in. A script can start it during play with `game.look3d({ rain: { enabled: true, wind: 8 } })`.

## Your own models

An imported model is scaled to a person, centred and stood on the ground, which suits characters. For buildings and scenery tick **Keep the model's own size and origin** (`mesh3d.modelOwnSize`). Models that carry the same picture share one copy of it on the graphics card.

## What it costs

Everything is off until you turn it on, and a scene that uses none of it draws exactly as before.

- **Reflections** draw the scene a second time. `reflectionQuality: 0.5` makes that picture four times smaller.
- **Volumetric fog** and **ambient occlusion** work per screen pixel: lower **Pixel Ratio Cap** (Performance) first on a slow graphics card.
- **Procedural surfaces** cost more per pixel than an image, and need no files or memory.

## Limits

- Light through a thin object ignores shadows from other objects: a flag in a tunnel still glows if the sun is behind it.
- Fog shafts and soft shadows reach as far as the sun's shadow map (56 m around the middle of the map). Beyond it the fog is simply lit.
- Surfaces, rim light and light-through work on the **Standard PBR** shader preset. On an imported model they are added to its own materials.
- Reflections are of one flat water plane per scene; water painted as tiles does not reflect.
