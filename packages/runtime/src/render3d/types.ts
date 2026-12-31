import { z } from 'zod';
import type { Body3D, Collider3D } from './physics-api3d';
export type { Body3D, Collider3D, Collider3DShape, Joint3D } from './physics-api3d';

/**
 * First-class 3D ECS components for Tilewright 3D.
 * Plain JSON data so scenes, prefabs, undo/redo, diffs and replays work identically to 2D.
 *
 * Coordinate convention:
 * - Tilewright grid (x, y, h) maps to Three.js world (X = x, Y = h * LEVEL_HEIGHT, Z = y).
 * - Rotations in component data are Euler degrees (XYZ) for readable inspector editing.
 */

export const LEVEL_HEIGHT_3D = 0.65;

export const C3D = {
  Transform3D: 'transform3d',
  Mesh3D: 'mesh3d',
  Sprite3D: 'sprite3d',
  Light3D: 'light3d',
  Camera3D: 'camera3d',
  Particles3D: 'particles3d',
  Body3D: 'body3d',
  Collider3D: 'collider3d',
  Joint3D: 'joint3d',
  Vehicle3D: 'vehicle3d',
  BoneSocket3D: 'boneSocket3d',
  AudioSource3D: 'audioSource3d',
  Scatter3D: 'scatter3d',
  IK3D: 'ik3d',
  MocapAvatar: 'mocapAvatar',
  Face3D: 'face3d',
} as const;

export interface Transform3D {
  /** World or local X (matches grid x). */
  x: number;
  /** World or local Y (vertical height in 3D units; synced with grid h). */
  y: number;
  /** World or local Z (matches grid y). */
  z: number;
  /** Euler rotation X (pitch) in degrees. */
  rx: number;
  /** Euler rotation Y (yaw) in degrees. */
  ry: number;
  /** Euler rotation Z (roll) in degrees. */
  rz: number;
  /** Scale X, Y, Z. */
  sx: number;
  sy: number;
  sz: number;
  /** Optional parent entity sceneId for Godot-style hierarchical 3D scene trees. */
  parent?: string;
}

export type Shader3DPreset = 'standard' | 'toon' | 'hologram' | 'water' | 'fresnelGlow' | 'custom';

/** Procedural surface drawn by the shader (no image files): it drives colour, relief and roughness together. */
export type Surface3DKind = 'none' | 'sand' | 'rock' | 'rust' | 'dirt';
export type ToneMapping3D = 'aces' | 'agx' | 'neutral' | 'none';

export interface Material3D {
  /** Base albedo colour (0xRRGGBB). */
  color: number;
  /** Emissive glow colour (0xRRGGBB). */
  emissive: number;
  /** Emissive strength (0..5). */
  emissiveIntensity: number;
  /** PBR roughness (0 = mirror, 1 = matte). */
  roughness: number;
  /** PBR metalness (0 = dielectric, 1 = metal). */
  metalness: number;
  /** Opacity (0..1). */
  opacity: number;
  transparent: boolean;
  wireframe: boolean;
  doubleSided: boolean;
  flatShading: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
  /** Optional sprite/image asset path used as albedo texture. */
  textureAsset?: string;
  /** Optional PBR normal map image asset path. */
  normalMapAsset?: string;
  /** Normal map bump intensity (0..3, default 1). */
  normalScale?: number;
  /** Optional PBR roughness map image asset path. */
  roughnessMapAsset?: string;
  /** Optional PBR metalness map image asset path. */
  metalnessMapAsset?: string;
  /** Optional ambient occlusion map image asset path. */
  aoMapAsset?: string;
  /** Optional emissive map image asset path. */
  emissiveMapAsset?: string;
  /** UV repeat tiling X/Y (default 1, 1). */
  uvRepeatX?: number;
  uvRepeatY?: number;
  /** UV offset X/Y (default 0, 0). */
  uvOffsetX?: number;
  uvOffsetY?: number;
  /** Environment reflection strength (0..3, default 1). */
  envMapIntensity?: number;
  /** Material shader preset (standard PBR, cel-shaded toon, hologram, water, fresnel glow, or custom GLSL). */
  shaderPreset?: Shader3DPreset;
  /** Optional custom GLSL fragment shader (used when shaderPreset === 'custom'). */
  customFragmentShader?: string;
  /** Optional custom GLSL vertex shader (used when shaderPreset === 'custom'). */
  customVertexShader?: string;
  /** Procedural surface on a standard material (default 'none'). */
  surface?: Surface3DKind;
  /** Pattern size: 2 = twice as fine (default 1, features are about a metre). */
  surfaceScale?: number;
  /** Procedural noise in the colour (0..1, default 0.6). */
  surfaceColor?: number;
  /** Procedural normal relief: cracks, ripples, pits (0..2, default 0.6). */
  surfaceBump?: number;
  /** Procedural roughness variation (0..1, default 0.5). */
  surfaceRoughness?: number;
  /** How much of a 'rust' surface has rusted (0..1, default 0.4). */
  surfaceWear?: number;
  /** Sunlight that shines through from behind: flags, leaves, wax, skin (0..3, default 0). */
  subsurface?: number;
  /** Colour of the light coming through (default: the albedo). */
  subsurfaceColor?: number;
  /** Fresnel rim light on the silhouette of a standard material (0..3, default 0). */
  rimStrength?: number;
  rimColor?: number;
  /** Rim width: lower is wider (1..8, default 3). */
  rimPower?: number;
}

