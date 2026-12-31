import { z } from 'zod';
import { Environment3DSchema } from '../../runtime/src/render3d/types';
import type { ToolSpec } from './tools';

const name = z.string().trim().min(1).max(120);
const ref = name.describe('A node ID or unique name from list_3d_nodes.');
const asset = z.string().min(1).max(400).describe('Path from the open project folder, such as assets/models/runner.glb.');
const color = z.number().int().min(0).max(0xffffff).describe('RGB color as a decimal integer (0 to 16777215).');
const unit = z.number().min(0).max(1);
const coord = z.number().min(-100_000).max(100_000);
const size = z.number().positive().max(10_000);
const scalar = z.number().min(0).max(1_000_000);
const vec3 = z.strictObject({ x: coord, y: coord, z: coord });
const transform = z.strictObject({
  ...vec3.shape, rx: coord, ry: coord, rz: coord,
  sx: z.number().min(0.001).max(1000), sy: z.number().min(0.001).max(1000), sz: z.number().min(0.001).max(1000),
}).partial().describe('XYZ position in meters (Y up), XYZ Euler rotation in degrees, and XYZ scale. Values are local when parented.');
const material = z.strictObject({
  color, emissive: color, emissiveIntensity: z.number().min(0).max(5),
  roughness: unit, metalness: unit, opacity: unit, transparent: z.boolean(),
  wireframe: z.boolean(), doubleSided: z.boolean(), flatShading: z.boolean(), castShadow: z.boolean(), receiveShadow: z.boolean(),
  textureAsset: asset, normalMapAsset: asset, roughnessMapAsset: asset, metalnessMapAsset: asset, aoMapAsset: asset, emissiveMapAsset: asset,
  normalScale: z.number().min(0).max(3), uvRepeatX: coord, uvRepeatY: coord, uvOffsetX: coord, uvOffsetY: coord,
  envMapIntensity: z.number().min(0).max(3), shaderPreset: z.enum(['standard', 'toon', 'hologram', 'water', 'fresnelGlow']),
  surface: z.enum(['none', 'sand', 'rock', 'rust', 'dirt']), surfaceScale: size, surfaceColor: unit,
  surfaceBump: z.number().min(0).max(2), surfaceRoughness: unit, surfaceWear: unit,
  subsurface: z.number().min(0).max(3), subsurfaceColor: color, rimStrength: z.number().min(0).max(3), rimColor: color, rimPower: z.number().min(1).max(8),
}).partial();
const mesh = z.strictObject({
  shape: z.enum(['box', 'sphere', 'cylinder', 'capsule', 'cone', 'plane', 'torus', 'humanoid', 'creature', 'spriteRig', 'gltf', 'empty']),
  w: size, h: size, d: size, radius: size, segments: z.number().int().min(3).max(128), visible: z.boolean(),
  modelAsset: asset, modelOwnSize: z.boolean(), modelClip: name, material,
  outfit: z.array(asset).max(16).describe('What a gltf character wears: .garment.json files from list_garments, in any order. The whole list, so leave one out to take it off and send [] to undress to the underwear, which is part of the body. One garment for each slot; each must fit this model (fit_garment).'),
  windMode: z.enum(['auto', 'off', 'foliage', 'hair', 'cloth']), windScale: z.number().min(0).max(3),
  meshQuality: z.number().min(0.1).max(1),
  creature: z.strictObject({
    archetype: z.enum(['quadruped', 'avian', 'arachnid']),
    bodyColor: color, accentColor: color, eyeColor: color,
    scale: z.number().min(0.25).max(4), legLength: z.number().min(0.5).max(2), tailLength: z.number().min(0.25).max(2.5), wingSpan: z.number().min(0.5).max(2.5),
  }).partial(),
  spriteRig: z.strictObject({ spriteAsset: asset, backSpriteAsset: asset, style: z.enum(['inflated', 'voxel']), puffiness: unit, resolution: z.number().int().min(20).max(64), pixelArt: z.boolean(), autoRig: z.boolean(), chibiMode: z.boolean(), height: size }).partial(),
}).partial();
const light = z.strictObject({
  kind: z.enum(['directional', 'point', 'spot', 'hemisphere', 'ambient']), color, groundColor: color, intensity: scalar,
  distance: scalar, decay: z.number().min(0).max(8), angle: z.number().min(5).max(85), penumbra: unit, castShadow: z.boolean(), enabled: z.boolean(),
  beam: z.number().min(0).max(5),
}).partial();
const camera = z.strictObject({
  projection: z.enum(['perspective', 'orthographic']), fov: z.number().min(1).max(179), near: size, far: size, zoom: size,
  orthoSize: size, active: z.boolean(), followMode: z.enum(['fixed', 'thirdPerson', 'firstPerson', 'isometric', 'orbit', 'topDown', 'sideScroller', 'hd2d']),
  targetTag: name, offsetX: coord, offsetY: coord, offsetZ: coord, lookAtHeight: coord, smoothing: scalar,
  lookAhead: scalar, mouseLook: z.boolean(), pauseOnRelease: z.boolean(), mouseSensitivity: scalar, minPitch: coord, maxPitch: coord,
  springArmCollision: z.boolean(), springArmRadius: size, followHeading: z.boolean(), headingDamping: scalar,
}).partial();
const body = z.strictObject({
  mode: z.enum(['static', 'dynamic', 'kinematic']), mass: z.number().positive().max(100_000), gravityScale: z.number().min(-20).max(20),
  drag: scalar, bounciness: unit, friction: unit, lockRotation: z.boolean(),
  vx: coord, vy: coord, vz: coord, wx: coord, wy: coord, wz: coord, angularDrag: scalar, ccd: z.boolean(),
}).partial();
const collider = z.strictObject({
  shape: z.enum(['box', 'sphere', 'capsule', 'cylinder', 'convex', 'trimesh', 'heightfield']), w: size, h: size, d: size,
  radius: size, height: size, offsetX: coord, offsetY: coord, offsetZ: coord, isTrigger: z.boolean(),
  layer: z.number().int().min(0).max(65535), mask: z.number().int().min(0).max(65535), surface: name,
  vertices: z.array(coord).max(30_000), indices: z.array(z.number().int().min(0).max(9999)).max(60_000),
  heightfield: z.strictObject({ rows: z.number().int().min(2).max(256), columns: z.number().int().min(2).max(256), heights: z.array(coord).max(65_536) }),
}).partial();
const tyreCurve = z.strictObject({ peakSlip: scalar, peakGrip: scalar, slideSlip: scalar, slideGrip: scalar });
const vehicle = z.strictObject({
  preset: z.enum(['rally', 'buggy', 'kart', 'truck']).describe('Initial chassis, wheels and drivetrain. Omit to tune an existing vehicle, or to start from the rally preset.'),
  wheels: z.array(z.strictObject({
    node: ref.optional(), connection: vec3, axle: name, radius: size, restLength: size, travel: scalar, spring: scalar,
    compressionDamping: scalar, reboundDamping: scalar, inertia: size, steer: coord, drive: scalar, brake: scalar, handbrake: scalar,
  })).min(1).max(16),
  engine: z.strictObject({
    idleRpm: scalar, redlineRpm: scalar, upshiftRpm: scalar, downshiftRpm: scalar,
    torque: z.array(z.strictObject({ rpm: scalar, torque: scalar })).min(2).max(64),
    gears: z.array(size).min(1).max(16), reverseRatio: size, finalDrive: size, efficiency: unit, engineBraking: scalar, automatic: z.boolean(), shiftTime: scalar,
  }).partial(),
  surfaces: z.record(z.string().min(1).max(80), z.strictObject({ longitudinal: tyreCurve, lateral: tyreCurve, rollingResistance: scalar })),
  maxSteer: z.number().min(0).max(85), steerResponse: scalar, highSpeedSteer: size, antiRoll: scalar, brakeTorque: scalar,
  handbrakeTorque: scalar, handbrakeGrip: unit, aeroDrag: scalar, downforce: scalar,
  bindings: z.strictObject({ throttle: name, brakeReverse: name, left: name, right: name, handbrake: name, reset: name.optional() }).nullable(),
}).partial();
export const nodePatch = z.strictObject({
  name, tags: z.array(name).max(32).optional(),
  parent: ref.nullable().optional().describe('Parent ID or name. Null moves the node to the scene root, keeping the supplied local transform values.'),
  transform: transform.optional(), mesh: mesh.nullable().optional(), light: light.nullable().optional(), camera: camera.nullable().optional(),
  body: body.nullable().optional(), collider: collider.nullable().optional(), vehicle: vehicle.nullable().optional(),
});
export type NodePatch = z.infer<typeof nodePatch>;

