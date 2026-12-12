import { z } from 'zod';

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
  Light3D: 'light3d',
  Camera3D: 'camera3d',
  Particles3D: 'particles3d',
  Body3D: 'body3d',
  MocapAvatar: 'mocapAvatar',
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
  /** Optional sprite/image asset name used as albedo texture. */
  textureAsset?: string;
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
  | 'gltf'
  | 'empty';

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
  /** Optional animation clip index/name inside a GLTF model. */
  modelClip?: string;
  material: Material3D;
  /** Styling for the built-in articulated 3D humanoid rig. */
  humanoid?: HumanoidAppearance;
  /** Intuitive face-count quality multiplier (0.1 = ultra-low poly .. 1.0 = full detail). */
  meshQuality?: number;
  /** Per-object Level-of-Detail (LOD) and culling controls. */
  lod?: MeshLodConfig;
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
}

export type Camera3DFollowMode = 'fixed' | 'thirdPerson' | 'firstPerson' | 'isometric' | 'orbit';

export interface Camera3D {
  projection: 'perspective' | 'orthographic';
  fov: number;
  near: number;
  far: number;
  zoom: number;
  active: boolean;
  followMode: Camera3DFollowMode;
  targetTag: string;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  lookAtHeight: number;
  smoothing: number;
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
}

export interface Body3D {
  mode: 'static' | 'dynamic' | 'kinematic';
  mass: number;
  gravityScale: number;
  drag: number;
  bounciness: number;
  lockRotation: boolean;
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

export function makeMesh3D(partial: Partial<Mesh3D> = {}): Mesh3D {
  const { material, humanoid, ...rest } = partial;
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
    ...partial,
  };
}