export type Mesh3DShape =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'capsule'
  | 'cone'
  | 'plane'
  | 'torus'
  | 'humanoid'
  | 'creature'
  | 'spriteRig'
  | 'gltf'
  | 'empty';

export type CreatureArchetype = 'quadruped' | 'avian' | 'arachnid';

export interface CreatureAppearance {
  archetype: CreatureArchetype;
  bodyColor: number;
  accentColor: number;
  eyeColor: number;
  scale: number;
  legLength: number;
  tailLength: number;
  wingSpan: number;
}

export function makeCreatureAppearance(partial: Partial<CreatureAppearance> = {}): CreatureAppearance {
  return {
    archetype: partial.archetype ?? 'quadruped',
    bodyColor: partial.bodyColor ?? 0x6b5b4a,
    accentColor: partial.accentColor ?? 0x9c8870,
    eyeColor: partial.eyeColor ?? 0xf5c542,
    scale: partial.scale ?? 1,
    legLength: partial.legLength ?? 1,
    tailLength: partial.tailLength ?? 1,
    wingSpan: partial.wingSpan ?? 1,
  };
}

export type SpriteRig3DStyle = 'inflated' | 'voxel';

export interface SpriteRig3DConfig {
  /** Sprite Studio asset name (or relative PNG path) used to generate the 3D mesh & front texture. */
  spriteAsset: string;
  /** Optional Sprite Studio asset name for the back view (mirrors front when blank). */
  backSpriteAsset?: string;
  /** 'inflated' = smooth Monster-Mash / plushie 3D bulge; 'voxel' = chunky extruded 3D pixel art. */
  style: SpriteRig3DStyle;
  /** Depth / puffiness (0.1 = thin card .. 1.0 = plump 3D toy). */
  puffiness: number;
  /** Mesh grid resolution (20..64, higher = smoother silhouette). */
  resolution: number;
  /** Preserve crisp pixel-art texels (NearestFilter) vs smooth HD filtering. */
  pixelArt: boolean;
  /** Auto-generate a 17-bone 3D humanoid SkinnedMesh skeleton for AI Mocap, 3D Animator & Bone Sockets! */
  autoRig: boolean;
  /** Adjust skeleton proportions for big-headed / cute chibi sprites. */
  chibiMode: boolean;
  /** Target standing height in meters (default 1.72m). */
  height: number;
}

export type HairStyle3D = 'swept' | 'short' | 'bob' | 'spiky' | 'hoodie' | 'visor';

export interface HumanoidAppearance {
  skinColor: number;
  shirtColor: number;
  pantsColor: number;
  hairColor: number;
  accentColor: number;
  eyeColor: number;
  hairStyle?: HairStyle3D;
  /** Optional relative asset path or data URL of a webcam face portrait ("Put Myself in the Game"). */
  faceTexture?: string;
}

export interface MeshLodConfig {
  /** Enable automatic distance-based triangle reduction (LOD) for this object. */
  enabled: boolean;
  /** Distance (m) where Medium detail kicks in (undefined = use scene default). */
  mediumDistance?: number;
  /** Distance (m) where Low detail kicks in (undefined = use scene default). */
  lowDistance?: number;
  /** Distance (m) beyond which this object is hidden (0 = never hide, undefined = use scene default). */
  cullDistance?: number;
  /** Face count multiplier at Medium range (0.15..0.9, default 0.45). */
  mediumQuality?: number;
  /** Face count multiplier at Far range (0.08..0.6, default 0.18). */
  lowQuality?: number;
  /** Skip rendering when outside the camera's view frustum (default true). */
  frustumCull?: boolean;
  /** Treat this solid mesh as an occluder that hides objects behind it. */
  isOccluder?: boolean;
}

export interface Mesh3D {
  shape: Mesh3DShape;
  /** Automatic per-part classification unless explicitly overridden on this object. */
  windMode?: 'auto' | 'off' | 'foliage' | 'hair' | 'cloth';
  /** Wind response multiplier (0..3, default 1). */
  windScale?: number;
  /** Dimensions in 3D units (for box/plane/etc.). */
  w: number;
  h: number;
  d: number;
  /** Radius for sphere/cylinder/capsule/cone/torus. */
  radius: number;
  /** Geometry subdivision segments. */
  segments: number;
  visible: boolean;
  /** Relative asset path for GLB/GLTF/VRM models (e.g. "models/hero.glb"). */
  modelAsset?: string;
  /** Keep an imported model at the size and origin it was made with, for scenery (default: scaled to a person when far off, centred, feet on the ground). */
  modelOwnSize?: boolean;
  /** The animation clip of an imported model to play, by name. Change it while the game runs and it fades across; empty stands still. */
  modelClip?: string;
  /** What a character wears: garment files (`assets/garments/tee.garment.json`), in any order. Change it while the game runs. */
  outfit?: string[];
  material: Material3D;
  /** Styling for the built-in articulated 3D humanoid rig. */
  humanoid?: HumanoidAppearance;
  /** Styling & archetype for the built-in articulated non-humanoid 3D creature rig (quadruped, avian, arachnid). */
  creature?: CreatureAppearance;
  /** Settings for turning any 2D Sprite Studio art / PNG into an inflated/voxel 3D SkinnedMesh skeleton! */
  spriteRig?: SpriteRig3DConfig;
  /** Intuitive face-count quality multiplier (0.1 = ultra-low poly .. 1.0 = full detail). */
  meshQuality?: number;
  /** Per-object Level-of-Detail (LOD) and culling controls. */
  lod?: MeshLodConfig;
}