const page = { offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(100).optional() };
const projectPath = z.string().min(1).max(400).describe('A project-relative path. Use write_script for game behavior source.');
const rawInput = z.strictObject({
  binding: z.string().regex(/^(key:[A-Za-z0-9]+|mouse:[0-4]|pad:button[0-9]{1,2}|pad:axis[0-9]{1,2}[+-])$/).describe('A raw binding such as key:KeyW, key:Space, or pad:axis1-.'),
  value: unit.optional().describe('Analog pressure, default 1.'),
});
/** Describe a patch without Zod applying the engine's defaults to omitted fields. */
function environmentPatch(object: z.ZodObject, root = false): z.ZodObject {
  return z.strictObject(Object.fromEntries(Object.entries(object.shape).map(([key, schema]) => {
    const optional = schema instanceof z.ZodOptional;
    const base = optional ? schema.unwrap() : schema instanceof z.ZodDefault ? schema.removeDefault() : schema;
    const field = base instanceof z.ZodObject ? environmentPatch(base) : base;
    return [key, (root && optional ? field.nullable() : field).optional()];
  })));
}

export const ENGINE_TOOL_SPECS: ToolSpec[] = [
  { name: 'get_plugin_assistant_notes', kind: 'read', description: 'Get the assistant instructions contributed by the enabled plugins. Read them before using plugin features in the open project.', schema: z.strictObject({}) },
  { name: 'list_3d_nodes', kind: 'read', description: 'List 3D nodes in the open scene, with their hierarchy, XYZ transforms, and mesh, material, light, camera, collider, body and vehicle settings. Pass target to inspect just one node. The environment is in get_3d_look.', schema: z.strictObject({ target: ref.optional(), ...page }) },
  { name: 'create_3d_node', kind: 'act', description: 'Create a 3D node with an optional parent, mesh including model and material, light, camera, collider, rigid body and vehicle. An empty node can group children. Setting a vehicle preset adds its chassis body and collider. Returns the new node ID.', schema: nodePatch },
  { name: 'update_3d_node', kind: 'act', description: 'Update the named 3D node. Change its transform to move, rotate or scale it, and parent to reparent it. Component objects merge into current settings. Use null to remove a component. Set a vehicle preset to reset its chassis and tuning.', schema: nodePatch.partial().extend({ target: ref }) },
  { name: 'delete_3d_node', kind: 'act', description: 'Delete a 3D node. Set recursive to also remove its transform descendants. Needs a person’s approval.', schema: z.strictObject({ target: ref, recursive: z.boolean().optional() }) },
  { name: 'set_3d_environment', kind: 'act', description: 'Patch the 3D environment. Use get_3d_look to inspect current fields. Supports sky, sun, ambient light, fog, HDRI, shadows, postProcess, ambientOcclusion, volumetricFog, rain, windStrength (0 calm to 2), windDirection (degrees from +X toward +Z), windTurbulence (0 to 1), terrain, water and optimization. Nested objects merge. Optional effects can be removed with null.', schema: z.strictObject({ settings: environmentPatch(Environment3DSchema, true) }) },
  { name: 'write_project_file', kind: 'act', description: 'Create or replace a project text file such as a Markdown document, JSON data, or source in a project source folder. Uses a diff and reversible approval. For assets/scripts game behaviors use write_script.', schema: z.strictObject({ path: projectPath, text: z.string().max(350_000) }) },
  { name: 'delete_project_file', kind: 'act', description: 'Delete a project text file with approval and offer undo. Scene and engine-managed files are protected; use the corresponding editor tool.', schema: z.strictObject({ path: projectPath }) },
  { name: 'typecheck_scripts', kind: 'read', description: 'Check project TypeScript game behaviors against the engine API without running their code. Includes syntax, semantic and type errors with file, line and column. Pass name to limit the displayed diagnostics.', schema: z.strictObject({ name: name.optional(), ...page }) },
  { name: 'save_scene', kind: 'act', description: 'Save the current edited scene to its project file. Helps hand off a finished scene or persist edits before leaving.', schema: z.strictObject({}) },
  { name: 'start_play', kind: 'act', description: 'Start Play in the editor using the current scene, including unsaved edits. Requires approval and respects project script trust.', schema: z.strictObject({}) },
  { name: 'stop_play', kind: 'act', description: 'Stop the current Play session and return to editing.', schema: z.strictObject({}) },
  { name: 'send_game_input', kind: 'act', description: 'Hold one or more raw game controls for a bounded time. Input goes only to the current game session, and releases automatically. Requires approval.', schema: z.strictObject({ inputs: z.array(rawInput).min(1).max(12), durationMs: z.number().int().min(30).max(3000).optional() }) },
  { name: 'get_game_state', kind: 'read', description: 'Read the active play session, tick, player and live objects, with 2D and 3D transforms, velocity and vehicle telemetry. Pass target to inspect an object by scene ID, runtime ID or name.', schema: z.strictObject({ target: ref.optional(), ...page }) },
  {
    name: 'video_to_animation',
    kind: 'act',
    description: 'Convert a project .mp4 or .webm video into a trimmed, seamlessly looped 3D humanoid animation clip (assets/mocap/<name>.mocap.json) using offline AI pose/face tracking, and optionally assign it to a 3D character node with undo.',
    schema: z.strictObject({
      video: z.string().min(1).max(400).describe('Project-relative path to a .mp4 or .webm video inside the open project, e.g. assets/video/walk.mp4.'),
      name: z.string().trim().min(1).max(80).describe('Output animation clip name (saved to assets/mocap/<name>.mocap.json).'),
      mode: z.enum(['full', 'body', 'face']).optional().describe('Capture mode: "body" (default, 33-joint body motion), "full" (body + 52 ARKit face expressions), or "face" (head + 52 face expressions).'),
      startSec: z.number().min(0).max(600).optional().describe('Optional trim start time in seconds.'),
      endSec: z.number().positive().max(600).optional().describe('Optional trim end time in seconds (must be greater than startSec).'),
      loop: z.boolean().optional().describe('Apply quaternion SLERP seamless loop crossfading and set loop=true on the clip (default true).'),
      autoTrimLoop: z.boolean().optional().describe('When true and startSec/endSec are omitted, automatically detect the best repeating walk/run cycle window before crossfading.'),
      crossfadeSec: z.number().min(0).max(2).optional().describe('Optional seamless loop SLERP crossfade duration in seconds (default ~15% of trimmed clip).'),
      fps: z.number().int().min(5).max(30).optional().describe('Video sampling rate in FPS (5..30, default 24).'),
      target: ref.optional().describe('Optional 3D node ID or unique name from list_3d_nodes to immediately assign the new animation clip to (configures mocapAvatar with undo).'),
    }),
  },
];