/**
 * What a face is doing: weights (0..1) for the model's face shapes by name, such as jawOpen or mouthSmileLeft. Face capture
 * on the same object wins over these for the shapes it sends.
 */
export interface Face3D {
  weights: Record<string, number>;
  /** Blink now and then by itself. */
  autoBlink?: boolean;
}

export type Light3DKind = 'directional' | 'point' | 'spot' | 'hemisphere' | 'ambient';

export interface Light3D {
  kind: Light3DKind;
  color: number;
  groundColor: number;
  intensity: number;
  distance: number;
  decay: number;
  /** Spot cone angle in degrees (5..85). */
  angle: number;
  penumbra: number;
  castShadow: boolean;
  enabled: boolean;
  /** Spot lights: how strongly the cone itself shows in volumetric fog, like a lighthouse or a torch in mist (0..5, default 0). */
  beam?: number;
}

export type Sprite3DMode = 'billboardY' | 'billboard' | 'card' | 'groundDecal';

export interface Sprite3D {
  /** Name of a Sprite Studio asset (e.g. "hero") or relative image path. */
  spriteAsset: string;
  /** Optional Sprite Studio animation clip name (e.g. "idle", "walk", "run", "jump"). */
  clip: string;
  /** How the 2D sprite sits in 3D space: HD-2D upright billboard, full billboard, 2.5D flat card, or ground decal. */
  mode: Sprite3DMode;
  /** World width in meters (0 = auto-compute from sprite aspect ratio and height). */
  width: number;
  /** World height in meters. */
  height: number;
  /** Crisp NearestFilter pixel art vs smooth LinearFilter HD art. */
  pixelArt: boolean;
  /** Receive real 3D lights & shadows (true = HD-2D lit, false = crisp unlit). */
  lit: boolean;
  /** Cast real silhouette 3D shadows using alpha cutout. */
  castShadow: boolean;
  receiveShadow: boolean;
  flipX: boolean;
  flipY: boolean;
  tint: number;
  opacity: number;
  emissiveIntensity: number;
  playing: boolean;
  playbackSpeed: number;
  /** Sprite Studio 8-way facing index (0..7) for multi-directional sprite sheets. */
  facing: number;
  /** Small depth/Y offset to prevent Z-fighting on overlapping 2.5D sprites or ground decals. */
  depthOffset: number;
  visible: boolean;
}

export type Camera3DFollowMode =
  | 'fixed'
  | 'thirdPerson'
  | 'firstPerson'
  | 'isometric'
  | 'orbit'
  | 'topDown'
  | 'sideScroller'
  | 'hd2d';

export interface Camera3D {
  projection: 'perspective' | 'orthographic';
  fov: number;
  near: number;
  far: number;
  zoom: number;
  /** Half-height of orthographic frustum in meters (used when projection === 'orthographic', default 9). */
  orthoSize?: number;
  active: boolean;
  followMode: Camera3DFollowMode;
  targetTag: string;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  lookAtHeight: number;
  smoothing: number;
  /** Side-scroller / top-down horizontal look-ahead distance in meters. Behind a vehicle: meters the view looks ahead at 30 m/s. */
  lookAhead?: number;
  /** Enable pointer-lock mouse-look orbiting around target (FPS / TPS). */
  mouseLook?: boolean;
  /** When the player presses Esc to let go of the mouse, the Pause screen opens (the browser keeps that press of Esc for itself). */
  pauseOnRelease?: boolean;
  /** Mouse look sensitivity (default 0.18). */
  mouseSensitivity?: number;
  /** Minimum pitch angle in degrees (default -70). */
  minPitch?: number;
  /** Maximum pitch angle in degrees (default 75). */
  maxPitch?: number;
  /** Pull third-person camera closer when walls/colliders block line-of-sight (spring arm). */
  springArmCollision?: boolean;
  /** Spring arm collision probe radius in meters (default 0.3). */
  springArmRadius?: number;
  /** Third person without mouse look: swing round to stay behind the target as it turns. Absent means off. */
  followHeading?: boolean;
  /** How quickly it swings round (higher is quicker, default 3). */
  headingDamping?: number;
  /** Extra degrees of field of view when the vehicle it follows does 35 m/s. */
  speedFov?: number;
}

/**
 * The turn (degrees) to give a follow camera's offset so it stays behind a target heading `targetRy` (a yaw of 180 keeps
 * the offset as authored), eased from `yaw`. A target heading back toward the camera does not swing it round: walking
 * toward the camera would otherwise turn the view, and with it what "back" means, over and over.
 * `yaw` null is the first frame: it starts behind the target, or as authored if the target faces the camera.
 */
export function followHeadingYaw(yaw: number | null, targetRy: number, dt: number, damping = 3): number {
  const from = yaw ?? 0;
  const diff = ((((targetRy - 180 - from) % 360) + 540) % 360) - 180;
  if (Math.abs(diff) > 135) return from;
  if (yaw === null) return diff;
  return from + diff * Math.min(1, dt * damping);
}

/**
 * Like `followHeadingYaw`, behind a vehicle: it always comes round to the tail, the short way, even after a spin.
 */
export function chaseHeadingYaw(yaw: number | null, targetRy: number, dt: number, damping = 3): number {
  const from = yaw ?? 0;
  const diff = ((((targetRy - 180 - from) % 360) + 540) % 360) - 180;
  return yaw === null ? diff : from + diff * Math.min(1, dt * damping);
}

/**
 * Where to centre the sun's shadow box: on the ground the camera is looking at (no further than `reach` ahead),
 * moved in whole shadow-map texels across the sun's view so shadow edges do not crawl as the camera moves.
 * `sun` is the direction toward the sun.
 */
export function sunShadowFocus(
  camera: { x: number; y: number; z: number },
  forward: { x: number; y: number; z: number },
  sun: { x: number; y: number; z: number },
  texel: number,
  reach = 24,
): { x: number; y: number; z: number } {
  const down = forward.y < -0.05 ? camera.y / -forward.y : reach;
  const dist = Math.max(0, Math.min(reach, down));
  // the height the camera is looking at, so high ground and upper floors stay under the sun
  const focus = { x: camera.x + forward.x * dist, y: camera.y + forward.y * dist, z: camera.z + forward.z * dist };
  const len = Math.hypot(sun.x, sun.y, sun.z) || 1;
  const n = { x: sun.x / len, y: sun.y / len, z: sun.z / len };
  const flat = Math.hypot(n.x, n.z);
  // right and up of the sun's view (a sun straight overhead has no "right" of its own: take x)
  const r = flat > 1e-4 ? { x: n.z / flat, y: 0, z: -n.x / flat } : { x: 1, y: 0, z: 0 };
  const u = { x: n.y * r.z - n.z * r.y, y: n.z * r.x - n.x * r.z, z: n.x * r.y - n.y * r.x };
  for (const axis of [r, u]) {
    const a = focus.x * axis.x + focus.y * axis.y + focus.z * axis.z;
    const shift = Math.round(a / texel) * texel - a;
    focus.x += axis.x * shift;
    focus.y += axis.y * shift;
    focus.z += axis.z * shift;
  }
  return focus;
}

export interface Particles3D {
  enabled: boolean;
  color: number;
  endColor: number;
  rate: number;
  maxCount: number;
  lifetime: number;
  size: number;
  speed: number;
  spread: number;
  gravity: number;
  /** Blending mode: 'additive' (default, glowing sparks/magic) or 'normal' (opaque/translucent dust, smoke). */
  blending?: 'additive' | 'normal';
  /** Base opacity (0..1, default 0.9). */
  opacity?: number;
  /** Use a soft radial puff sprite instead of hard square points (default true). */
  soft?: boolean;
  /** Emit particles into world space so trails stay behind moving vehicles/objects (default false). */
  worldSpace?: boolean;
  /** Minimum emitter world speed (m/s) before emitting; 0 always emits (default 0). */
  minSpeed?: number;
}

export interface BoneSocket3D {
  /** Target entity sceneId (or tag if targetIsTag is true) whose skeleton this entity attaches to. */
  targetEntity: string;
  /** Canonical humanoid bone name (e.g. 'rightHand', 'leftHand', 'head', 'chest', 'hips'). */
  bone: string;
  /** Local position offset relative to the bone in meters. */
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  /** Local Euler rotation offset in degrees. */
  rotX: number;
  rotY: number;
  rotZ: number;
  /** Optional uniform scale multiplier when attached. */
  scale?: number;
  enabled: boolean;
}

export interface AudioSource3D {
  /** Project audio asset path (e.g. "assets/audio/waterfall.ogg" or name). */
  clip: string;
  volume: number;
  pitch: number;
  loop: boolean;
  autoplay: boolean;
  /** Enable 3D HRTF/distance spatialization relative to the active 3D camera. */
  spatial: boolean;
  /** Distance (m) where volume is 100% before attenuation begins. */
  refDistance: number;
  /** Maximum audible distance (m). */
  maxDistance: number;
  /** Distance rolloff factor (default 1.2). */
  rolloffFactor: number;
}

export type Scatter3DKind = 'grass' | 'trees' | 'rocks' | 'crystals' | 'custom';

export interface Scatter3D {
  enabled: boolean;
  kind: Scatter3DKind;
  /** Number of GPU-instanced meshes rendered in 1 draw call (1..5000). */
  count: number;
  /** Scatter area width & depth in meters. */
  areaW: number;
  areaD: number;
  /** Deterministic RNG seed. */
  seed: number;
  minScale: number;
  maxScale: number;
  color: number;
  secondaryColor: number;
  /** Gentle wind sway animation strength (0..2). */
  windSway: number;
  /** Snap instances to TileMap / Terrain3D ground height automatically. */
  snapToGround: boolean;
  castShadow: boolean;
}

export interface IK3D {
  /** Enable automatic foot-planting IK onto ground/ramps/terrain. */
  footIK: boolean;
  /** Max raycast height difference for foot IK in meters (default 0.6). */
  footRayHeight: number;
  /** Enable smooth head look-at IK toward targetTag. */
  lookAtEnabled: boolean;
  lookAtTag: string;
  lookAtWeight: number;
  /** Max head look-at yaw/pitch in degrees (default 65). */
  lookAtMaxAngle: number;
  /** Optional right-hand IK reach target entity tag (e.g. "grip" or "lever"). */
  rightHandTargetTag?: string;
  rightHandWeight?: number;
  /** Optional left-hand IK reach target entity tag. */
  leftHandTargetTag?: string;
  leftHandWeight?: number;
}

export type OptimizationPreset = 'ultra' | 'balanced' | 'performance' | 'potato' | 'custom';

export const Optimization3DSchema = z.object({
  preset: z.enum(['ultra', 'balanced', 'performance', 'potato', 'custom']).default('balanced'),
  /** Automatically swap distant objects to lower-triangle versions (Level of Detail). */
  lodEnabled: z.boolean().default(true),
  /** Global LOD distance multiplier (>1 keeps high detail further; <1 switches to low-poly sooner). */
  lodBias: z.number().min(0.2).max(4).default(1.0),
  /** Distance (in 3D meters) where Medium detail starts. */
  lodMediumDistance: z.number().min(2).max(200).default(14),
  /** Distance (in 3D meters) where Low detail starts. */
  lodLowDistance: z.number().min(4).max(400).default(30),
  /** Maximum draw distance (0 = unlimited). Objects beyond this aren't rendered. */
  maxDrawDistance: z.number().min(0).max(500).default(90),
  /** Skip rendering objects and world chunks outside the camera's field of view. */
  frustumCulling: z.boolean().default(true),
  /** Skip rendering objects completely hidden behind closer solid walls or large occluders. */
  occlusionCulling: z.boolean().default(true),
  /** Global face-count quality multiplier (0.15..1.0) applied across all 3D geometry. */
  globalMeshQuality: z.number().min(0.15).max(1).default(1.0),
  /** Spatial chunk size (cells per chunk) for TileMap frustum & distance culling. */
  chunkSize: z.number().int().min(4).max(32).default(8),
  /** Shadow map resolution (512, 1024, 2048). */
  shadowMapSize: z.number().int().min(256).max(4096).default(1024),
  /** Max screen pixel ratio (1 = crisp 1x, 2 = retina; lowering saves huge GPU fillrate). */
  pixelRatioCap: z.number().min(0.5).max(2).default(1.5),
});
export type Optimization3D = z.infer<typeof Optimization3DSchema>;

export interface RenderStats3D {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  fullTriangles: number;
  savedTriangles: number;
  savedPercent: number;
  totalEntities: number;
  visibleEntities: number;
  frustumCulled: number;
  distanceCulled: number;
  occlusionCulled: number;
  totalChunks: number;
  visibleChunks: number;
  culledChunks: number;
  lodCounts: { high: number; medium: number; low: number };
}

export const PostProcess3DSchema = z.object({
  enabled: z.boolean().default(false),
  bloomEnabled: z.boolean().default(true),
  bloomStrength: z.number().min(0).max(3).default(0.45),
  bloomRadius: z.number().min(0).max(1.5).default(0.35),
  bloomThreshold: z.number().min(0).max(2).default(0.82),
  vignette: z.number().min(0).max(1).default(0.2),
  saturation: z.number().min(0).max(2).default(1.06),
  contrast: z.number().min(0.5).max(2).default(1.04),
  chromaticAberration: z.number().min(0).max(0.02).default(0),
});
export type PostProcess3D = z.infer<typeof PostProcess3DSchema>;

/** Screen-space ground-truth ambient occlusion: darkens gaps, corners and contact points. */
export const AmbientOcclusion3DSchema = z.object({
  enabled: z.boolean().default(false),
  intensity: z.number().min(0).max(2).default(1),
  /** How far (m) nearby geometry darkens a point. */
  radius: z.number().min(0.05).max(5).default(1.2),
});
export type AmbientOcclusion3D = z.infer<typeof AmbientOcclusion3DSchema>;

/** Ray-marched fog with height falloff, drifting noise and sun shafts cut by the shadow map. */
export const VolumetricFog3DSchema = z.object({
  enabled: z.boolean().default(false),
  density: z.number().min(0).max(1).default(0.014),
  /** How quickly the fog thins with height (0 = same everywhere). */
  heightFalloff: z.number().min(0).max(2).default(0.18),
  baseY: z.number().default(0),
  maxDistance: z.number().min(5).max(400).default(120),
  /** Glow of the sun through the fog. */
  sunScatter: z.number().min(0).max(4).default(1),
  /** Drifting clumps (0 = smooth). */
  noise: z.number().min(0).max(1).default(0.5),
  /** Fog colour (default: the environment's fog colour). */
  color: z.number().int().min(0).max(0xffffff).optional(),
});
export type VolumetricFog3D = z.infer<typeof VolumetricFog3DSchema>;

export const Terrain3DSchema = z.object({
  enabled: z.boolean().default(false),
  /** World width & depth in meters. */
  width: z.number().min(4).max(256).default(48),
  depth: z.number().min(4).max(256).default(48),
  /** Grid vertex resolution (segments+1 per side). */
  segments: z.number().int().min(8).max(128).default(48),
  /** Center X/Z offset in world space. */
  offsetX: z.number().default(8),
  offsetZ: z.number().default(8),
  /** Base Y height. */
  baseY: z.number().default(-0.05),
  /** Maximum height scale (m). */
  heightScale: z.number().min(0.1).max(40).default(6),
  /** Flat row-major heightmap array of length (segments+1)^2 (values in world meters). */
  heights: z.array(z.number()).optional(),
  /** Splat biome colors (low grass, mid dirt/path, steep cliff rock, high snow). */
  lowColor: z.number().int().min(0).max(0xffffff).default(0x3f7d44),
  midColor: z.number().int().min(0).max(0xffffff).default(0x7d6548),
  cliffColor: z.number().int().min(0).max(0xffffff).default(0x5b6472),
  peakColor: z.number().int().min(0).max(0xffffff).default(0xe2e8f0),
  roughness: z.number().min(0).max(1).default(0.88),
  /** Procedural ground surface, as on materials (default 'none'). */
  surface: z.enum(['none', 'sand', 'rock', 'rust', 'dirt']).optional(),
  physicsSurface: z.string().optional(),
  surfaceScale: z.number().min(0.05).max(10).optional(),
  surfaceBump: z.number().min(0).max(2).optional(),
});
export type Terrain3D = z.infer<typeof Terrain3DSchema>;

export const Water3DSchema = z.object({
  enabled: z.boolean().default(false),
  levelY: z.number().default(-0.2),
  width: z.number().min(4).max(400).default(80),
  depth: z.number().min(4).max(400).default(80),
  color: z.number().int().min(0).max(0xffffff).default(0x1d70a2),
  deepColor: z.number().int().min(0).max(0xffffff).default(0x0b2c4a),
  opacity: z.number().min(0.1).max(1).default(0.82),
  waveHeight: z.number().min(0).max(1.5).default(0.12),
  waveSpeed: z.number().min(0).max(5).default(1.2),
  /** Planar reflection: draws the scene a second time, mirrored in the water (default off). */
  reflections: z.boolean().optional(),
  reflectionStrength: z.number().min(0).max(2).optional(),
  /** Reflection resolution: 1 = 1024 pixels, 0.5 is four times cheaper. */
  reflectionQuality: z.number().min(0.25).max(2).optional(),
  /** Rippling light on everything below the water line (default off). */
  caustics: z.boolean().optional(),
  causticsStrength: z.number().min(0).max(3).optional(),
});
export type Water3D = z.infer<typeof Water3DSchema>;

/** Rain around the camera: one draw call, moved on the graphics card. Things in front of it hide it, but it falls through roofs that are nearer than `nearest`. */
export const Rain3DSchema = z.object({
  enabled: z.boolean().default(false),
  /** Streaks around the camera. */
  drops: z.number().int().min(50).max(12000).default(2500),
  /** Metres a second. */
  speed: z.number().min(2).max(60).default(16),
  /** Sideways, metres a second: positive blows toward +X. */
  wind: z.number().min(-30).max(30).default(2),
  opacity: z.number().min(0).max(1).default(0.35),
  color: z.number().int().min(0).max(0xffffff).default(0xa9bdd6),
  /** None falls nearer to the camera than this (metres), so a player under a roof stays dry. */
  nearest: z.number().min(0).max(20).default(1.2),
});
export type Rain3D = z.infer<typeof Rain3DSchema>;

// Resolve these at display time so opening an older project does not add fields to its scene files.
export const DEFAULT_WIND_3D = { windStrength: 0.25, windDirection: 35, windTurbulence: 0.4 } as const;

export const Environment3DSchema = z.object({
  enabled: z.boolean().default(true),
  skyColor: z.number().int().min(0).max(0xffffff).default(0x1b2a4a),
  horizonColor: z.number().int().min(0).max(0xffffff).default(0x6b9bd2),
  groundColor: z.number().int().min(0).max(0xffffff).default(0x28323e),
  fogEnabled: z.boolean().default(true),
  fogColor: z.number().int().min(0).max(0xffffff).default(0x5b7fa6),
  fogNear: z.number().min(0).default(18),
  fogFar: z.number().min(1).default(72),
  ambientColor: z.number().int().min(0).max(0xffffff).default(0x9bb8e0),
  ambientIntensity: z.number().min(0).max(5).default(0.65),
  sunColor: z.number().int().min(0).max(0xffffff).default(0xfff4df),
  sunIntensity: z.number().min(0).max(10).default(1.6),
  sunX: z.number().default(18),
  sunY: z.number().default(28),
  sunZ: z.number().default(14),
  shadows: z.boolean().default(true),
  gridVisible: z.boolean().default(true),
  exposure: z.number().min(0.1).max(4).default(1.08),
  /** Procedural IBL environment reflections preset ('none' | 'studio' | 'sky' | 'sunset' | 'night' | 'hdri'). */
  iblPreset: z.enum(['none', 'studio', 'sky', 'sunset', 'night', 'hdri']).default('sky'),
  /** Optional relative asset path to an .hdr / .png equirectangular environment map (when iblPreset === 'hdri'). */
  hdriAsset: z.string().optional(),
  iblIntensity: z.number().min(0).max(3).default(0.85),
  postProcess: PostProcess3DSchema.optional(),
  /** Shadow blur in shadow-map texels (default 1; 3 to 5 is soft). */
  shadowSoftness: z.number().min(0).max(12).optional(),
  /** How bright light is rolled off to the screen (default ACES filmic). */
  toneMapping: z.enum(['aces', 'agx', 'neutral', 'none']).optional(),
  ambientOcclusion: AmbientOcclusion3DSchema.optional(),
  volumetricFog: VolumetricFog3DSchema.optional(),
  windStrength: z.number().min(0).max(2).optional(),
  /** Horizontal direction of travel in degrees from +X toward +Z. */
  windDirection: z.number().min(0).max(360).optional(),
  windTurbulence: z.number().min(0).max(1).optional(),
  rain: Rain3DSchema.optional(),
  terrain: Terrain3DSchema.optional(),
  water: Water3DSchema.optional(),
  optimization: Optimization3DSchema.optional(),
});
export type Environment3D = z.infer<typeof Environment3DSchema>;

export function defaultOptimization3D(partial: Partial<Optimization3D> = {}): Optimization3D {
  return Optimization3DSchema.parse(partial);
}

export function makeMeshLod(partial: Partial<MeshLodConfig> = {}): MeshLodConfig {
  return {
    enabled: true,
    mediumQuality: 0.45,
    lowQuality: 0.18,
    frustumCull: true,
    isOccluder: false,
    ...partial,
  };
}

export function defaultEnvironment3D(partial: Partial<Environment3D> = {}): Environment3D {
  return Environment3DSchema.parse(partial);
}

export function makeTransform3D(partial: Partial<Transform3D> = {}): Transform3D {
  return {
    x: 0,
    y: 0,
    z: 0,
    rx: 0,
    ry: 0,
    rz: 0,
    sx: 1,
    sy: 1,
    sz: 1,
    ...partial,
  };
}

export function makeMaterial3D(partial: Partial<Material3D> = {}): Material3D {
  return {
    color: 0x4ea1f3,
    emissive: 0x000000,
    emissiveIntensity: 0,
    roughness: 0.55,
    metalness: 0.1,
    opacity: 1,
    transparent: false,
    wireframe: false,
    doubleSided: false,
    flatShading: false,
    castShadow: true,
    receiveShadow: true,
    ...partial,
  };
}

export function makeHumanoidAppearance(partial: Partial<HumanoidAppearance> = {}): HumanoidAppearance {
  return {
    skinColor: 0xf2c5a0,
    shirtColor: 0x2563eb,
    pantsColor: 0x1e293b,
    hairColor: 0x261c17,
    accentColor: 0x38bdf8,
    eyeColor: 0x2563eb,
    hairStyle: 'swept',
    ...partial,
  };
}

export const AVATAR_PRESETS: Record<string, { label: string; appearance: HumanoidAppearance }> = {
  cyber: {
    label: 'Cyber Runner',
    appearance: makeHumanoidAppearance({
      skinColor: 0xf1c29b,
      shirtColor: 0x1e3a5f,
      pantsColor: 0x111827,
      hairColor: 0x1e1b24,
      accentColor: 0x38bdf8,
      eyeColor: 0x06b6d4,
      hairStyle: 'swept',
    }),
  },
  explorer: {
    label: 'Cozy Explorer',
    appearance: makeHumanoidAppearance({
      skinColor: 0xe8b48a,
      shirtColor: 0x15803d,
      pantsColor: 0x453226,
      hairColor: 0x5c3621,
      accentColor: 0xf59e0b,
      eyeColor: 0x166534,
      hairStyle: 'short',
    }),
  },
  streetwear: {
    label: 'Streetwear',
    appearance: makeHumanoidAppearance({
      skinColor: 0xd99b72,
      shirtColor: 0xdc2626,
      pantsColor: 0x1f2937,
      hairColor: 0x171412,
      accentColor: 0xfef3c7,
      eyeColor: 0x3b281c,
      hairStyle: 'hoodie',
    }),
  },
  knight: {
    label: 'Starlight Knight',
    appearance: makeHumanoidAppearance({
      skinColor: 0xf3cab0,
      shirtColor: 0x475569,
      pantsColor: 0x334155,
      hairColor: 0xe2e8f0,
      accentColor: 0xfacc15,
      eyeColor: 0x38bdf8,
      hairStyle: 'visor',
    }),
  },
  artist: {
    label: 'Neon Artist',
    appearance: makeHumanoidAppearance({
      skinColor: 0xf5ceb2,
      shirtColor: 0x7c3aed,
      pantsColor: 0x1e1b4b,
      hairColor: 0xec4899,
      accentColor: 0xfb7185,
      eyeColor: 0xa855f7,
      hairStyle: 'bob',
    }),
  },
  hero: {
    label: 'Anime Hero',
    appearance: makeHumanoidAppearance({
      skinColor: 0xf6cfb3,
      shirtColor: 0x0f172a,
      pantsColor: 0x1e293b,
      hairColor: 0x1d4ed8,
      accentColor: 0xf97316,
      eyeColor: 0xf59e0b,
      hairStyle: 'spiky',
    }),
  },
};

export function makeSpriteRig3D(partial: Partial<SpriteRig3DConfig> = {}): SpriteRig3DConfig {
  return {
    spriteAsset: '',
    style: 'inflated',
    puffiness: 0.55,
    resolution: 40,
    pixelArt: true,
    autoRig: true,
    chibiMode: false,
    height: 1.72,
    ...partial,
  };
}

export function makeMesh3D(partial: Partial<Mesh3D> = {}): Mesh3D {
  const { material, humanoid, creature, spriteRig, ...rest } = partial;
  return {
    shape: 'box',
    w: 1,
    h: 1,
    d: 1,
    radius: 0.5,
    segments: 24,
    visible: true,
    ...rest,
    material: makeMaterial3D(material),
    ...(humanoid || rest.shape === 'humanoid' ? { humanoid: makeHumanoidAppearance(humanoid) } : {}),
    ...(creature || rest.shape === 'creature' ? { creature: makeCreatureAppearance(creature) } : {}),
    ...(spriteRig || rest.shape === 'spriteRig' ? { spriteRig: makeSpriteRig3D(spriteRig) } : {}),
  };
}

export function makeSprite3D(partial: Partial<Sprite3D> = {}): Sprite3D {
  return {
    spriteAsset: '',
    clip: '',
    mode: 'billboardY',
    width: 0,
    height: 1.5,
    pixelArt: true,
    lit: true,
    castShadow: true,
    receiveShadow: true,
    flipX: false,
    flipY: false,
    tint: 0xffffff,
    opacity: 1,
    emissiveIntensity: 0,
    playing: true,
    playbackSpeed: 1,
    facing: 2,
    depthOffset: 0,
    visible: true,
    ...partial,
  };
}

export function makeLight3D(partial: Partial<Light3D> = {}): Light3D {
  return {
    kind: 'point',
    color: 0xffeedd,
    groundColor: 0x334155,
    intensity: 2.5,
    distance: 14,
    decay: 1.5,
    angle: 40,
    penumbra: 0.35,
    castShadow: false,
    enabled: true,
    ...partial,
  };
}

export function makeCamera3D(partial: Partial<Camera3D> = {}): Camera3D {
  return {
    projection: 'perspective',
    fov: 55,
    near: 0.1,
    far: 300,
    zoom: 1,
    active: true,
    followMode: 'thirdPerson',
    targetTag: 'player',
    offsetX: 0,
    offsetY: 5.5,
    offsetZ: 8.5,
    lookAtHeight: 1.2,
    smoothing: 8,
    // (cameras saved before this setting do not have it, so older projects keep their fixed view)
    followHeading: true,
    headingDamping: 3,
    ...partial,
  };
}

export function makeParticles3D(partial: Partial<Particles3D> = {}): Particles3D {
  return {
    enabled: true,
    color: 0x38bdf8,
    endColor: 0xa855f7,
    rate: 18,
    maxCount: 120,
    lifetime: 1.4,
    size: 0.14,
    speed: 1.6,
    spread: 0.8,
    gravity: -1.5,
    ...partial,
  };
}

export function makeBody3D(partial: Partial<Body3D> = {}): Body3D {
  return {
    mode: 'dynamic',
    mass: 1,
    gravityScale: 1,
    drag: 0.1,
    bounciness: 0.1,
    lockRotation: true,
    friction: 0.5,
    ...partial,
  };
}

export function makeCollider3D(partial: Partial<Collider3D> = {}): Collider3D {
  return {
    shape: 'box',
    w: 1,
    h: 1,
    d: 1,
    radius: 0.45,
    height: 1.75,
    offsetX: 0,
    offsetY: 0.5,
    offsetZ: 0,
    isTrigger: false,
    layer: 1,
    mask: 0xffff,
    ...partial,
  };
}

export function makeBoneSocket3D(partial: Partial<BoneSocket3D> = {}): BoneSocket3D {
  return {
    targetEntity: '',
    bone: 'rightHand',
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0.08,
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    scale: 1,
    enabled: true,
    ...partial,
  };
}

export function makeAudioSource3D(partial: Partial<AudioSource3D> = {}): AudioSource3D {
  return {
    clip: '',
    volume: 1,
    pitch: 1,
    loop: false,
    autoplay: false,
    spatial: true,
    refDistance: 2.5,
    maxDistance: 35,
    rolloffFactor: 1.2,
    ...partial,
  };
}

export function makeScatter3D(partial: Partial<Scatter3D> = {}): Scatter3D {
  return {
    enabled: true,
    kind: 'grass',
    count: 400,
    areaW: 20,
    areaD: 20,
    seed: 1337,
    minScale: 0.75,
    maxScale: 1.35,
    color: 0x3b8f48,
    secondaryColor: 0x65a30d,
    windSway: 0.6,
    snapToGround: true,
    castShadow: false,
    ...partial,
  };
}

export function makeIK3D(partial: Partial<IK3D> = {}): IK3D {
  return {
    footIK: true,
    footRayHeight: 0.6,
    lookAtEnabled: true,
    lookAtTag: 'player',
    lookAtWeight: 0.85,
    lookAtMaxAngle: 65,
    rightHandTargetTag: '',
    rightHandWeight: 0,
    leftHandTargetTag: '',
    leftHandWeight: 0,
    ...partial,
  };
}

export function defaultPostProcess3D(partial: Partial<PostProcess3D> = {}): PostProcess3D {
  return PostProcess3DSchema.parse(partial);
}

export function defaultTerrain3D(partial: Partial<Terrain3D> = {}): Terrain3D {
  return Terrain3DSchema.parse(partial);
}

export function defaultWater3D(partial: Partial<Water3D> = {}): Water3D {
  return Water3DSchema.parse(partial);
}

export function resolveAmbientOcclusion3D(partial: Partial<AmbientOcclusion3D> = {}): AmbientOcclusion3D {
  return AmbientOcclusion3DSchema.parse(partial);
}

export function resolveRain3D(partial: Partial<Rain3D> = {}): Rain3D {
  return Rain3DSchema.parse(partial);
}

export function resolveVolumetricFog3D(partial: Partial<VolumetricFog3D> = {}): VolumetricFog3D {
  return VolumetricFog3DSchema.parse(partial);
}
