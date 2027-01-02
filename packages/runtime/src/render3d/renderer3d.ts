import { withGltfResources } from './gltf-resources';
import { bakedLevels, followPose } from './baked-lods';
import { ProceduralCreatureRig, generateCreatureClips } from './creature-rig';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { C, LABEL, type Label, type Sprite, type TransformIso } from '../scene/components';
import type { SimContext } from '../core/simulation';
import { pictureOf, readPointer } from '../input/pointer';
import type { Entity, World } from '../scene/world';
import { FLAG, SLOPE, type TileMap, type TileSet } from '../tilemap/tilemap';
import {
  C3D,
  LEVEL_HEIGHT_3D,
  defaultEnvironment3D,
  defaultOptimization3D,
  makeCreatureAppearance,
  makeHumanoidAppearance,
  makeMaterial3D,
  makeSprite3D,
  makeSpriteRig3D,
  type Body3D,
  type BoneSocket3D,
  type Camera3D,
  type Collider3D,
  type Environment3D,
  type Light3D,
  type Material3D,
  type Mesh3D,
  type MeshLodConfig,
  type Optimization3D,
  type Particles3D,
  resolveRain3D,
  type RenderStats3D,
  type Scatter3D,
  type Sprite3D,
  type Transform3D,
  followHeadingYaw,
  chaseHeadingYaw,
  sunShadowFocus,
  type Face3D,
} from './types';
import { ModelAnimator } from './model-animator';
import { ModelFace, setMorphs } from './model-face';
import type { Vehicle3D, VehicleState3D } from './physics-api3d';
import { Sprite3DVisual, bakeSpriteFrameTexture, type SpriteLookupFn } from './sprite3d';
import {
  InflatedSpriteAvatar,
  exportObject3DToGlb,
  makeDemoSpriteRigImage,
  spriteDataToRgba,
  type RgbaImage2D,
} from './sprite-to-3d';
import {
  GltfHumanoidAdapter,
  ProceduralHumanoidAvatar,
  type HumanoidBoneName,
  type HumanoidPoseData,
  type HumanoidPoseTarget,
} from './humanoid-rig';
import { applyLooks3D, isInkLine3D } from './looks3d';
import { Outfit3D, type OutfitState } from './outfit3d';
import {
  SoftwareOcclusionCuller,
  countGeometryTriangles,
  countObjectTriangles,
  simplifyGeometry,
  simplifyObject3D,
} from './optimize';
import { resolveSpringArm3D, sampleWorldGroundY } from './physics3d';
import { spatialAudio3d } from './audio3d';
import { nav3dHub } from './nav3d';
import {
  PostProcessPipeline3D,
  buildCameraGizmo3D,
  buildColliderHelper3D,
  buildEnvironmentIBL,
  buildLightHelper3D,
  buildNavMeshHelper3D,
  buildScatterInstanced3D,
  buildTerrainMesh3D,
  buildWaterPlane3D,
  createAdvancedMaterial3D,
  environmentIblCacheKey,
  needsPostPipeline3D,
} from './visuals3d';
import {
  TONE_MAPPING_3D,
  applyCaustics3D,
  applyMaterialRealism3D,
  buildRain3D,
  buildReflectiveWater3D,
  makeBeamUniforms3D,
  makeCausticUniforms,
  mirrorBoxY,
  setBeams3D,
} from './realism3d';
import { Wind3D, windForName, windPatch3D } from './wind3d';
import { DirtPainter3D, type DirtGltf } from './dirt-material3d';

/** Changes a running game made to the look of its 3D scene (thicker fog, a darker sky). Shared like the camera; the scene itself is not touched. */
export const sceneLook3d = {
  patch: null as Partial<Environment3D> | null,
  version: 0,
  /** Replace the changes. Null: the scene as it was made. */
  set(patch: Partial<Environment3D> | null): void {
    if (patch === null && this.patch === null) return;
    this.patch = patch;
    this.version++;
  },
};

/** The scene's look with changes laid over it: a group (the water, the fog) keeps the settings that are not named. */
export function withLook3d(env: Partial<Environment3D> | undefined, patch: Partial<Environment3D> | null): Partial<Environment3D> | undefined {
  if (!env || !patch) return env;
  const out: Record<string, unknown> = { ...env };
  for (const [k, v] of Object.entries(patch)) {
    const was = out[k];
    out[k] = v !== null && typeof v === 'object' && was !== null && typeof was === 'object' ? { ...was, ...v } : v;
  }
  return out as Partial<Environment3D>;
}

export type PictureQuality3D = 'fast' | 'balanced' | 'best';

/** The scene's look with the costly parts turned down for a slower computer. 'best' is the scene as it was made. */
export function environmentFor(env: Partial<Environment3D> | undefined, picture: PictureQuality3D): Partial<Environment3D> | undefined {
  if (!env || picture === 'best') return env;
  const fast = picture === 'fast';
  const opt = env.optimization;
  return {
    ...env,
    optimization: { ...opt, pixelRatioCap: Math.min(opt?.pixelRatioCap ?? 1.5, fast ? 0.75 : 1), shadowMapSize: Math.min(opt?.shadowMapSize ?? 2048, fast ? 512 : 1024) } as Environment3D['optimization'],
    ...(fast && env.ambientOcclusion ? { ambientOcclusion: { ...env.ambientOcclusion, enabled: false } } : {}),
    ...(env.water ? { water: { ...env.water, reflectionQuality: Math.min(env.water.reflectionQuality ?? 1, fast ? 0.25 : 0.4), ...(fast ? { caustics: false } : {}) } } : {}),
  };
}

// Only Play registers a projector. World identity separates the editor preview and simultaneous simulations.
const playViews = new WeakMap<World, Renderer3D>();

export function projectPoint3D(point: THREE.Vector3, camera: THREE.Camera, width: number, height: number) {
  const p = point.clone().project(camera);
  if (!(Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && Math.abs(p.z) <= 1)) return null;
  return { x: (1 + p.x) * width / 2, y: (1 - p.y) * height / 2 };
}

export function projectEntity(ctx: Pick<SimContext, 'world' | 'input' | 'runtime' | 'map'>, entity: Entity, height: number) {
  const renderer = playViews.get(ctx.world);
  if (renderer) {
    const point = renderer.getEntityObject(entity.id)?.getWorldPosition(new THREE.Vector3());
    if (!point) return null;
    point.y += height;
    return projectPoint3D(point, renderer.activeCamera, renderer.canvas.clientWidth, renderer.canvas.clientHeight);
  }
  const cam = readPointer(ctx.input).camera;
  const t = entity.get<TransformIso>(C.Transform);
  if (!cam || !t) return null;
  const p = pictureOf(cam, ctx.runtime.view.rotation, ctx.map, t.x, t.y, t.h + height);
  return p.x < 0 || p.y < 0 || p.x > cam.w || p.y > cam.h ? null : p;
}

/** Shared active 3D play-camera orientation & position so behaviors (camera-relative controller, shooters) stay in sync. */
export const camera3dState = {
  yaw: 0,
  pitch: -0.22,
  pos: { x: 0, y: 5, z: 8 },
  forward: { x: 0, y: 0, z: -1 },
  right: { x: 1, y: 0, z: 0 },
  pointerLocked: false,
  /** The player's own settings: how fast looking around is, up and down swapped, and how much work the picture may be. */
  player: { lookSpeed: 1, invertLook: false, picture: 'best' as PictureQuality3D },
  addMouseLook(dx: number, dy: number, sensitivity = 0.0032, minPitchDeg = -75, maxPitchDeg = 75): void {
    sensitivity *= this.player.lookSpeed;
    if (this.player.invertLook) dy = -dy;
    this.yaw -= dx * sensitivity;
    const minRad = (minPitchDeg * Math.PI) / 180;
    const maxRad = (maxPitchDeg * Math.PI) / 180;
    this.pitch = Math.max(minRad, Math.min(maxRad, this.pitch - dy * sensitivity));
  },
  reset(): void {
    this.yaw = 0;
    this.pitch = -0.22;
    this.pointerLocked = false;
  },
};

const DEG2RAD = Math.PI / 180;
const _camDir = new THREE.Vector3();

export interface Renderer3DOptions {
  bakedModelLods?: boolean;
  antialias?: boolean;
  /** Optional loader returning raw bytes for a relative asset path (e.g. "assets/models/hero.glb"). */
  loadAssetBytes?: (assetPath: string) => Promise<Uint8Array | null>;
  /** Optional lookup returning a Sprite Studio SpriteData asset by name (powers Sprite3D billboards & Tile Studio 3D textures!). */
  lookupSprite?: SpriteLookupFn;
}

export type LodTier = 'high' | 'medium' | 'low';

export interface EntityMeshStats {
  fullTris: number;
  activeTris: number;
  tier: LodTier;
  culled: 'none' | 'frustum' | 'distance' | 'occlusion';
}

interface EntityNode3D {
  /** The entity this is drawn for. */
  id: number;
  group: THREE.Group;
  visual?: THREE.Object3D;
  wind?: Pick<Mesh3D, 'windMode' | 'windScale'>;
  /** Three LOD visual tiers (medium & low auto-generated for distance triangle reduction). */
  lodHigh?: THREE.Object3D;
  lodMedium?: THREE.Object3D;
  lodLow?: THREE.Object3D;
  activeTier: LodTier;
  /** Full un-simplified triangle count vs per-tier triangle counts for live perf stats. */
  fullTris: number;
  tierTris: { high: number; medium: number; low: number };
  lodCfg?: MeshLodConfig;
  meshVisible: boolean;
  culledBy: 'none' | 'frustum' | 'distance' | 'occlusion';
  /** Cached local bounding box for fast frustum & occlusion culling without recomputing every frame. */
  localBox: THREE.Box3;
  avatar?: HumanoidPoseTarget;
  /** True while mocap body pose owns the skeleton (pauses baked GLTF clip animation so unmapped bones stay at bind pose). */
  mocapBodyActive?: boolean;
  creatureRig?: ProceduralCreatureRig;
  animator?: ModelAnimator;
  face: ModelFace;
  light?: THREE.Light;
  label?: THREE.Sprite;
  particles?: ParticlePool3D;
  sprite3d?: Sprite3DVisual;
  scatter?: THREE.InstancedMesh;
  scatterSig: string;
  helperGroup?: THREE.Group;
  helperSig: string;
  meshSig: string;
  lightSig: string;
  labelSig: string;
  modelLoading?: string;
  follow?: Partial<Record<LodTier, () => void>>;
  outfit?: Outfit3D;
  wheelNodes?: Map<string, { objs: THREE.Object3D[]; restPos: THREE.Vector3; restQuats: THREE.Quaternion[] }>;
  vehicleShadow?: VehicleContactShadow3D;
}

const SHADOW_GRID_X = 4;
const SHADOW_GRID_Z = 6;

interface VehicleContactShadow3D {
  mesh: THREE.Mesh;
  positions: Float32Array;
  colors: Float32Array;
  lastKey: string;
}

export const SKY_DOME_RADIUS_3D = 340;

/**
 * Scales the camera-centered sky dome so its surface stays strictly inside any active camera's
 * far clipping plane (perspective or orthographic) without GPU depth clipping punching a hole.
 */
export function skyDomeScaleForCamera(far: number, baseRadius = SKY_DOME_RADIUS_3D): number {
  if (!Number.isFinite(far) || far <= 0 || baseRadius <= 0) return 1;
  return Math.min(baseRadius, far * 0.85) / baseRadius;
}

/** Texel-calibrated sun shadow bias: prevents acne on sloped terrain without detaching shadows at tyres. */
export function computeSunShadowBias(
  shadowSoftness: number,
  shadowBoxSpan = 56,
  shadowMapSize = 2048,
): { bias: number; normalBias: number } {
  const softness = Math.max(0, Math.min(5, Number.isFinite(shadowSoftness) ? shadowSoftness : 0));
  const texel = Math.max(0.005, shadowBoxSpan / Math.max(256, shadowMapSize));
  const normalBias = softness > 0 ? Math.min(0.026, texel * (0.32 + softness * 0.16)) : 0;
  return { bias: -0.00035, normalBias };
}

function createVehicleContactShadow(): VehicleContactShadow3D {
  const vertCount = (SHADOW_GRID_X + 1) * (SHADOW_GRID_Z + 1);
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 4);
  const indices: number[] = [];
  for (let j = 0; j < SHADOW_GRID_Z; j++) {
    for (let i = 0; i < SHADOW_GRID_X; i++) {
      const k = j * (SHADOW_GRID_X + 1) + i;
      indices.push(k, k + SHADOW_GRID_X + 1, k + 1, k + 1, k + SHADOW_GRID_X + 1, k + SHADOW_GRID_X + 2);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 4));
  geom.setIndex(indices);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = 'VehicleContactShadow';
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return { mesh, positions, colors, lastKey: '' };
}

interface MapChunk3D {
  group: THREE.Group;
  bounds: THREE.Box3;
  center: THREE.Vector3;
  tris: number;
}

let cachedSoftParticleTex: THREE.CanvasTexture | null = null;
function getSoftParticleTexture(): THREE.CanvasTexture | null {
  if (cachedSoftParticleTex) return cachedSoftParticleTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d');
  if (!g) return null;
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.65)');
  grad.addColorStop(0.8, 'rgba(255,255,255,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  cachedSoftParticleTex = tex;
  return tex;
}

class ParticlePool3D {
  readonly points: THREE.Points;
  readonly worldSpace: boolean;
  readonly max: number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly velocities: Float32Array;
  private readonly ages: Float32Array;
  private readonly lifetimes: Float32Array;
  private readonly alive: Uint8Array;
  private readonly geom: THREE.BufferGeometry;
  private readonly mat: THREE.PointsMaterial;
  private accum = 0;
  private _aliveCount = 0;
  private readonly prevWorld = new THREE.Vector3();
  private readonly stepOrigin = new THREE.Vector3();
  private readonly tmpStartColor = new THREE.Color();
  private readonly tmpEndColor = new THREE.Color();
  private hasPrevWorld = false;

  constructor(maxCount: number, size: number, cfg?: Particles3D) {
    this.max = Math.max(8, Math.min(2000, maxCount));
    this.worldSpace = cfg?.worldSpace === true;
    this.positions = new Float32Array(this.max * 3);
    for (let i = 0; i < this.max; i++) this.positions[i * 3 + 1] = -9999;
    this.colors = new Float32Array(this.max * 3);
    this.velocities = new Float32Array(this.max * 3);
    this.ages = new Float32Array(this.max);
    this.lifetimes = new Float32Array(this.max);
    this.alive = new Uint8Array(this.max);
    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geom.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    const useSoft = cfg?.soft !== false;
    this.mat = new THREE.PointsMaterial({
      size,
      map: useSoft ? getSoftParticleTexture() : null,
      alphaTest: 0.01,
      vertexColors: true,
      transparent: true,
      opacity: cfg?.opacity ?? 0.9,
      depthWrite: false,
      blending: cfg?.blending === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geom, this.mat);
    this.points.name = 'Particles3D';
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  get aliveCount(): number {
    return this._aliveCount;
  }

  update(dt: number, cfg: Particles3D, worldOrigin?: THREE.Vector3): void {
    this.mat.size = cfg.size;
    this.mat.opacity = cfg.opacity ?? 0.9;
    const wantBlending = cfg.blending === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending;
    if (this.mat.blending !== wantBlending) {
      this.mat.blending = wantBlending;
      this.mat.needsUpdate = true;
    }
    const wantMap = cfg.soft !== false ? getSoftParticleTexture() : null;
    if (this.mat.map !== wantMap) {
      this.mat.map = wantMap;
      this.mat.needsUpdate = true;
    }

    let speedScale = 1;
    const minSpeed = cfg.minSpeed ?? 0;
    if (worldOrigin) {
      if (this.hasPrevWorld && dt > 1e-4) {
        const horizDist = Math.hypot(worldOrigin.x - this.prevWorld.x, worldOrigin.z - this.prevWorld.z);
        const moveSpeed = horizDist / dt;
        if (minSpeed > 0) {
          // Ignore single-frame teleports/resets (> 60 m/s) and vertical suspension settling.
          speedScale = moveSpeed >= minSpeed && moveSpeed <= 60 ? Math.min(2, (moveSpeed - minSpeed) / Math.max(1, minSpeed * 2) + 0.5) : 0;
        }
      } else if (minSpeed > 0) {
        speedScale = 0;
      }
    } else if (minSpeed > 0) {
      speedScale = 0;
    }

    const cStart = this.tmpStartColor.setHex(cfg.color);
    const cEnd = this.tmpEndColor.setHex(cfg.endColor);
    const rate = cfg.enabled ? Math.max(0, cfg.rate * speedScale) : 0;
    let changed = this._aliveCount > 0;
    // A delayed render can cover many particle lifetimes. Spread emissions and aging across
    // small steps, so particles born near the end of the interval can still be drawn.
    // Whole steps older than the longest lifetime leave nothing behind (a window that was
    // hidden for minutes), so they are passed over at once.
    const skipped = Math.max(0, Math.floor((dt - Math.max(0.05, cfg.lifetime * 1.3)) * 60)) / 60;
    if (skipped > 0) {
      this.advance(skipped, cfg, cStart, cEnd);
      this.accum = (this.accum + skipped * rate) % 1;
    }
    // (the small allowance keeps a rounding error from splitting five sixtieths into six steps)
    const steps = Math.max(1, Math.ceil((dt - skipped) * 60 - 1e-6));
    const step = (dt - skipped) / steps;
    for (let i = 0; i < steps && (rate > 0 || this._aliveCount > 0); i++) {
      const origin = this.worldSpace && worldOrigin
        ? this.stepOrigin.lerpVectors(this.hasPrevWorld ? this.prevWorld : worldOrigin, worldOrigin, dt > 0 ? (skipped + (i + 1) * step) / dt : 1)
        : undefined;
      this.accum += step * rate;
      while (this.accum >= 1) {
        this.accum -= 1;
        if (this.spawn(cfg, cStart, origin?.x ?? 0, origin?.y ?? 0, origin?.z ?? 0)) changed = true;
      }
      if (this._aliveCount > 0) this.advance(step, cfg, cStart, cEnd);
    }
    if (worldOrigin) {
      this.prevWorld.copy(worldOrigin);
      this.hasPrevWorld = true;
    }
    this.points.visible = this._aliveCount > 0;
    if (changed) this.markAttributesDirty();
  }

  private advance(dt: number, cfg: Particles3D, cStart: THREE.Color, cEnd: THREE.Color): void {
    let aliveNow = 0;
    for (let i = 0; i < this.max; i++) {
      if (!this.alive[i]) continue;
      this.ages[i]! += dt;
      const t = this.ages[i]! / Math.max(0.05, this.lifetimes[i]!);
      if (t >= 1) {
        this.alive[i] = 0;
        this.positions[i * 3 + 1] = -9999;
        continue;
      }
      aliveNow++;
      this.velocities[i * 3 + 1]! += cfg.gravity * dt;
      this.positions[i * 3]! += this.velocities[i * 3]! * dt;
      this.positions[i * 3 + 1]! += this.velocities[i * 3 + 1]! * dt;
      this.positions[i * 3 + 2]! += this.velocities[i * 3 + 2]! * dt;

      this.colors[i * 3] = cStart.r + (cEnd.r - cStart.r) * t;
      this.colors[i * 3 + 1] = cStart.g + (cEnd.g - cStart.g) * t;
      this.colors[i * 3 + 2] = cStart.b + (cEnd.b - cStart.b) * t;
    }
    this._aliveCount = aliveNow;
  }

  private markAttributesDirty(): void {
    this.geom.attributes.position!.needsUpdate = true;
    this.geom.attributes.color!.needsUpdate = true;
  }

  emitBurst(
    ox: number,
    oy: number,
    oz: number,
    baseVx: number,
    baseVy: number,
    baseVz: number,
    cfg: Particles3D,
    count: number,
  ): void {
    const cStart = this.tmpStartColor.setHex(cfg.color);
    let spawned = 0;
    for (let i = 0; i < this.max && spawned < count; i++) {
      if (this.alive[i]) continue;
      this.alive[i] = 1;
      this._aliveCount++;
      this.ages[i] = 0;
      this.lifetimes[i] = cfg.lifetime * (0.65 + Math.random() * 0.55);
      this.positions[i * 3] = ox + (Math.random() - 0.5) * 0.35;
      this.positions[i * 3 + 1] = oy + 0.04 + Math.random() * 0.12;
      this.positions[i * 3 + 2] = oz + (Math.random() - 0.5) * 0.35;
      this.velocities[i * 3] = baseVx + (Math.random() - 0.5) * cfg.spread * cfg.speed;
      this.velocities[i * 3 + 1] = baseVy + (0.4 + Math.random() * 0.8) * cfg.speed;
      this.velocities[i * 3 + 2] = baseVz + (Math.random() - 0.5) * cfg.spread * cfg.speed;
      this.colors[i * 3] = cStart.r;
      this.colors[i * 3 + 1] = cStart.g;
      this.colors[i * 3 + 2] = cStart.b;
      spawned++;
    }
    if (spawned > 0) {
      this.points.visible = true;
      this.markAttributesDirty();
    }
  }

  private spawn(cfg: Particles3D, cStart: THREE.Color, ox: number, oy: number, oz: number): boolean {
    for (let i = 0; i < this.max; i++) {
      if (this.alive[i]) continue;
      this.alive[i] = 1;
      this._aliveCount++;
      this.ages[i] = 0;
      this.lifetimes[i] = cfg.lifetime * (0.7 + Math.random() * 0.6);
      this.positions[i * 3] = ox + (Math.random() - 0.5) * 0.28;
      this.positions[i * 3 + 1] = oy + 0.05;
      this.positions[i * 3 + 2] = oz + (Math.random() - 0.5) * 0.28;
      this.velocities[i * 3] = (Math.random() - 0.5) * cfg.spread * cfg.speed;
      this.velocities[i * 3 + 1] = (0.5 + Math.random() * 0.7) * cfg.speed;
      this.velocities[i * 3 + 2] = (Math.random() - 0.5) * cfg.spread * cfg.speed;
      this.colors[i * 3] = cStart.r;
      this.colors[i * 3 + 1] = cStart.g;
      this.colors[i * 3 + 2] = cStart.b;
      return true;
    }
    return false;
  }

  dispose(): void {
    this.points.parent?.remove(this.points);
    this.geom.dispose();
    this.mat.dispose();
  }
}

function makeBoundedLabelSprite(label: Label): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  let boxW = 320;
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const weight = label.bold ? 'bold ' : '';
    const style = label.italic ? 'italic ' : '';
    const fontPx = Math.max(28, Math.min(40, Math.round(label.size * 2.2)));
    ctx.font = `${style}${weight}${fontPx}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = label.text || '';
    const metrics = ctx.measureText(text);
    const padX = 36;
    boxW = Math.min(736, Math.max(200, metrics.width + padX * 2));
    const boxH = 92;
    const x = (canvas.width - boxW) / 2;
    const y = (canvas.height - boxH) / 2;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.88)';
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 20);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.stroke();
    ctx.fillStyle = `#${label.color.toString(16).padStart(6, '0')}`;
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1, boxW - padX * 1.4);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
  const spr = new THREE.Sprite(mat);
  const baseW = 3.2;
  const baseH = (canvas.height / canvas.width) * baseW;
  spr.scale.set(baseW, baseH, 1);
  spr.userData.baseScale = { x: baseW, y: baseH, contentFraction: Math.min(1, boxW / canvas.width) };
  return spr;
}

function makeLabelSprite(label: Label): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 184;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const weight = label.bold ? 'bold ' : '';
    const style = label.italic ? 'italic ' : '';
    const fontPx = Math.max(54, Math.round(label.size * 3.5));
    ctx.font = `${style}${weight}${fontPx}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = label.text || '';
    const metrics = ctx.measureText(text);
    const padX = 44;
    const boxW = Math.min(996, Math.max(260, metrics.width + padX * 2));
    const boxH = 140;
    const x = (canvas.width - boxW) / 2;
    const y = (canvas.height - boxH) / 2;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.9)';
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 26);
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.stroke();
    ctx.fillStyle = `#${label.color.toString(16).padStart(6, '0')}`;
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2, boxW - padX * 1.4);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const spr = new THREE.Sprite(mat);
  spr.scale.set(6.4, 1.15, 1);
  return spr;
}

/**
 * Create a primitive geometry scaled cleanly by `quality` (0.08..1.0) so reducing quality or
 * switching to Medium/Low LOD dramatically lowers triangle count while preserving silhouette!
 */
function createPrimitiveGeometry(mesh: Mesh3D, quality = 1.0, flexible = false): THREE.BufferGeometry {
  const q = Math.max(0.08, Math.min(1, quality));
  const baseSeg = Math.max(6, Math.min(64, Math.round(mesh.segments || 24)));
  const seg = Math.max(4, Math.round(baseSeg * Math.sqrt(q)));

  switch (mesh.shape) {
    case 'sphere': {
      const wSeg = Math.max(5, seg);
      const hSeg = Math.max(4, Math.round(wSeg * 0.75));
      return new THREE.SphereGeometry(mesh.radius || 0.5, wSeg, hSeg);
    }
    case 'cylinder':
      return new THREE.CylinderGeometry(mesh.radius || 0.5, mesh.radius || 0.5, mesh.h || 1, Math.max(5, seg));
    case 'capsule': {
      const capSeg = Math.max(2, Math.round(8 * Math.sqrt(q)));
      return new THREE.CapsuleGeometry(
        mesh.radius || 0.35,
        Math.max(0.1, (mesh.h || 1.4) - (mesh.radius || 0.35) * 2),
        capSeg,
        Math.max(5, seg),
      );
    }
    case 'cone':
      return new THREE.ConeGeometry(mesh.radius || 0.5, mesh.h || 1, Math.max(4, seg));
    case 'plane': {
      // Two triangles can only shear. A hanging banner needs rows along which to ripple.
      const rows = flexible ? Math.min(24, seg) : 1;
      const g = new THREE.PlaneGeometry(mesh.w || 2, mesh.d || 2, rows, rows);
      g.rotateX(-Math.PI / 2);
      return g;
    }
    case 'torus': {
      const radSeg = Math.max(4, Math.round(14 * Math.sqrt(q)));
      return new THREE.TorusGeometry(mesh.radius || 0.5, Math.max(0.05, (mesh.w || 0.3) * 0.3), radSeg, Math.max(6, seg));
    }
    case 'box':
    default:
      return new THREE.BoxGeometry(mesh.w || 1, mesh.h || 1, mesh.d || 1);
  }
}

/** Build simplified Medium & Low-poly Humanoid proxies so distant characters cost a tiny fraction of triangles! */
function buildLowPolyHumanoidProxy(appearance: Mesh3D['humanoid'], tier: 'medium' | 'low', entityId: number): THREE.Group {
  const a = makeHumanoidAppearance(appearance);
  const g = new THREE.Group();
  const skinMat = new THREE.MeshStandardMaterial({ color: a.skinColor, roughness: 0.65 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: a.shirtColor, roughness: 0.7 });
  shirtMat.name = 'Shirt';
  const pantsMat = new THREE.MeshStandardMaterial({ color: a.pantsColor, roughness: 0.75 });

  if (tier === 'low') {
    // Ultra-low-poly silhouette (~36 triangles total!)
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.32, 0.24), shirtMat);
    body.position.y = 0.66;
    body.castShadow = true;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.3, 0.28), skinMat);
    head.position.y = 1.52;
    g.add(body, head);
  } else {
    // Medium LOD: crisp blocky limbs (~96 triangles vs ~2,400 full expressive avatar!)
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.85, 0.2), pantsMat);
    legs.position.y = 0.425;
    legs.castShadow = true;
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.56, 0.22), shirtMat);
    torso.position.y = 1.12;
    torso.castShadow = true;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), skinMat);
    head.position.y = 1.56;
    const armL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.56, 0.11), shirtMat);
    armL.position.set(0.26, 1.08, 0);
    const armR = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.56, 0.11), shirtMat);
    armR.position.set(-0.26, 1.08, 0);
    g.add(legs, torso, head, armL, armR);
  }

  g.traverse((o) => {
    o.userData = { entityId };
  });
  return g;
}

function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) {
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) m?.dispose();
    }
    const spr = child as THREE.Sprite;
    if (spr.isSprite) {
      spr.material.map?.dispose();
      spr.material.dispose();
    }
  });
}

// Shared LOD Heatmap debug materials (Green = High, Amber = Medium, Red = Low)
const HEATMAP_MATS: Record<LodTier, THREE.MeshBasicMaterial> = {
  high: new THREE.MeshBasicMaterial({ color: 0x22c55e, wireframe: false }),
  medium: new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: false }),
  low: new THREE.MeshBasicMaterial({ color: 0xef4444, wireframe: false }),
};

const _frustum = new THREE.Frustum();
const _projScreenMat = new THREE.Matrix4();
const _worldBox = new THREE.Box3();
const _mirrorBox = new THREE.Box3();
const _camPos = new THREE.Vector3();
const _objPos = new THREE.Vector3();

/** Let textures of a GLB use pictures another model already brought, when their bytes are the same. `known` holds one of each. */
export function shareGlbImages(gltf: Pick<GLTF, 'parser'>, glb: Uint8Array, known: Map<string, THREE.Texture['source']>): void {
  const json = gltf.parser.json as { textures?: { source?: number }[]; images?: { bufferView?: number }[]; bufferViews?: { byteOffset?: number; byteLength: number }[] };
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) return; // not a binary glTF
  const bin = 20 + view.getUint32(12, true) + 8;
  for (const [object, at] of gltf.parser.associations) {
    const tex = object as THREE.Texture;
    if (!tex.isTexture || at.textures === undefined) continue;
    const image = json.images?.[json.textures?.[at.textures]?.source ?? -1];
    const part = json.bufferViews?.[image?.bufferView ?? -1];
    if (!part) continue;
    let hash = 2166136261;
    const from = bin + (part.byteOffset ?? 0);
    for (let i = from; i < from + part.byteLength; i++) hash = Math.imul(hash ^ glb[i]!, 16777619);
    const key = `${part.byteLength}:${hash >>> 0}`;
    const same = known.get(key);
    if (same) tex.source = same;
    else known.set(key, tex.source);
  }
}

/**
 * Hide an object that is out of view. One with a light keeps it: a lamp behind you still lights the room in front of you, and a
 * light that comes and goes would make every material rebuild its shader.
 */
export function hideCulled(node: { group: THREE.Object3D; light?: THREE.Light; lodHigh?: THREE.Object3D; lodMedium?: THREE.Object3D; lodLow?: THREE.Object3D }): void {
  node.group.visible = Boolean(node.light);
  if (!node.light) return;
  for (const mesh of [node.lodHigh, node.lodMedium, node.lodLow]) if (mesh) mesh.visible = false;
}

/**
 * Full Three.js WebGL2 3D Renderer for Tilewright 3D with built-in Godot/Unreal-grade optimization:
 * - Spatial Chunked TileMap with per-chunk Frustum & Distance Culling
 * - Configurable 3-Tier LOD (High / Medium / Low) + per-object Face Reduction slider
 * - Automatic Geometry Simplification for primitives, humanoids, and imported GLB/GLTF/VRM models
 * - Frustum Culling + Distance Culling + Conservative Software Occlusion Culling
 * - Interactive LOD Heatmap & Frozen Culling Camera debug views + real-time Performance Telemetry
 */
export class Renderer3D {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly orthoCamera: THREE.OrthographicCamera;
  activeCamera: THREE.Camera;
  readonly renderer: THREE.WebGLRenderer;
  readonly mapGroup = new THREE.Group();
  readonly entitiesGroup = new THREE.Group();
  readonly overlayGroup = new THREE.Group();

  private readonly ambientLight = new THREE.AmbientLight(0x9bb8e0, 0.65);
  private readonly hemiLight = new THREE.HemisphereLight(0x8bb6eb, 0x28323e, 0.55);
  private readonly sunLight = new THREE.DirectionalLight(0xfff4df, 1.6);
  private readonly gridHelper = new THREE.GridHelper(64, 64, 0x4b5c78, 0x283244);
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;

  private readonly nodes = new Map<number, EntityNode3D>();
  private readonly sceneIdToEntityId = new Map<string, number>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly gltfLoader = new GLTFLoader();
  private readonly wind = new Wind3D();
  get windActive(): boolean { return this.wind.active; }
  private readonly dirt = new DirtPainter3D();
  /** Pictures already loaded from models, so models that carry the same one share a single copy on the graphics card. */
  private readonly glbImages = new Map<string, THREE.Texture['source']>();
  private readonly fbxLoader = new FBXLoader();
  private readonly objLoader = new OBJLoader();
  private readonly stlLoader = new STLLoader();
  private readonly plyLoader = new PLYLoader();
  private readonly occlusionCuller = new SoftwareOcclusionCuller();
  private bakedModelLods: boolean;
  private readonly loadAssetBytes?: (assetPath: string) => Promise<Uint8Array | null>;
  private spriteLookup?: SpriteLookupFn;
  private viewportAspect = 16 / 9;

  private env: Environment3D = defaultEnvironment3D();
  private opt: Optimization3D = defaultOptimization3D();
  private chunks: MapChunk3D[] = [];
  private lastMapSig = '';
  private lastMapRef: TileMap | null = null;
  private waterMeshes: THREE.Mesh[] = [];
  private terrainMesh: THREE.Mesh | null = null;
  private terrainSig = '';
  private terrainVersion = 0;
  private waterPlaneMesh: THREE.Mesh | null = null;
  /** The visible beams of spot lights, shared by the fog and the water. */
  private readonly beams = makeBeamUniforms3D();
  private waterPlaneSig = '';
  private readonly caustics = makeCausticUniforms();
  private iblTarget: THREE.WebGLRenderTarget | null = null;
  private iblSig = '';
  private iblGen = 0;
  private postProcess: PostProcessPipeline3D | null = null;
  private showHelpers = false;
  private showNavMesh = false;
  private navHelper: THREE.LineSegments | null = null;
  private selectionBox: THREE.BoxHelper | null = null;
  private selectionBoxes: THREE.BoxHelper[] = [];
  private elapsed = 0;
  private disposed = false;

  // Optimization debug tools
  private lodHeatmap = false;
  private originalMats = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private frozenCullCamera: THREE.PerspectiveCamera | null = null;
  private frozenFrustumHelper: THREE.CameraHelper | null = null;

  // Live performance stats
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private lastFrameMs = 16.6;
  private stats: RenderStats3D = {
    fps: 60,
    frameMs: 16.6,
    drawCalls: 0,
    triangles: 0,
    fullTriangles: 0,
    savedTriangles: 0,
    savedPercent: 0,
    totalEntities: 0,
    visibleEntities: 0,
    frustumCulled: 0,
    distanceCulled: 0,
    occlusionCulled: 0,
    totalChunks: 0,
    visibleChunks: 0,
    culledChunks: 0,
    lodCounts: { high: 0, medium: 0, low: 0 },
  };

  /** Map entity id -> latest mocap pose applied by MocapAvatar behavior or live preview. */
  private readonly pendingPoses = new Map<number, { pose: HumanoidPoseData; body: boolean; face: boolean; rootMotion: boolean }>();

  constructor(options: Renderer3DOptions = {}) {
    this.bakedModelLods = options.bakedModelLods === true;
    this.loadAssetBytes = options.loadAssetBytes;
    this.spriteLookup = options.lookupSprite;
    this.renderer = new THREE.WebGLRenderer({
      antialias: options.antialias ?? true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    const heavyPost = Boolean(this.env.ambientOcclusion?.enabled || this.env.volumetricFog?.enabled);
    const effectiveDpr = Math.min(window.devicePixelRatio || 1, heavyPost ? Math.min(1, this.opt.pixelRatioCap) : this.opt.pixelRatioCap);
    this.renderer.setPixelRatio(effectiveDpr);
    this.postProcess?.setPixelRatio(effectiveDpr);
    this.causticsApplied = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 500);
    this.camera.position.set(16, 13, 24);
    this.camera.lookAt(8, 0, 8);

    this.orthoCamera = new THREE.OrthographicCamera(-12, 12, 8, -8, -400, 600);
    this.orthoCamera.position.set(22, 22, 22);
    this.orthoCamera.lookAt(8, 0, 8);
    this.activeCamera = this.camera;

    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(this.env.skyColor) },
        horizonColor: { value: new THREE.Color(this.env.horizonColor) },
        bottomColor: { value: new THREE.Color(this.env.groundColor) },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = position;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 bottomColor;
        varying vec3 vDir;
        void main() {
          float h = normalize(vDir).y;
          vec3 col = h >= 0.0
            ? mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.55))
            : mix(horizonColor, bottomColor, pow(clamp(-h, 0.0, 1.0), 0.5));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(SKY_DOME_RADIUS_3D, 32, 24), this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -1000;
    this.scene.add(this.skyMesh);

    this.scene.add(this.ambientLight);
    this.scene.add(this.hemiLight);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(this.opt.shadowMapSize, this.opt.shadowMapSize);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 110;
    const d = 28;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00035;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.gridHelper.position.set(16, -0.005, 16);
    this.scene.add(this.gridHelper);

    this.mapGroup.name = 'TileMap3D';
    this.entitiesGroup.name = 'Entities3D';
    this.overlayGroup.name = 'Overlay3D';
    this.scene.add(this.mapGroup);
    this.scene.add(this.entitiesGroup);
    this.scene.add(this.overlayGroup);

    this.applyEnvironment(this.env);
  }

  private envAsMade: Partial<Environment3D> | undefined;
  /** How far the follow camera has swung round behind its target; null until the first frame of a scene. */
  private headingYaw: number | null = null;
  /** Where the followed vehicle was last frame, and how far speed has widened the view. */
  private chaseFrom: THREE.Vector3 | null = null;
  private chaseSmoothY: number | null = null;
  private causticsApplied = false;
  private waterSpray: ParticlePool3D | null = null;
  private waterImpactIdx = 0;
  private waterRippleWheelToggle = 0;
  private readonly lastWaterImpactAt = new Map<number, number>();
  private readonly waterSprayCarry = new Map<number, number>();
  private readonly tmpWaterWheel = new THREE.Vector3();
  private readonly tmpWaterDir = new THREE.Vector3();
  private fovBoost = 0;
  /** Put the play camera straight where it belongs on the next frame instead of easing there. */
  private snapCamera = false;
  private picture: PictureQuality3D = 'best';
  private look = 0;
  private rain: THREE.LineSegments | null = null;
  private rainSig = 'off';

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  get optimization(): Optimization3D {
    return this.opt;
  }

  /** Live real-time rendering & culling telemetry (triangles saved, culled objects, draw calls, FPS). */
  getStats(): RenderStats3D {
    return { ...this.stats, lodCounts: { ...this.stats.lodCounts } };
  }

  /** Get live triangle & LOD info for a specific entity (shown in the Inspector). */
  getEntityMeshStats(entityId: number): EntityMeshStats | null {
    const node = this.nodes.get(entityId);
    if (!node) return null;
    return {
      fullTris: node.fullTris,
      activeTris: node.culledBy === 'none' ? node.tierTris[node.activeTier] : 0,
      tier: node.activeTier,
      culled: node.culledBy,
    };
  }

  /** Toggle LOD Heatmap debug visualization (Green = High, Amber = Medium, Red = Low). */
  setLodHeatmap(enabled: boolean): void {
    if (this.lodHeatmap === enabled) return;
    this.lodHeatmap = enabled;
    if (!enabled) {
      // Restore original PBR materials
      for (const node of this.nodes.values()) {
        for (const tierObj of [node.lodHigh, node.lodMedium, node.lodLow]) {
          tierObj?.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh && this.originalMats.has(m)) {
              m.material = this.originalMats.get(m)!;
            }
          });
        }
      }
    }
  }

  /**
   * Freeze the culling camera at the current viewpoint so you can fly around and visually confirm
   * that everything outside the frustum or behind walls is NOT being rendered!
   */
  setFreezeCulling(freeze: boolean): void {
    if (this.frozenFrustumHelper) {
      this.overlayGroup.remove(this.frozenFrustumHelper);
      this.frozenFrustumHelper.dispose();
      this.frozenFrustumHelper = null;
    }
    if (!freeze) {
      this.frozenCullCamera = null;
      return;
    }
    const snap = this.camera.clone();
    snap.updateMatrixWorld(true);
    snap.updateProjectionMatrix();
    this.frozenCullCamera = snap;
    this.frozenFrustumHelper = new THREE.CameraHelper(snap);
    this.overlayGroup.add(this.frozenFrustumHelper);
  }

  mount(parent: HTMLElement): void {
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.resize(w, h);
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    parent.appendChild(this.canvas);
  }

  /** Connect live Sprite Studio assets so Sprite3D billboards, SpriteRig 3D characters & Tile Studio 3D textures render and update live! */
  setSpriteLookup(fn?: SpriteLookupFn): void {
    this.spriteLookup = fn;
    this.lastMapSig = '';
    this.invalidateSpriteRigs();
  }

  /** Force any `spriteRig` 3D characters to rebuild after editing their source artwork in Sprite Studio. */
  invalidateSpriteRigs(): void {
    for (const node of this.nodes.values()) {
      if (node.meshSig.includes('"spriteRig"')) node.meshSig = '';
    }
  }

  /** The project's "baked model LODs" setting was changed: imported models are loaded again with the other kind of lighter copies. */
  setBakedModelLods(on: boolean): void {
    if (on === this.bakedModelLods) return;
    this.bakedModelLods = on;
    for (const node of this.nodes.values()) {
      if (node.meshSig.includes('"modelAsset"')) node.meshSig = '';
    }
  }

  /** Export an entity's 3D mesh / rigged SpriteRig avatar to a binary `.glb` file. */
  async exportEntityToGlb(entityId: number): Promise<Uint8Array | null> {
    const node = this.nodes.get(entityId);
    const target = node?.avatar?.root ?? node?.lodHigh;
    if (!target) return null;
    return exportObject3DToGlb(target);
  }

  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.renderer.setSize(width, height, false);
    this.postProcess?.resize(width, height);
    const aspect = width / height;
    this.viewportAspect = aspect;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    const viewSize = 14;
    this.orthoCamera.left = -viewSize * aspect;
    this.orthoCamera.right = viewSize * aspect;
    this.orthoCamera.top = viewSize;
    this.orthoCamera.bottom = -viewSize;
    this.orthoCamera.updateProjectionMatrix();
  }

  /** Toggle 3D editor wireframe helpers (Collider3D bounds, Light gizmos, Camera frustums). */
  setShowHelpers(enabled: boolean): void {
    if (this.showHelpers === enabled) return;
    this.showHelpers = enabled;
    for (const node of this.nodes.values()) {
      node.helperSig = '';
      if (!enabled && node.helperGroup) {
        node.group.remove(node.helperGroup);
        disposeObject3D(node.helperGroup);
        node.helperGroup = undefined;
      }
    }
  }

  /** Toggle 3D NavMesh walkable debug wireframe overlay. */
  setShowNavMesh(enabled: boolean): void {
    this.showNavMesh = enabled;
    if (this.navHelper) {
      this.overlayGroup.remove(this.navHelper);
      disposeObject3D(this.navHelper);
      this.navHelper = null;
    }
    if (enabled && nav3dHub.mesh) {
      this.navHelper = buildNavMeshHelper3D(nav3dHub.mesh);
      this.overlayGroup.add(this.navHelper);
    }
  }

  applyEnvironment(asMade?: Partial<Environment3D>): void {
    this.envAsMade = asMade;
    this.picture = camera3dState.player.picture;
    this.look = sceneLook3d.version;
    const env = environmentFor(withLook3d(asMade, sceneLook3d.patch), this.picture);
    const prevQuality = this.opt.globalMeshQuality;
    const prevChunk = this.opt.chunkSize;
    const prevShadowSize = this.opt.shadowMapSize;

    this.env = defaultEnvironment3D(env);
    this.wind.sync(this.env, this.elapsed);
    this.opt = defaultOptimization3D(this.env.optimization);

    this.skyMat.uniforms.topColor!.value.setHex(this.env.skyColor);
    this.skyMat.uniforms.horizonColor!.value.setHex(this.env.horizonColor);
    this.skyMat.uniforms.bottomColor!.value.setHex(this.env.groundColor);
    this.scene.background = new THREE.Color(this.env.skyColor);
    this.scene.fog = this.env.fogEnabled ? new THREE.Fog(this.env.fogColor, this.env.fogNear, this.env.fogFar) : null;
    this.ambientLight.color.setHex(this.env.ambientColor);
    this.ambientLight.intensity = this.env.ambientIntensity;
    this.hemiLight.color.setHex(this.env.horizonColor);
    this.hemiLight.groundColor.setHex(this.env.groundColor);
    this.sunLight.color.setHex(this.env.sunColor);
    this.sunLight.intensity = this.env.sunIntensity;
    // Relative to the target, as syncMap places it: otherwise editing the environment turned the sun until the map was rebuilt.
    const aim = this.sunLight.target.position;
    this.sunLight.position.set(aim.x + this.env.sunX, this.env.sunY, aim.z + this.env.sunZ);
    this.sunLight.shadow.radius = this.env.shadowSoftness ?? 1;
    // Calibrate bias to shadow texel size so slopes avoid acne without detaching tyre contact shadows.
    const shadowBoxSpan = this.sunLight.shadow.camera.right - this.sunLight.shadow.camera.left;
    const shadowBias = computeSunShadowBias(this.env.shadowSoftness ?? 0, shadowBoxSpan, this.opt.shadowMapSize);
    this.sunLight.shadow.bias = shadowBias.bias;
    this.sunLight.shadow.normalBias = shadowBias.normalBias;
    this.renderer.toneMapping = TONE_MAPPING_3D[this.env.toneMapping ?? 'aces'];
    this.sunLight.castShadow = this.env.shadows;
    this.renderer.shadowMap.enabled = this.env.shadows;
    this.renderer.toneMappingExposure = this.env.exposure;
    this.gridHelper.visible = this.env.gridVisible;

    // 1. IBL Environment Reflections (PMREM)
    const nextIblSig = environmentIblCacheKey(this.env);
    if (nextIblSig !== this.iblSig) {
      this.iblSig = nextIblSig;
      const gen = ++this.iblGen;
      this.iblTarget?.dispose();
      this.iblTarget = null;
      this.scene.environment = null;
      buildEnvironmentIBL(this.renderer, this.env, this.loadAssetBytes, (rt) => {
        if (this.disposed || this.iblGen !== gen) {
          rt?.dispose();
          return;
        }
        this.iblTarget?.dispose();
        this.iblTarget = rt;
        this.scene.environment = rt?.texture ?? null;
      });
    }
    this.scene.environmentIntensity = this.env.iblIntensity ?? 0.85;

    // 2. Post-Processing Pipeline (Bloom + Color Grading / Vignette / Chromatic Aberration)
    if (needsPostPipeline3D(this.env)) {
      if (!this.postProcess) {
        const size = new THREE.Vector2();
        this.renderer.getSize(size);
        this.postProcess = new PostProcessPipeline3D(this.renderer, this.scene, this.activeCamera, size.x || 800, size.y || 600, this.beams);
      }
      this.postProcess.configure(this.env.postProcess, this.env);
    } else if (this.postProcess) {
      this.postProcess.enabled = false;
    }

    // 3. Heightmap 3D Terrain
    const tCfg = this.env.terrain;
    const nextTerrainSig = tCfg?.enabled ? JSON.stringify(tCfg) : 'off';
    if (nextTerrainSig !== this.terrainSig) {
      this.terrainSig = nextTerrainSig;
      this.terrainVersion++;
      if (this.terrainMesh) {
        this.scene.remove(this.terrainMesh);
        disposeObject3D(this.terrainMesh);
        this.terrainMesh = null;
      }
      if (tCfg?.enabled) {
        this.terrainMesh = buildTerrainMesh3D(tCfg);
        this.scene.add(this.terrainMesh);
      }
    }

    // 4. Animated 3D Water Plane
    const wCfg = this.env.water;
    const nextWaterSig = wCfg?.enabled ? JSON.stringify(wCfg) : 'off';
    if (nextWaterSig !== this.waterPlaneSig) {
      this.waterPlaneSig = nextWaterSig;
      if (this.waterPlaneMesh) {
        this.scene.remove(this.waterPlaneMesh);
        this.disposeWaterPlane(this.waterPlaneMesh);
        this.waterPlaneMesh = null;
      }
      if (wCfg?.enabled) {
        const build = wCfg.reflections ? buildReflectiveWater3D : buildWaterPlane3D;
        const waterCx = this.env.terrain?.offsetX ?? (this.lastMapRef ? this.lastMapRef.width / 2 : 8);
        const waterCz = this.env.terrain?.offsetZ ?? (this.lastMapRef ? this.lastMapRef.height / 2 : 8);
        this.waterPlaneMesh = build(wCfg, waterCx, waterCz, this.beams);
        this.scene.add(this.waterPlaneMesh);
      }
    }
    // 5. Rain
    const rCfg = this.env.rain;
    const nextRainSig = rCfg?.enabled ? JSON.stringify(rCfg) : 'off';
    if (nextRainSig !== this.rainSig) {
      this.rainSig = nextRainSig;
      if (this.rain) {
        this.scene.remove(this.rain);
        disposeObject3D(this.rain);
        this.rain = null;
      }
      if (rCfg?.enabled) this.scene.add((this.rain = buildRain3D(resolveRain3D(rCfg))));
    }
    this.caustics.uCausticStrength.value = wCfg?.enabled && wCfg.caustics ? (wCfg.causticsStrength ?? 1) : 0;
    if (wCfg && this.waterPlaneMesh) {
      this.caustics.uCausticLevel.value = wCfg.levelY;
      this.caustics.uCausticArea.value.set(this.waterPlaneMesh.position.x, this.waterPlaneMesh.position.z, wCfg.width / 2, wCfg.depth / 2);
    }

    // Apply pixel ratio & shadow resolution optimization settings
    const heavyPost = Boolean(this.env.ambientOcclusion?.enabled || this.env.volumetricFog?.enabled);
    const effectiveDpr = Math.min(window.devicePixelRatio || 1, heavyPost ? Math.min(1, this.opt.pixelRatioCap) : this.opt.pixelRatioCap);
    this.renderer.setPixelRatio(effectiveDpr);
    this.postProcess?.setPixelRatio(effectiveDpr);
    this.causticsApplied = false;
    if (prevShadowSize !== this.opt.shadowMapSize) {
      this.sunLight.shadow.mapSize.set(this.opt.shadowMapSize, this.opt.shadowMapSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
    if (prevChunk !== this.opt.chunkSize) {
      this.lastMapSig = '';
    }
    if (Math.abs(prevQuality - this.opt.globalMeshQuality) > 0.001) {
      for (const n of this.nodes.values()) n.meshSig = '';
    }
  }

  private disposeWaterPlane(mesh: THREE.Mesh): void {
    disposeObject3D(mesh);
    // a reflective plane also owns the picture it renders into
    (mesh as Partial<{ dispose: () => void }>).dispose?.();
  }

  setGridVisible(visible: boolean): void {
    this.gridHelper.visible = visible;
  }

  setWireframe(wireframe: boolean): void {
    this.mapGroup.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (m && !Array.isArray(m) && 'wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = wireframe;
    });
  }

  /**
   * Rebuild 3D TileMap + Voxel Stack into spatial chunks (`chunkSize × chunkSize`) so frustum
   * and distance culling automatically skip off-screen parts of large worlds!
   */
  syncMap(map: TileMap, tileset?: TileSet, force = false): void {
    this.causticsApplied = false;
    this.lastMapRef = map;
    const chunkSize = Math.max(4, Math.min(32, this.opt.chunkSize || 8));
    const sig = `${map.width}x${map.height}:${chunkSize}:${map.stacks.size}:${this.hashMapQuick(map)}`;
    if (!force && sig === this.lastMapSig) return;
    this.lastMapSig = sig;

    while (this.mapGroup.children.length > 0) {
      const ch = this.mapGroup.children[0]!;
      this.mapGroup.remove(ch);
      disposeObject3D(ch);
    }
    this.chunks = [];
    this.waterMeshes = [];

    type BoxInst = { x: number; y: number; z: number; sx: number; sy: number; sz: number; rotY?: number; shape?: 'cube' | 'ramp' | 'stairs' };

    const colorOf = (tileId: number, fallback = 0x556b4d): number => {
      const def = tileset?.[tileId];
      return def ? def.top : fallback;
    };

    const dummy = new THREE.Object3D();
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const rampShape = new THREE.Shape();
    rampShape.moveTo(-0.5, -0.5);
    rampShape.lineTo(0.5, -0.5);
    rampShape.lineTo(0.5, 0.5);
    rampShape.closePath();
    const rampGeo = new THREE.ExtrudeGeometry(rampShape, { depth: 1, bevelEnabled: false });
    rampGeo.translate(0, 0, -0.5);
    rampGeo.rotateY(Math.PI / 2);

    const chunksX = Math.ceil(map.width / chunkSize);
    const chunksZ = Math.ceil(map.height / chunkSize);

    for (let czIdx = 0; czIdx < chunksZ; czIdx++) {
      for (let cxIdx = 0; cxIdx < chunksX; cxIdx++) {
        const x0 = cxIdx * chunkSize;
        const z0 = czIdx * chunkSize;
        const x1 = Math.min(map.width, x0 + chunkSize);
        const z1 = Math.min(map.height, z0 + chunkSize);

        const byColor = new Map<number, BoxInst[]>();
        const waterCells: { x: number; y: number; z: number }[] = [];
        let maxY = 0.5;
        let minY = -1;

        const pushBox = (color: number, inst: BoxInst): void => {
          let arr = byColor.get(color);
          if (!arr) {
            arr = [];
            byColor.set(color, arr);
          }
          arr.push(inst);
          const top = inst.y + inst.sy * 0.5;
          const bot = inst.y - inst.sy * 0.5;
          if (top > maxY) maxY = top;
          if (bot < minY) minY = bot;
        };

        for (let gy = z0; gy < z1; gy++) {
          for (let gx = x0; gx < x1; gx++) {
            const flags = map.flags[gy * map.width + gx] ?? 0;
            if (flags & FLAG.PIT) continue;

            const stack = map.getStack(gx, gy);
            if (stack) {
              const floorH = Math.max(0.25, (stack.floor + 1) * LEVEL_HEIGHT_3D);
              pushBox(colorOf(map.getTile(gx, gy), 0x4b5563), {
                x: gx + 0.5,
                y: floorH / 2 - LEVEL_HEIGHT_3D,
                z: gy + 0.5,
                sx: 1,
                sy: floorH,
                sz: 1,
              });
              for (const b of stack.blocks) {
                const col = colorOf(b.tile, 0x7c8798);
                const cy = b.z * LEVEL_HEIGHT_3D + LEVEL_HEIGHT_3D * 0.5;
                if (b.shape === 'ramp' || b.shape === 'stairs') {
                  pushBox(col, {
                    x: gx + 0.5,
                    y: cy,
                    z: gy + 0.5,
                    sx: 1,
                    sy: LEVEL_HEIGHT_3D,
                    sz: 1,
                    rotY: ((b.rot ?? 0) * Math.PI) / 2,
                    shape: b.shape,
                  });
                } else {
                  pushBox(col, { x: gx + 0.5, y: cy, z: gy + 0.5, sx: 1, sy: LEVEL_HEIGHT_3D, sz: 1 });
                }
              }
              continue;
            }

            const tileId = map.getTile(gx, gy);
            const h = map.getHeight(gx, gy);
            const slope = map.getSlope(gx, gy);
            const isWater = (flags & FLAG.WATER) !== 0;

            if (isWater) {
              waterCells.push({ x: gx + 0.5, y: h * LEVEL_HEIGHT_3D - 0.12, z: gy + 0.5 });
              pushBox(0x1e3a5f, { x: gx + 0.5, y: h * LEVEL_HEIGHT_3D - 0.55, z: gy + 0.5, sx: 1, sy: 0.4, sz: 1 });
              continue;
            }

            const col = colorOf(tileId, tileId === 1 ? 0x4d7c4f : 0x6b7280);
            const slabH = Math.max(LEVEL_HEIGHT_3D, (h + 1) * LEVEL_HEIGHT_3D);
            pushBox(col, {
              x: gx + 0.5,
              y: h * LEVEL_HEIGHT_3D - slabH * 0.5,
              z: gy + 0.5,
              sx: 1,
              sy: slabH,
              sz: 1,
            });

            if (slope) {
              const rotMap: Record<number, number> = {
                [SLOPE.N]: 0,
                [SLOPE.E]: -Math.PI / 2,
                [SLOPE.S]: Math.PI,
                [SLOPE.W]: Math.PI / 2,
              };
              pushBox(col, {
                x: gx + 0.5,
                y: (h + 0.5) * LEVEL_HEIGHT_3D,
                z: gy + 0.5,
                sx: 1,
                sy: LEVEL_HEIGHT_3D,
                sz: 1,
                rotY: rotMap[slope.dir] ?? 0,
                shape: 'ramp',
              });
            }

            const deckH = map.decks[gy * map.width + gx] ?? 0;
            if (deckH > 0) {
              const dt = map.deckTiles[gy * map.width + gx] || tileId;
              pushBox(colorOf(dt, 0x8b6343), {
                x: gx + 0.5,
                y: deckH * LEVEL_HEIGHT_3D - 0.1,
                z: gy + 0.5,
                sx: 1,
                sy: 0.2,
                sz: 1,
              });
            }
          }
        }

        if (byColor.size === 0 && waterCells.length === 0) continue;

        const chunkGroup = new THREE.Group();
        chunkGroup.name = `Chunk_${cxIdx}_${czIdx}`;
        let chunkTris = 0;

        const artOfColor = new Map<number, string>();
        if (tileset && this.spriteLookup) {
          for (const def of Object.values(tileset)) {
            if (def.art && !artOfColor.has(def.top)) artOfColor.set(def.top, def.art);
          }
        }

        for (const [color, items] of byColor) {
          const cubes = items.filter((i) => !i.shape || i.shape === 'cube');
          const ramps = items.filter((i) => i.shape === 'ramp' || i.shape === 'stairs');
          const artName = artOfColor.get(color);
          const tileSprite = artName ? this.spriteLookup?.(artName) : undefined;
          const tileTex = tileSprite ? bakeSpriteFrameTexture(tileSprite, 0, true) : null;

          if (cubes.length > 0) {
            const mat = new THREE.MeshStandardMaterial({
              color: tileTex ? 0xffffff : color,
              map: tileTex ?? undefined,
              roughness: 0.82,
              metalness: 0.04,
            });
            const inst = new THREE.InstancedMesh(boxGeo.clone(), mat, cubes.length);
            inst.castShadow = true;
            inst.receiveShadow = true;
            inst.frustumCulled = false; // Handled at chunk level so InstancedMesh never pops erroneously!
            cubes.forEach((b, idx) => {
              dummy.position.set(b.x, b.y, b.z);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(b.sx, b.sy, b.sz);
              dummy.updateMatrix();
              inst.setMatrixAt(idx, dummy.matrix);
            });
            inst.instanceMatrix.needsUpdate = true;
            inst.userData = { isTileMap: true };
            chunkGroup.add(inst);
            chunkTris += cubes.length * 12;
          }

          if (ramps.length > 0) {
            const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.78, metalness: 0.05 });
            const inst = new THREE.InstancedMesh(rampGeo.clone(), mat, ramps.length);
            inst.castShadow = true;
            inst.receiveShadow = true;
            inst.frustumCulled = false;
            ramps.forEach((b, idx) => {
              dummy.position.set(b.x, b.y, b.z);
              dummy.rotation.set(0, b.rotY ?? 0, 0);
              dummy.scale.set(b.sx, b.sy, b.sz);
              dummy.updateMatrix();
              inst.setMatrixAt(idx, dummy.matrix);
            });
            inst.instanceMatrix.needsUpdate = true;
            inst.userData = { isTileMap: true };
            chunkGroup.add(inst);
            chunkTris += ramps.length * countGeometryTriangles(rampGeo);
          }
        }

        if (waterCells.length > 0) {
          const wGeo = new THREE.BoxGeometry(1, 0.16, 1);
          const wMat = new THREE.MeshStandardMaterial({
            color: 0x2563eb,
            roughness: 0.15,
            metalness: 0.35,
            transparent: true,
            opacity: 0.78,
          });
          const wInst = new THREE.InstancedMesh(wGeo, wMat, waterCells.length);
          wInst.receiveShadow = true;
          wInst.frustumCulled = false;
          waterCells.forEach((c, idx) => {
            dummy.position.set(c.x, c.y, c.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            wInst.setMatrixAt(idx, dummy.matrix);
          });
          wInst.instanceMatrix.needsUpdate = true;
          chunkGroup.add(wInst);
          this.waterMeshes.push(wInst);
          chunkTris += waterCells.length * 12;
        }

        const bounds = new THREE.Box3(new THREE.Vector3(x0, minY, z0), new THREE.Vector3(x1, maxY, z1));
        const center = new THREE.Vector3();
        bounds.getCenter(center);
        this.mapGroup.add(chunkGroup);
        this.chunks.push({ group: chunkGroup, bounds, center, tris: chunkTris });
      }
    }

    boxGeo.dispose();
    rampGeo.dispose();

    const cx = map.width / 2;
    const cz = map.height / 2;
    this.gridHelper.position.set(cx, 0.004, cz);
    this.sunLight.target.position.set(cx, 0, cz);
    this.sunLight.position.set(cx + this.env.sunX, this.env.sunY, cz + this.env.sunZ);
  }

  private hashMapQuick(map: TileMap): number {
    let h = 2166136261;
    const mix = (n: number): void => {
      h ^= n;
      h = Math.imul(h, 16777619);
    };
    const step = Math.max(1, Math.floor((map.width * map.height) / 512));
    for (let i = 0; i < map.tiles.length; i += step) {
      mix(map.tiles[i]!);
      mix(map.heights[i]!);
      mix(map.slopes[i]!);
      mix(map.flags[i]!);
      mix(map.decks[i]!);
    }
    for (const s of map.stacks.values()) {
      mix(s.floor);
      mix(s.blocks.length);
      for (const b of s.blocks) {
        mix(b.z);
        mix(b.tile);
      }
    }
    return h >>> 0;
  }

  applyMocapPose(entityId: number, pose: HumanoidPoseData, options?: { body?: boolean; face?: boolean; rootMotion?: boolean }): void {
    const body = options?.body !== false;
    const face = options?.face !== false;
    const rootMotion = options?.rootMotion !== false;
    this.pendingPoses.set(entityId, {
      pose,
      body,
      face,
      rootMotion,
    });
    const node = this.nodes.get(entityId);
    if (node?.avatar) {
      if (!body && node.mocapBodyActive) {
        node.avatar.resetPose();
        node.mocapBodyActive = false;
      }
      node.avatar.applyPose(pose, { body, face, rootMotion });
    }
  }

  /** Explicitly release mocap pose ownership for an entity so baked GLTF animations (ModelAnimator) resume cleanly. */
  clearMocapPose(entityId: number): void {
    const had = this.pendingPoses.delete(entityId);
    const node = this.nodes.get(entityId);
    if (!node) return;
    if (node.mocapBodyActive) {
      node.avatar?.resetPose();
      node.mocapBodyActive = false;
    } else if (had && node.avatar) {
      node.avatar.resetPose();
    }
  }

  getEntityObject(entityId: number): THREE.Group | undefined {
    return this.nodes.get(entityId)?.group;
  }

  setSelection(entityId: number | null): void {
    this.setSelections(entityId !== null ? [entityId] : []);
  }

  /** Highlight one or multiple selected 3D entities simultaneously. */
  setSelections(entityIds: number[]): void {
    if (this.selectionBox) {
      this.overlayGroup.remove(this.selectionBox);
      this.selectionBox.dispose();
      this.selectionBox = null;
    }
    for (const b of this.selectionBoxes) {
      this.overlayGroup.remove(b);
      b.dispose();
    }
    this.selectionBoxes = [];

    for (let i = 0; i < entityIds.length; i++) {
      const node = this.nodes.get(entityIds[i]!);
      if (!node) continue;
      const box = new THREE.BoxHelper(node.group, i === 0 ? 0x38bdf8 : 0xa855f7);
      this.overlayGroup.add(box);
      this.selectionBoxes.push(box);
      if (i === 0) this.selectionBox = box;
    }
  }

  /** The game went to another scene: forget every object and the camera's place (ids start again in a new scene). */
  resetScene(): void {
    for (const [id, node] of this.nodes) this.removeNode(id, node);
    this.pendingPoses.clear();
    this.lastMapSig = '';
    this.headingYaw = null;
    this.chaseFrom = null;
    this.chaseSmoothY = null;
    this.causticsApplied = false;
    this.waterImpactIdx = 0;
    this.waterRippleWheelToggle = 0;
    this.lastWaterImpactAt.clear();
    this.waterSprayCarry.clear();
    const wm = this.waterPlaneMesh?.material as THREE.ShaderMaterial | undefined;
    const impacts = wm?.uniforms?.uWaterImpacts?.value as THREE.Vector4[] | undefined;
    if (impacts) for (const slot of impacts) slot.set(0, 0, -100, 0);
    if (this.waterSpray) {
      this.waterSpray.dispose();
      this.waterSpray = null;
    }
    this.fovBoost = 0;
    this.snapCamera = true;
  }

  private syncEntityPoseAndAnimation(e: Entity, node: EntityNode3D, dt: number): void {
    const pending = this.pendingPoses.get(e.id);
    const bodyOwnedByMocap = Boolean(pending && pending.body && node.avatar && (node.follow || node.activeTier === 'high'));
    if (bodyOwnedByMocap) {
      if (!node.mocapBodyActive) {
        node.avatar?.resetPose();
        node.mocapBodyActive = true;
      }
    } else {
      if (node.mocapBodyActive) {
        node.avatar?.resetPose();
        node.mocapBodyActive = false;
      }
      node.animator?.update(dt);
    }
    const face = node.face.weights(e.get<Face3D>(C3D.Face3D), this.elapsed, e.id);
    if (face) {
      setMorphs(node.group, face);
      if (node.avatar instanceof ProceduralHumanoidAvatar) node.avatar.applyPose({ bones: {}, blendshapes: face }, { body: false });
    }

    if (pending && node.avatar && (node.follow || node.activeTier === 'high')) {
      node.avatar.applyPose(pending.pose, pending);
    }
  }

  private removeNode(id: number, node: EntityNode3D): void {
    node.group.parent?.remove(node.group);
    if (node.vehicleShadow) {
      this.scene.remove(node.vehicleShadow.mesh);
      disposeObject3D(node.vehicleShadow.mesh);
      node.vehicleShadow = undefined;
    }
    this.clearVisual(node);
    node.particles?.dispose();
    node.sprite3d?.dispose();
    disposeObject3D(node.group);
    this.nodes.delete(id);
    this.pendingPoses.delete(id);
    this.lastWaterImpactAt.delete(id);
    this.waterSprayCarry.delete(id);
  }

  syncWorld(world: World, dt = 1 / 60, useSceneCamera = false): void {
    if (this.picture !== camera3dState.player.picture || this.look !== sceneLook3d.version) this.applyEnvironment(this.envAsMade);
    this.elapsed += dt;
    this.wind.uniforms.uWindTime.value = this.elapsed;
    if (this.rain) (this.rain.material as THREE.ShaderMaterial).uniforms.uTime!.value = this.elapsed;
    this.lastFrameMs = dt * 1000;
    this.fpsAccum += dt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.35) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    const aliveIds = new Set<number>();
    this.sceneIdToEntityId.clear();

    for (const e of world.all()) {
      aliveIds.add(e.id);
      const meta = e.get<{ sceneId?: string }>('meta');
      if (meta?.sceneId) this.sceneIdToEntityId.set(meta.sceneId, e.id);
    }

    for (const [id, node] of this.nodes) {
      if (!aliveIds.has(id)) this.removeNode(id, node);
    }

    for (const e of world.all()) {
      let node = this.nodes.get(e.id);
      if (!node) {
        const group = new THREE.Group();
        group.name = e.name || `Entity_${e.id}`;
        group.userData = { entityId: e.id };
        this.entitiesGroup.add(group);
        node = {
          id: e.id,
          group,
          activeTier: 'high',
          fullTris: 0,
          tierTris: { high: 0, medium: 0, low: 0 },
          meshVisible: true,
          face: new ModelFace(),
          culledBy: 'none',
          localBox: new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5)),
          scatterSig: '',
          helperSig: '',
          meshSig: '',
          lightSig: '',
          labelSig: '',
        };
        this.nodes.set(e.id, node);
      }
      this.syncEntityVisual(e, node);
      this.syncEntitySprite3D(e, node, dt);
      this.syncEntityLight(e, node);
      this.syncEntityLabel(e, node, useSceneCamera);
      this.syncEntityScatter(e, node);
      if (this.showHelpers) this.syncEntityHelpers(e, node);
      this.syncEntityPoseAndAnimation(e, node, dt);
    }

    // Resolve hierarchical parent/child transforms AND runtime BoneSocket3D attachments!
    for (const e of world.all()) {
      const node = this.nodes.get(e.id);
      if (!node) continue;
      const t3 = e.get<Transform3D>(C3D.Transform3D);
      const tIso = e.get<TransformIso>(C.Transform);
      const socket = e.get<BoneSocket3D>(C3D.BoneSocket3D);

      if (socket && socket.enabled && socket.targetEntity) {
        let hostId = this.sceneIdToEntityId.get(socket.targetEntity);
        if (hostId === undefined) {
          const byTag = world.withTag(socket.targetEntity)[0];
          if (byTag) hostId = byTag.id;
        }
        const hostNode = hostId !== undefined && hostId !== e.id ? this.nodes.get(hostId) : undefined;
        const boneObj =
          hostNode?.avatar?.getBoneObject(socket.bone as HumanoidBoneName) ??
          hostNode?.creatureRig?.getBoneObject(socket.bone) ??
          hostNode?.group;
        if (boneObj) {
          if (node.group.parent !== boneObj) boneObj.add(node.group);
          node.group.position.set(socket.offsetX || 0, socket.offsetY || 0, socket.offsetZ || 0);
          node.group.rotation.set(
            (socket.rotX || 0) * DEG2RAD,
            (socket.rotY || 0) * DEG2RAD,
            (socket.rotZ || 0) * DEG2RAD,
          );
          const sc = socket.scale ?? 1;
          node.group.scale.set((t3?.sx || 1) * sc, (t3?.sy || 1) * sc, (t3?.sz || 1) * sc);
          continue;
        }
      }

      const parentId = t3?.parent ? this.sceneIdToEntityId.get(t3.parent) : undefined;
      const desiredParent = parentId !== undefined && parentId !== e.id ? (this.nodes.get(parentId)?.group ?? this.entitiesGroup) : this.entitiesGroup;
      if (node.group.parent !== desiredParent) {
        desiredParent.add(node.group);
      }

      if (t3) {
        if (useSceneCamera && tIso && !t3.parent && e.has(C.Body)) {
          node.group.position.set(tIso.x, tIso.h * LEVEL_HEIGHT_3D, tIso.y);
          t3.x = tIso.x;
          t3.y = tIso.h * LEVEL_HEIGHT_3D;
          t3.z = tIso.y;
        } else {
          node.group.position.set(t3.x, t3.y, t3.z);
        }
        node.group.rotation.set(t3.rx * DEG2RAD, t3.ry * DEG2RAD, t3.rz * DEG2RAD);
        node.group.scale.set(t3.sx || 1, t3.sy || 1, t3.sz || 1);
      } else if (tIso) {
        node.group.position.set(tIso.x, tIso.h * LEVEL_HEIGHT_3D, tIso.y);
        const yaw = ((2 - tIso.facing) * Math.PI) / 4;
        node.group.rotation.set(0, yaw, 0);
        node.group.scale.set(1, 1, 1);
      }
    }

    // Sync particles (after transforms & parenting so worldSpace/minSpeed use current-frame world positions),
    // and pose GLB sub-node wheels + grounded contact shadows for vehicles.
    for (const e of world.all()) {
      const node = this.nodes.get(e.id);
      if (!node) continue;
      this.syncEntityParticles(e, node, dt);
      const veh = e.get<Vehicle3D>(C3D.Vehicle3D);
      if (!veh) {
        if (node.vehicleShadow) {
          this.scene.remove(node.vehicleShadow.mesh);
          disposeObject3D(node.vehicleShadow.mesh);
          node.vehicleShadow = undefined;
        }
        continue;
      }
      this.syncVehicleWheels(e, node, veh);
      this.syncVehicleContactShadow(e, node, veh);
    }
    this.syncWaterInteraction(world, dt);

    // Tick animated ShaderMaterials (hologram, water, fresnelGlow, custom GLSL, Water3D plane)
    if (this.waterPlaneMesh) {
      const wm = this.waterPlaneMesh.material as THREE.ShaderMaterial;
      if (wm.uniforms?.uTime) wm.uniforms.uTime.value = this.elapsed;
      if (wm.uniforms?.uSunDir) {
        wm.uniforms.uSunDir.value.copy(this.sunLight.position).sub(this.sunLight.target.position).normalize();
        wm.uniforms.uSunColor!.value.copy(this.sunLight.color).multiplyScalar(this.sunLight.intensity);
      }
    }
    if (this.caustics.uCausticStrength.value > 0) {
      this.caustics.uCausticTime.value = this.elapsed;
      if (!this.causticsApplied) {
        applyCaustics3D(this.scene, this.caustics);
        this.causticsApplied = true;
      }
    } else {
      this.causticsApplied = false;
    }
    this.dirt.sync(world, this.sceneIdToEntityId); // (after anything else that changes materials)
    for (const node of this.nodes.values()) {
      node.visual?.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
        if (m && m.userData?.animatedShader && m.uniforms?.uTime) {
          m.uniforms.uTime.value = this.elapsed;
        }
      });
    }

    for (const w of this.waterMeshes) {
      w.position.y = Math.sin(this.elapsed * 2.1) * 0.02;
    }

    for (const b of this.selectionBoxes) {
      b.update();
    }

    if (useSceneCamera) {
      this.updatePlayCamera(world, dt);
      playViews.set(world, this);
    }

    // Sync 3D Spatial Audio listener & camera3dState every frame!
    const camPos = new THREE.Vector3();
    const camDir = new THREE.Vector3();
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.activeCamera.quaternion).normalize();
    this.activeCamera.getWorldPosition(camPos);
    this.activeCamera.getWorldDirection(camDir);
    const camRight = new THREE.Vector3().crossVectors(camDir, camUp).normalize();
    camera3dState.pos = { x: camPos.x, y: camPos.y, z: camPos.z };
    camera3dState.forward = { x: camDir.x, y: camDir.y, z: camDir.z };
    camera3dState.right = { x: camRight.x, y: camRight.y, z: camRight.z };
    spatialAudio3d.setListener(camera3dState.pos, camera3dState.forward, { x: camUp.x, y: camUp.y, z: camUp.z });

    // Bound 3D label sprite scales against active camera distance so signs never clip or overwhelm compact viewports.
    const camPersp = this.activeCamera instanceof THREE.PerspectiveCamera ? this.activeCamera : null;
    const fovFactor = camPersp ? 2 * Math.tan((camPersp.fov * DEG2RAD) / 2) * (camPersp.aspect || 1.6) : 10;
    const labelPos = new THREE.Vector3();
    for (const node of this.nodes.values()) {
      const spr = node.label;
      if (!spr) continue;
      const base = spr.userData.baseScale as { x: number; y: number; contentFraction: number } | undefined;
      if (!base) continue;
      spr.getWorldPosition(labelPos);
      const dist = Math.max(0.5, labelPos.distanceTo(camPos));
      const maxPillW = dist * fovFactor * 0.44;
      const pillW = base.x * base.contentFraction;
      const shrink = pillW > maxPillW ? Math.max(0.25, maxPillW / pillW) : 1;
      spr.scale.set(base.x * shrink, base.y * shrink, 1);
    }
  }

  private setTierObjects(
    node: EntityNode3D,
    high: THREE.Object3D,
    medium: THREE.Object3D | undefined,
    low: THREE.Object3D | undefined,
    fullTris: number,
  ): void {
    this.causticsApplied = false;
    if (node.wind) {
      for (const tier of [high, medium, low]) {
        if (tier) this.wind.attach(tier, node.wind, '', !(tier as THREE.Mesh).isMesh);
      }
    }
    node.lodHigh = high;
    node.lodMedium = medium;
    node.lodLow = low;
    node.visual = high;
    node.fullTris = Math.max(fullTris, countObjectTriangles(high));
    node.tierTris = {
      high: countObjectTriangles(high),
      medium: medium ? countObjectTriangles(medium) : countObjectTriangles(high),
      low: low ? countObjectTriangles(low) : medium ? countObjectTriangles(medium) : countObjectTriangles(high),
    };
    // measured before it joins its object: a model arrives after the object has been placed, and its place must not count twice
    node.localBox.setFromObject(high);
    if (node.localBox.isEmpty()) {
      node.localBox.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
    }
    node.group.add(high);
    if (medium) {
      medium.visible = false;
      node.group.add(medium);
    }
    if (low) {
      low.visible = false;
      node.group.add(low);
    }
    node.activeTier = 'high';
  }

  private syncEntityVisual(e: Entity, node: EntityNode3D): void {
    const mesh3d = e.get<Mesh3D>(C3D.Mesh3D);
    const sprite = e.get<Sprite>(C.Sprite);

    if (mesh3d) {
      node.lodCfg = mesh3d.lod;
      node.meshVisible = mesh3d.visible !== false;
      const effectiveQ = Math.max(0.08, Math.min(1, (mesh3d.meshQuality ?? 1) * this.opt.globalMeshQuality));
      const medQ = Math.max(0.08, Math.min(0.95, (mesh3d.lod?.mediumQuality ?? 0.45) * effectiveQ));
      const lowQ = Math.max(0.06, Math.min(0.75, (mesh3d.lod?.lowQuality ?? 0.18) * effectiveQ));

      const windMode = e.has(C3D.Vehicle3D) && (!mesh3d.windMode || mesh3d.windMode === 'auto') ? 'off' : mesh3d.windMode;
      const sig = JSON.stringify({
        shape: mesh3d.shape,
        name: e.name,
        windMode, windScale: mesh3d.windScale,
        w: mesh3d.w,
        h: mesh3d.h,
        d: mesh3d.d,
        radius: mesh3d.radius,
        segments: mesh3d.segments,
        visible: mesh3d.visible,
        modelAsset: mesh3d.modelAsset,
        modelOwnSize: mesh3d.modelOwnSize,
        mat: mesh3d.material,
        hum: mesh3d.humanoid,
        creature: mesh3d.creature,
        rig: mesh3d.spriteRig,
        q: Math.round(effectiveQ * 100),
        mq: Math.round(medQ * 100),
        lq: Math.round(lowQ * 100),
      });
      // the clip is not part of the signature: changing it fades across rather than loading the model again
      node.animator?.play(mesh3d.modelClip || (mesh3d.shape === 'creature' ? 'idle' : undefined));
      node.outfit?.wear(mesh3d.outfit); // nor is what it wears: the body stays while clothes change
      if (sig === node.meshSig) return;
      node.meshSig = sig;
      this.clearVisual(node);
      node.wind = { windMode, windScale: mesh3d.windScale };

      if (!mesh3d.visible || mesh3d.shape === 'empty') {
        node.fullTris = 0;
        node.tierTris = { high: 0, medium: 0, low: 0 };
        return;
      }

      if (mesh3d.shape === 'humanoid') {
        const hum = mesh3d.humanoid;
        const inlineFace = hum?.faceTexture?.startsWith('data:') || hum?.faceTexture?.startsWith('blob:') ? hum.faceTexture : undefined;
        const avatar = new ProceduralHumanoidAvatar(hum ? { ...hum, faceTexture: inlineFace } : undefined);
        if (hum?.faceTexture && !inlineFace && this.loadAssetBytes) {
          void this.loadAssetBytes(hum.faceTexture).then((bytes) => {
            if (!bytes || this.disposed || node.avatar !== avatar) return;
            const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }));
            avatar.setFacePhotoTexture(url);
          });
        }
        avatar.root.traverse((o) => {
          o.userData = { entityId: e.id };
        });
        node.avatar = avatar;
        const medProxy = buildLowPolyHumanoidProxy(mesh3d.humanoid, 'medium', e.id);
        const lowProxy = buildLowPolyHumanoidProxy(mesh3d.humanoid, 'low', e.id);
        this.setTierObjects(node, avatar.root, medProxy, lowProxy, countObjectTriangles(avatar.root));
        return;
      }

      if (mesh3d.shape === 'creature') {
        const rig = new ProceduralCreatureRig(makeCreatureAppearance(mesh3d.creature));
        rig.root.traverse((o) => {
          o.userData = { entityId: e.id };
        });
        node.creatureRig = rig;
        const clips = generateCreatureClips(rig);
        node.animator = new ModelAnimator(rig.root, clips);
        node.animator.play(mesh3d.modelClip || 'idle');
        this.setTierObjects(node, rig.root, undefined, undefined, countObjectTriangles(rig.root));
        return;
      }

      if (mesh3d.shape === 'spriteRig') {
        const rigCfg = makeSpriteRig3D(mesh3d.spriteRig);
        const mountRig = (frontImg: RgbaImage2D, backImg?: RgbaImage2D): void => {
          if (this.disposed) return;
          this.clearVisual(node);
          const hiRes = Math.max(18, Math.round(rigCfg.resolution * Math.sqrt(effectiveQ)));
          const avatar = new InflatedSpriteAvatar(frontImg, { ...rigCfg, resolution: hiRes }, { backImg, material: mesh3d.material });
          avatar.root.traverse((o) => {
            o.userData = { entityId: e.id };
          });
          node.avatar = avatar;
          const med = new InflatedSpriteAvatar(frontImg, { ...rigCfg, resolution: Math.max(16, Math.round(hiRes * 0.55)), autoRig: false }, { backImg, material: mesh3d.material }).root;
          const low = new InflatedSpriteAvatar(frontImg, { ...rigCfg, resolution: Math.max(12, Math.round(hiRes * 0.35)), autoRig: false }, { backImg, material: mesh3d.material }).root;
          for (const g of [med, low]) g.traverse((o) => { o.userData = { entityId: e.id }; });
          this.setTierObjects(node, avatar.root, med, low, countObjectTriangles(avatar.root));
        };

        const spData = rigCfg.spriteAsset ? this.spriteLookup?.(rigCfg.spriteAsset) : undefined;
        const backData = rigCfg.backSpriteAsset ? this.spriteLookup?.(rigCfg.backSpriteAsset) : undefined;
        if (spData) {
          mountRig(spriteDataToRgba(spData, 0), backData ? spriteDataToRgba(backData, 0) : undefined);
          return;
        }
        if (rigCfg.spriteAsset && /\.(png|webp|jpg|jpeg)$/i.test(rigCfg.spriteAsset) && this.loadAssetBytes) {
          // Decode dropped PNG image into RGBA pixels for 2D->3D inflation!
          void this.loadAssetBytes(rigCfg.spriteAsset).then((bytes) => {
            if (!bytes || this.disposed) return;
            const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }));
            const img = new Image();
            img.onload = () => {
              const cw = Math.min(256, Math.max(8, img.naturalWidth));
              const ch = Math.min(256, Math.max(8, img.naturalHeight));
              const c = document.createElement('canvas');
              c.width = cw;
              c.height = ch;
              const ctx = c.getContext('2d');
              if (ctx) {
                ctx.drawImage(img, 0, 0, cw, ch);
                const idata = ctx.getImageData(0, 0, cw, ch);
                mountRig({ width: cw, height: ch, rgba: idata.data });
              }
              URL.revokeObjectURL(url);
            };
            img.onerror = () => URL.revokeObjectURL(url);
            img.src = url;
          });
          return;
        }
        // Built-in demo pixel-art hero so the user immediately sees a live inflated 3D rigged character!
        mountRig(makeDemoSpriteRigImage());
        return;
      }

      if (mesh3d.shape === 'gltf' && mesh3d.modelAsset) {
        this.loadGltfIntoNode(e.id, node, mesh3d.modelAsset, mesh3d.modelClip, effectiveQ, medQ, lowQ, mesh3d.material, mesh3d.modelOwnSize, () => mesh3d.outfit);
        return;
      }

      const flexible = mesh3d.shape === 'plane' && windMode !== 'off' && (mesh3d.windScale ?? 1) > 0 &&
        (windMode && windMode !== 'auto' ? true : Boolean(windForName(e.name)));
      const fullGeo = createPrimitiveGeometry(mesh3d, 1.0, flexible);
      const fullTris = countGeometryTriangles(fullGeo);
      fullGeo.dispose();

      const makeTierMesh = (q: number): THREE.Mesh => {
        let geo = createPrimitiveGeometry(mesh3d, q, flexible);
        if (!flexible && q < 0.9 && countGeometryTriangles(geo) > 24 && (mesh3d.shape === 'box' || mesh3d.shape === 'plane')) {
          const simp = simplifyGeometry(geo, q);
          geo.dispose();
          geo = simp;
        }
        const mat = createAdvancedMaterial3D(makeMaterial3D(mesh3d.material), this.loadAssetBytes);
        const m = new THREE.Mesh(geo, mat);
        m.name = e.name;
        m.castShadow = mesh3d.material.castShadow;
        m.receiveShadow = mesh3d.material.receiveShadow;
        if (mesh3d.shape !== 'plane' && mesh3d.shape !== 'torus') {
          const halfH = mesh3d.shape === 'sphere' ? mesh3d.radius || 0.5 : (mesh3d.h || 1) * 0.5;
          m.position.y = halfH;
        } else if (mesh3d.shape === 'torus') {
          m.position.y = (mesh3d.radius || 0.5) + 0.15;
        }
        m.userData = { entityId: e.id };
        return m;
      };

      const highMesh = makeTierMesh(effectiveQ);
      const medMesh = makeTierMesh(medQ);
      const lowMesh = makeTierMesh(lowQ);
      this.setTierObjects(node, highMesh, medMesh, lowMesh, fullTris);
      return;
    }

    node.wind = undefined;
    if (sprite) {
      // If this 2D Sprite has real Sprite Studio artwork (and no Mesh3D/Sprite3D), Sprite3D renders it as an HD-2D billboard!
      if (!e.has(C3D.Sprite3D) && sprite.asset && this.spriteLookup?.(sprite.asset)) {
        if (node.visual) {
          this.clearVisual(node);
          node.meshSig = '';
        }
        return;
      }
      node.meshVisible = sprite.visible;
      const sig = `sprite:${sprite.shape}:${sprite.color}:${sprite.w}:${sprite.d}:${sprite.height}:${sprite.visible}:${sprite.alpha ?? 1}`;
      if (sig === node.meshSig) return;
      node.meshSig = sig;
      this.clearVisual(node);
      if (!sprite.visible) return;
      const h3 = Math.max(0.2, sprite.height * LEVEL_HEIGHT_3D);
      const geo =
        sprite.shape === 'diamond'
          ? new THREE.OctahedronGeometry(Math.max(sprite.w, sprite.d) * 0.45)
          : new THREE.BoxGeometry(sprite.w || 0.6, h3, sprite.d || 0.6);
      const mat = new THREE.MeshStandardMaterial({
        color: sprite.color,
        roughness: 0.6,
        metalness: 0.08,
        transparent: (sprite.alpha ?? 1) < 1,
        opacity: sprite.alpha ?? 1,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = h3 * 0.5;
      mesh.castShadow = !sprite.noShadow;
      mesh.receiveShadow = true;
      mesh.userData = { entityId: e.id };
      this.setTierObjects(node, mesh, undefined, undefined, countGeometryTriangles(geo));
    }
  }

  private clearVisual(node: EntityNode3D): void {
    this.dirt.remove(node.id);
    node.outfit?.dispose();
    node.outfit = undefined;
    for (const tier of [node.lodHigh, node.lodMedium, node.lodLow]) {
      if (!tier) continue;
      node.group.remove(tier);
      // Procedural avatars own their original materials separately. Restore heatmap
      // replacements before disposal so the cached originals are released as well.
      tier.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const original = this.originalMats.get(m);
        if (original) { m.material = original; this.originalMats.delete(m); }
        if ((tier === node.avatar?.root && !(node.avatar instanceof GltfHumanoidAdapter)) || tier === node.creatureRig?.root) {
          for (const mat of [m.material].flat()) if (windPatch3D(mat)) mat.dispose();
        }
      });
      if (tier === node.avatar?.root) {
        node.avatar.dispose();
        node.avatar = undefined;
      } else if (tier === node.creatureRig?.root) {
        node.creatureRig.dispose();
        node.creatureRig = undefined;
      } else {
        disposeObject3D(tier);
      }
    }
    node.lodHigh = undefined;
    node.lodMedium = undefined;
    node.lodLow = undefined;
    node.visual = undefined;
    node.animator = undefined;
    node.follow = undefined;
    node.modelLoading = undefined;
    node.wheelNodes = undefined;
  }

  private syncVehicleWheels(e: Entity, node: EntityNode3D, cfg: Vehicle3D): void {
    const state = e.get<VehicleState3D>('state:vehicle3d');
    if (!state || !node.lodHigh) return;
    if (!node.wheelNodes) {
      const map = new Map<string, { objs: THREE.Object3D[]; restPos: THREE.Vector3; restQuats: THREE.Quaternion[] }>();
      const tiers = [node.lodHigh, node.lodMedium, node.lodLow].filter((t): t is THREE.Object3D => Boolean(t));
      for (const wheel of cfg.wheels) {
        if (typeof wheel.node !== 'string' || !wheel.node || this.sceneIdToEntityId.has(wheel.node) || map.has(wheel.node)) continue;
        const objs: THREE.Object3D[] = [];
        for (const tier of tiers) {
          const found = tier.getObjectByName(wheel.node);
          if (found) objs.push(found);
        }
        if (objs.length > 0) {
          map.set(wheel.node, {
            objs,
            restPos: objs[0]!.position.clone(),
            restQuats: objs.map((o) => o.quaternion.clone()),
          });
        }
      }
      node.wheelNodes = map;
    }
    if (node.wheelNodes.size === 0) return;
    const xAxis = new THREE.Vector3(1, 0, 0);
    const yAxis = new THREE.Vector3(0, 1, 0);
    const qSteer = new THREE.Quaternion();
    const qSpin = new THREE.Quaternion();
    for (const [i, wheel] of cfg.wheels.entries()) {
      if (typeof wheel.node !== 'string') continue;
      const entry = node.wheelNodes.get(wheel.node);
      const wState = state.wheels[i];
      if (!entry || !wState) continue;
      const localY = wheel.connection.y - wState.suspensionLength;
      qSteer.setFromAxisAngle(yAxis, wState.steer);
      qSpin.setFromAxisAngle(xAxis, wState.spin);
      qSteer.multiply(qSpin);
      for (let oi = 0; oi < entry.objs.length; oi++) {
        const obj = entry.objs[oi]!;
        obj.position.set(entry.restPos.x, localY, entry.restPos.z);
        obj.quaternion.copy(qSteer).multiply(entry.restQuats[oi]!);
      }
    }
  }

  private syncVehicleContactShadow(e: Entity, node: EntityNode3D, cfg: Vehicle3D): void {
    if (!this.env.shadows || !node.meshVisible || !cfg.wheels.length) {
      if (node.vehicleShadow) node.vehicleShadow.mesh.visible = false;
      return;
    }
    if (!node.vehicleShadow) {
      node.vehicleShadow = createVehicleContactShadow();
      this.scene.add(node.vehicleShadow.mesh);
    }
    const shadow = node.vehicleShadow;
    shadow.mesh.visible = true;
    node.group.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    node.group.matrixWorld.decompose(pos, quat, scl);
    const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    const yaw = Math.atan2(nose.x, nose.z);
    const state = e.get<VehicleState3D>('state:vehicle3d');
    const groundedMask = state ? state.wheels.map((w) => (w.grounded ? 1 : 0)).join('') : '1111';
    const key = `${Math.round(pos.x * 100)},${Math.round(pos.y * 100)},${Math.round(pos.z * 100)},${Math.round(yaw * 200)},${groundedMask},${this.terrainVersion}`;
    if (key === shadow.lastKey) return;
    shadow.lastKey = key;

    let maxX = 0.8;
    let maxZ = 1.3;
    let wheelRadius = 0.34;
    for (const w of cfg.wheels) {
      maxX = Math.max(maxX, Math.abs(w.connection.x));
      maxZ = Math.max(maxZ, Math.abs(w.connection.z));
      wheelRadius = Math.max(wheelRadius, w.radius);
    }
    const halfW = maxX + 0.72;
    const halfL = maxZ + 1.1;
    const bodyHalfW = Math.max(0.45, maxX - 0.22);
    const bodyHalfL = Math.max(0.9, maxZ + 0.28);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    const rawCenterGround = sampleWorldGroundY(pos.x, pos.z, this.lastMapRef, this.env.terrain, -Infinity);
    const centerGround = Number.isFinite(rawCenterGround) ? rawCenterGround : 0;
    const lift = Math.max(0, pos.y - centerGround - wheelRadius * 1.1);
    const airFade = Math.max(0, Math.min(1, 1 - lift / 1.4));
    const soft = (d: number, r0: number): number => {
      const t = Math.max(0, 1 - d / r0);
      return t * t;
    };

    const { positions, colors } = shadow;
    let vi = 0;
    for (let j = 0; j <= SHADOW_GRID_Z; j++) {
      const lz = (j / SHADOW_GRID_Z - 0.5) * 2 * halfL;
      for (let i = 0; i <= SHADOW_GRID_X; i++) {
        const lx = (i / SHADOW_GRID_X - 0.5) * 2 * halfW;
        const wx = pos.x + lx * cosY + lz * sinY;
        const wz = pos.z - lx * sinY + lz * cosY;
        const rawGy = sampleWorldGroundY(wx, wz, this.lastMapRef, this.env.terrain, -Infinity);
        const gy = Number.isFinite(rawGy) ? rawGy : 0;
        const qx = Math.max(Math.abs(lx) - bodyHalfW, 0);
        const qz = Math.max(Math.abs(lz) - bodyHalfL, 0);
        let alpha = 0.56 * soft(Math.hypot(qx, qz), 0.72) * airFade;
        for (let wi = 0; wi < cfg.wheels.length; wi++) {
          const w = cfg.wheels[wi]!;
          const wGrounded = !state || state.wheels[wi]?.grounded !== false;
          if (!wGrounded) continue;
          const tyreAlpha = 0.84 * soft(Math.hypot((lx - w.connection.x) / 0.34, (lz - w.connection.z) / (w.radius * 1.75)), 1.0);
          if (tyreAlpha > alpha) alpha = tyreAlpha;
        }
        positions[vi * 3] = wx;
        positions[vi * 3 + 1] = gy + 0.015;
        positions[vi * 3 + 2] = wz;
        // Subtle warm-dark umber shadow colour so sunlit sand stays rich underneath.
        colors[vi * 4] = 0.07;
        colors[vi * 4 + 1] = 0.045;
        colors[vi * 4 + 2] = 0.03;
        colors[vi * 4 + 3] = Math.min(0.88, alpha);
        vi++;
      }
    }
    shadow.mesh.geometry.attributes.position!.needsUpdate = true;
    shadow.mesh.geometry.attributes.color!.needsUpdate = true;
  }

  /** The clothes of a model that has a skeleton, if any can be put on it. */
  private dresses(entityId: number, asset: string, root: THREE.Object3D, meshMat?: Material3D): Outfit3D | undefined {
    const read = this.loadAssetBytes;
    let boned = false;
    root.traverse((o) => (boned ||= (o as THREE.SkinnedMesh).isSkinnedMesh === true));
    if (!read || !boned) return undefined;
    return new Outfit3D(asset, root, {
      read,
      parse: async (bytes) => {
        const gltf = await this.gltfLoader.parseAsync(new Uint8Array(bytes).buffer, '');
        shareGlbImages(gltf, bytes, this.glbImages);
        return gltf;
      },
      prepare: (o, kind) => {
        o.traverse((x) => {
          x.userData.entityId = entityId;
          const m = x as THREE.Mesh;
          if (!m.isMesh || isInkLine3D(m)) return;
          m.castShadow = m.receiveShadow = true;
          if (meshMat) for (const mat of [m.material].flat()) applyMaterialRealism3D(mat, meshMat);
        });
        this.wind.attach(o, this.nodes.get(entityId)?.wind ?? {}, kind);
      },
      changed: () => {
        const node = this.nodes.get(entityId);
        if (!node?.lodHigh) return;
        node.tierTris.high = countObjectTriangles(node.lodHigh);
        if (node.lodMedium) node.tierTris.medium = countObjectTriangles(node.lodMedium);
        if (node.lodLow) node.tierTris.low = countObjectTriangles(node.lodLow);
        if (this.bakedModelLods) return;
        // without baked copies the lighter tiers of a model with bones are the same meshes again, and those would stand there undressed
        for (const o of [node.lodMedium, node.lodLow]) if (o) {
          node.group.remove(o);
          o.traverse((part) => {
            const m = part as THREE.Mesh;
            if (m.isMesh) for (const mat of [m.material].flat()) if (windPatch3D(mat)) mat.dispose();
          });
        }
        node.lodMedium = node.lodLow = undefined;
        node.tierTris.medium = node.tierTris.low = node.tierTris.high;
      },
    });
  }

  /** What an object is wearing now, and which garments could not be put on it. */
  outfitOf(entityId: number): OutfitState | undefined {
    return this.nodes.get(entityId)?.outfit?.state;
  }

  /** A garment's files were written again: whoever wears one puts it on anew. */
  refreshOutfits(): void {
    for (const node of this.nodes.values()) node.outfit?.refresh();
  }

  private loadGltfIntoNode(
    entityId: number,
    node: EntityNode3D,
    assetPath: string,
    clipName: string | undefined,
    highQ: number,
    medQ: number,
    lowQ: number,
    meshMat?: Material3D,
    ownSize = false,
    outfit: () => string[] | undefined = () => undefined,
  ): void {
    const placeholder = new THREE.Mesh(
      new THREE.BoxGeometry(0.7, 1.4, 0.7),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, wireframe: true }),
    );
    placeholder.position.y = 0.7;
    placeholder.userData = { entityId };
    node.lodHigh = placeholder;
    node.visual = placeholder;
    node.group.add(placeholder);
    node.modelLoading = assetPath;

    const ext = assetPath.toLowerCase().split('.').pop() ?? '';
    const onLoaded = (loaded: DirtGltf & { scene: THREE.Group; animations: THREE.AnimationClip[] }): void => {
      if (this.disposed || node.modelLoading !== assetPath || node.visual !== placeholder) return;
      this.clearVisual(node);
      const rootObj = loaded.scene;
      const levels = this.bakedModelLods ? bakedLevels(assetPath, rootObj.userData.tw_lods) : [];
      applyLooks3D(rootObj); // toon light, ink lines and so on, where the model's materials ask for them
      rootObj.traverse((o) => {
        o.userData = { entityId };
        const m = o as THREE.Mesh;
        if (m.isMesh && !isInkLine3D(m)) {
          m.castShadow = true;
          m.receiveShadow = true;
          // an imported model keeps its own materials; the realism settings are added on top
          if (meshMat) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) applyMaterialRealism3D(mat, meshMat);
        }
      });

      const fullTris = countObjectTriangles(rootObj);
      rootObj.traverse((o) => {
        o.userData.entityId = entityId;
      });
      if (!this.bakedModelLods && highQ < 0.98) {
        rootObj.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh && m.geometry && countGeometryTriangles(m.geometry) > 16) {
            const simp = simplifyGeometry(m.geometry, highQ);
            m.geometry.dispose();
            m.geometry = simp;
          }
        });
      }

      const adapter = new GltfHumanoidAdapter(rootObj, undefined, ownSize);
      node.avatar = adapter;

      const medClone = this.bakedModelLods ? undefined : simplifyObject3D(rootObj, medQ).group;
      const lowClone = this.bakedModelLods ? undefined : simplifyObject3D(rootObj, lowQ).group;
      for (const grp of [medClone, lowClone]) {
        grp?.traverse((o) => {
          o.userData = { entityId };
        });
      }

      this.setTierObjects(node, adapter.root, medClone, lowClone, fullTris);
      this.dirt.add(entityId, loaded, rootObj, medClone, lowClone);
      const clothes = this.dresses(entityId, assetPath, rootObj, meshMat);
      node.outfit = clothes;
      clothes?.wear(outfit(), true);
      if (levels.length && this.loadAssetBytes) {
        node.follow = {};
        const read = this.loadAssetBytes;
        const current = () => !this.disposed && node.avatar === adapter;
        // Decode sequentially. The base is already visible, and stays available if any sibling is missing.
        void (async () => {
          for (const [i, file] of levels.entries()) {
            if (!current()) return;
            try {
              const bytes = await read(file);
              if (!bytes || !current()) continue;
              const gltf = await this.gltfLoader.parseAsync(new Uint8Array(bytes).buffer, '');
              const group = gltf.scene;
              if (!current()) { disposeObject3D(group); return; }
              shareGlbImages(gltf, bytes, this.glbImages);
              applyLooks3D(group);
              group.position.copy(rootObj.position);
              group.scale.copy(rootObj.scale);
              group.traverse(o => {
                o.userData.entityId = entityId;
                const m = o as THREE.Mesh;
                if (!m.isMesh || isInkLine3D(m)) return;
                m.castShadow = m.receiveShadow = true;
                if (meshMat) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) applyMaterialRealism3D(mat, meshMat);
              });
              this.wind.attach(group, node.wind ?? {});
              await clothes?.addLevel(i + 1, group).catch(() => undefined); // dressed before anybody sees it
              if (!current()) { disposeObject3D(group); return; }
              const tier = i ? 'low' : 'medium';
              this.dirt.addExtra(entityId, gltf, group);
              node.follow![tier] = followPose(rootObj, group);
              node.tierTris[tier] = countObjectTriangles(group);
              if (i) node.lodLow = group;
              else node.lodMedium = group;
              group.visible = false;
              node.group.add(group);
              node.wheelNodes = undefined;
            } catch { /* An unreadable level falls back to the nearest available one. */ }
          }
        })();
      }

      if (loaded.animations.length > 0) {
        node.animator = new ModelAnimator(rootObj, loaded.animations);
        node.animator.play(clipName);
      }
    };

    const wrapGeometry = (geo: THREE.BufferGeometry): THREE.Group => {
      if (!geo.attributes.normal) geo.computeVertexNormals();
      geo.computeBoundingBox();
      const matCfg = makeMaterial3D(meshMat);
      const mat = createAdvancedMaterial3D(matCfg, this.loadAssetBytes);
      if (geo.attributes.color && 'vertexColors' in mat) {
        (mat as THREE.MeshStandardMaterial).vertexColors = true;
      }
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = matCfg.castShadow;
      m.receiveShadow = matCfg.receiveShadow;
      const g = new THREE.Group();
      g.add(m);
      return g;
    };

    if (this.loadAssetBytes) {
      void this.loadAssetBytes(assetPath).then((bytes) => {
        if (!bytes || this.disposed) return;
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        if (ext === 'fbx') {
          try {
            const group = this.fbxLoader.parse(copy.buffer, '');
            onLoaded({ scene: group, animations: group.animations ?? [] });
          } catch {
            /* invalid fbx */
          }
        } else if (ext === 'obj') {
          try {
            const text = new TextDecoder().decode(copy);
            const group = this.objLoader.parse(text);
            onLoaded({ scene: group, animations: [] });
          } catch {
            /* invalid obj */
          }
        } else if (ext === 'stl') {
          try {
            const geo = this.stlLoader.parse(copy.buffer);
            onLoaded({ scene: wrapGeometry(geo), animations: [] });
          } catch {
            /* invalid stl */
          }
        } else if (ext === 'ply') {
          try {
            const geo = this.plyLoader.parse(copy.buffer);
            onLoaded({ scene: wrapGeometry(geo), animations: [] });
          } catch {
            /* invalid ply */
          }
        } else if (ext === 'gltf' && !(copy.length >= 4 && new DataView(copy.buffer).getUint32(0, true) === 0x46546c67)) {
          void withGltfResources(assetPath, copy, this.loadAssetBytes!, (text) => this.gltfLoader.parseAsync(text, ''))
            .then(onLoaded, () => undefined);
        } else {
          this.gltfLoader.parse(copy.buffer, '', (gltf) => {
            shareGlbImages(gltf, copy, this.glbImages);
            onLoaded(gltf);
          }, () => undefined);
        }
      });
    } else if (ext === 'fbx') {
      this.fbxLoader.load(assetPath, (group) => onLoaded({ scene: group, animations: group.animations ?? [] }), undefined, () => undefined);
    } else if (ext === 'obj') {
      this.objLoader.load(assetPath, (group) => onLoaded({ scene: group, animations: [] }), undefined, () => undefined);
    } else if (ext === 'stl') {
      this.stlLoader.load(assetPath, (geo) => onLoaded({ scene: wrapGeometry(geo), animations: [] }), undefined, () => undefined);
    } else if (ext === 'ply') {
      this.plyLoader.load(assetPath, (geo) => onLoaded({ scene: wrapGeometry(geo), animations: [] }), undefined, () => undefined);
    } else {
      this.gltfLoader.load(assetPath, onLoaded, undefined, () => undefined);
    }
  }

  private syncEntitySprite3D(e: Entity, node: EntityNode3D, dt: number): void {
    let cfg = e.get<Sprite3D>(C3D.Sprite3D);
    if (!cfg && !e.has(C3D.Mesh3D)) {
      const spr2d = e.get<Sprite>(C.Sprite);
      if (spr2d?.asset && this.spriteLookup?.(spr2d.asset)) {
        cfg = makeSprite3D({
          spriteAsset: spr2d.asset,
          clip: '',
          mode: 'billboardY',
          height: Math.max(0.6, (spr2d.height || 1.6) * LEVEL_HEIGHT_3D),
          tint: 0xffffff,
          opacity: spr2d.alpha ?? 1,
          castShadow: !spr2d.noShadow,
          facing: e.get<TransformIso>(C.Transform)?.facing ?? 2,
          visible: spr2d.visible !== false,
        });
      }
    }

    if (!cfg) {
      if (node.sprite3d) {
        node.group.remove(node.sprite3d.group);
        node.sprite3d.dispose();
        node.sprite3d = undefined;
      }
      return;
    }

    if (!node.sprite3d) {
      node.sprite3d = new Sprite3DVisual(e.id);
      node.group.add(node.sprite3d.group);
    }
    node.sprite3d.update(cfg, dt, this.activeCamera, this.spriteLookup);
    if (!node.lodHigh) {
      node.localBox.set(
        new THREE.Vector3(-0.75, 0, -0.75),
        new THREE.Vector3(0.75, Math.max(1, cfg.height || 1.5), 0.75),
      );
    }
  }

  private syncEntityLight(e: Entity, node: EntityNode3D): void {
    const l = e.get<Light3D>(C3D.Light3D);
    if (!l || !l.enabled) {
      if (node.light) {
        node.group.remove(node.light);
        node.light = undefined;
        node.lightSig = '';
      }
      return;
    }
    const sig = JSON.stringify(l);
    if (sig === node.lightSig) return;
    node.lightSig = sig;
    // a light that only got brighter, turned colour or changed its cone keeps its object, so a flicker costs nothing
    if (node.light instanceof THREE.SpotLight && l.kind === 'spot' && node.light.castShadow === l.castShadow) {
      node.light.color.setHex(l.color);
      node.light.intensity = l.intensity;
      node.light.distance = l.distance;
      node.light.angle = l.angle * DEG2RAD;
      node.light.penumbra = l.penumbra;
      node.light.decay = l.decay;
      node.light.userData.beam = l.beam ?? 0;
      return;
    }
    if (node.light) node.group.remove(node.light);

    let light: THREE.Light;
    switch (l.kind) {
      case 'directional':
        light = new THREE.DirectionalLight(l.color, l.intensity);
        light.castShadow = l.castShadow;
        break;
      case 'spot': {
        const sl = new THREE.SpotLight(l.color, l.intensity, l.distance, l.angle * DEG2RAD, l.penumbra, l.decay);
        sl.castShadow = l.castShadow;
        // it shines down its own -Y (as its gizmo shows), so turning the object turns the light
        sl.target.position.set(0, -1, 0);
        sl.add(sl.target);
        sl.userData.beam = l.beam ?? 0;
        light = sl;
        break;
      }
      case 'hemisphere':
        light = new THREE.HemisphereLight(l.color, l.groundColor, l.intensity);
        break;
      case 'ambient':
        light = new THREE.AmbientLight(l.color, l.intensity);
        break;
      case 'point':
      default: {
        const pl = new THREE.PointLight(l.color, l.intensity, l.distance, l.decay);
        pl.castShadow = l.castShadow;
        light = pl;
        break;
      }
    }
    light.position.set(0, 0.5, 0);
    node.light = light;
    node.group.add(light);
  }

  private syncBeams(): void {
    const lit: { light: THREE.SpotLight; beam: number }[] = [];
    for (const { light } of this.nodes.values()) {
      if (!(light instanceof THREE.SpotLight) || !(light.userData.beam > 0)) continue;
      light.updateWorldMatrix(true, true);
      lit.push({ light, beam: light.userData.beam });
    }
    setBeams3D(this.beams, lit);
  }

  private syncEntityLabel(e: Entity, node: EntityNode3D, isPlaying: boolean): void {
    const lbl = e.get<Label>(LABEL);
    if (!lbl || !lbl.text || (lbl.playOnly && !isPlaying)) {
      if (node.label) {
        node.group.remove(node.label);
        disposeObject3D(node.label);
        node.label = undefined;
        node.labelSig = '';
      }
      return;
    }
    const sig = JSON.stringify(lbl);
    if (sig === node.labelSig) return;
    node.labelSig = sig;
    if (node.label) {
      node.group.remove(node.label);
      disposeObject3D(node.label);
    }
    const spr = lbl.bounded3D ? makeBoundedLabelSprite(lbl) : makeLabelSprite(lbl);
    spr.position.set(0, 2.15 + (lbl.lift ?? 0.4), 0);
    node.label = spr;
    node.group.add(spr);
  }

  private readonly tmpParticleOrigin = new THREE.Vector3();

  private syncEntityParticles(e: Entity, node: EntityNode3D, dt: number): void {
    const p = e.get<Particles3D>(C3D.Particles3D);
    if (!p) {
      if (node.particles) {
        node.particles.dispose();
        node.particles = undefined;
      }
      return;
    }
    const wantWorld = p.worldSpace === true;
    const wantMax = Math.max(8, Math.min(2000, p.maxCount));
    if (node.particles && (node.particles.worldSpace !== wantWorld || node.particles.max !== wantMax)) {
      node.particles.dispose();
      node.particles = undefined;
    }
    if (!node.particles) {
      node.particles = new ParticlePool3D(wantMax, p.size, p);
      if (wantWorld) this.scene.add(node.particles.points);
      else node.group.add(node.particles.points);
    }
    let origin: THREE.Vector3 | undefined;
    if (wantWorld || (p.minSpeed ?? 0) > 0) {
      node.group.updateWorldMatrix(true, false);
      origin = node.group.getWorldPosition(this.tmpParticleOrigin);
    }
    // Suppress dry dust plumes while the emitter is submerged in water (water spray takes over).
    let effectiveCfg = p;
    if (origin && p.blending === 'normal' && (p.minSpeed ?? 0) > 0 && this.isPointInWater(origin.x, origin.y - 0.35, origin.z)) {
      effectiveCfg = { ...p, rate: 0 };
    }
    node.particles.update(dt, effectiveCfg, origin);
  }

  private isPointInWater(x: number, y: number, z: number): boolean {
    const w = this.env.water;
    if (!w?.enabled || y > w.levelY) return false;
    const cx = this.env.terrain?.offsetX ?? (this.lastMapRef ? this.lastMapRef.width / 2 : 8);
    const cz = this.env.terrain?.offsetZ ?? (this.lastMapRef ? this.lastMapRef.height / 2 : 8);
    return Math.abs(x - cx) <= w.width * 0.5 && Math.abs(z - cz) <= w.depth * 0.5;
  }

  private static readonly WATER_SPRAY_CFG: Particles3D = {
    enabled: false,
    color: 0xf2fbff,
    endColor: 0x99d9ea,
    rate: 0,
    maxCount: 180,
    lifetime: 0.72,
    size: 1.05,
    speed: 2.1,
    spread: 1.6,
    gravity: -6.8,
    blending: 'normal',
    opacity: 0.62,
    soft: true,
    worldSpace: true,
    minSpeed: 0,
  };

  private pushWaterImpact(x: number, z: number, strength: number): void {
    const wm = this.waterPlaneMesh?.material as THREE.ShaderMaterial | undefined;
    const impacts = wm?.uniforms?.uWaterImpacts?.value as THREE.Vector4[] | undefined;
    if (!impacts || impacts.length === 0) return;
    const slot = impacts[this.waterImpactIdx % impacts.length];
    if (slot) slot.set(x, z, this.elapsed, Math.max(0.1, Math.min(1.4, strength)));
    this.waterImpactIdx = (this.waterImpactIdx + 1) % impacts.length;
  }

  private syncWaterInteraction(world: World, dt: number): void {
    const w = this.env.water;
    // Age the existing spray before emitting bursts at the current frame’s water contacts.
    this.waterSpray?.update(dt, Renderer3D.WATER_SPRAY_CFG);
    if (!w?.enabled) return;
    const levelY = w.levelY;
    for (const e of world.all()) {
      const node = this.nodes.get(e.id);
      if (!node) continue;
      const veh = e.get<Vehicle3D>(C3D.Vehicle3D);
      const body = e.get<Body3D>(C3D.Body3D);
      if (!veh && !body) continue;
      const vehState = veh ? e.get<VehicleState3D>('state:vehicle3d') : undefined;
      const vx = body?.vx ?? 0;
      const vz = body?.vz ?? 0;
      const speed = vehState ? Math.abs(vehState.speed) : Math.hypot(vx, vz);
      if (speed < 0.8) continue;

      node.group.updateWorldMatrix(true, false);
      const lastAt = this.lastWaterImpactAt.get(e.id) ?? -10;
      const canRipple = this.elapsed - lastAt >= 0.28;
      let splashed = false;

      if (veh && veh.wheels.length > 0) {
        const intensity = Math.min(1, speed / 12);
        const carry = (this.waterSprayCarry.get(e.id) ?? 0) + (26 + intensity * 52) * Math.min(dt, 0.05);
        const sprayCount = Math.min(3, Math.floor(carry));
        this.waterSprayCarry.set(e.id, carry - sprayCount);
        const submergedWheels: { x: number; z: number; idx: number }[] = [];

        for (let i = 0; i < veh.wheels.length; i++) {
          const wheel = veh.wheels[i]!;
          const ws = vehState?.wheels[i];
          const dropY = wheel.connection.y - (ws?.suspensionLength ?? wheel.restLength) - wheel.radius * 0.5;
          this.tmpWaterWheel.set(wheel.connection.x, dropY, wheel.connection.z).applyMatrix4(node.group.matrixWorld);
          if (!this.isPointInWater(this.tmpWaterWheel.x, this.tmpWaterWheel.y, this.tmpWaterWheel.z)) continue;
          splashed = true;
          submergedWheels.push({ x: this.tmpWaterWheel.x, z: this.tmpWaterWheel.z, idx: i });
          if (sprayCount > 0) {
            if (!this.waterSpray) {
              this.waterSpray = new ParticlePool3D(Renderer3D.WATER_SPRAY_CFG.maxCount, Renderer3D.WATER_SPRAY_CFG.size, Renderer3D.WATER_SPRAY_CFG);
              this.scene.add(this.waterSpray.points);
            }
            this.tmpWaterDir
              .set(wheel.connection.x >= 0 ? 1 : -1, 0, 0)
              .transformDirection(node.group.matrixWorld)
              .multiplyScalar(0.9 + intensity * 1.4);
            this.waterSpray.emitBurst(
              this.tmpWaterWheel.x,
              levelY + 0.02,
              this.tmpWaterWheel.z,
              vx * 0.25 + this.tmpWaterDir.x,
              0.9 + intensity * 2.1,
              vz * 0.25 + this.tmpWaterDir.z,
              Renderer3D.WATER_SPRAY_CFG,
              sprayCount,
            );
          }
        }
        if (canRipple && submergedWheels.length > 0) {
          // Prefer rear submerged wheels when available, otherwise use any submerged wheel (e.g., nose-in entry).
          const rear = submergedWheels.filter((sw) => sw.idx >= 2);
          const pool = rear.length > 0 ? rear : submergedWheels;
          const pick = pool[this.waterRippleWheelToggle++ % pool.length]!;
          this.pushWaterImpact(pick.x, pick.z, 0.5 + intensity * 0.75);
        }
      } else {
        const pos = node.group.getWorldPosition(this.tmpWaterWheel);
        if (this.isPointInWater(pos.x, pos.y - 0.1, pos.z)) {
          splashed = true;
          const intensity = Math.min(1, speed / 10);
          const carry = (this.waterSprayCarry.get(e.id) ?? 0) + (24 + intensity * 48) * Math.min(dt, 0.05);
          const sprayCount = Math.min(3, Math.floor(carry));
          this.waterSprayCarry.set(e.id, carry - sprayCount);
          if (sprayCount > 0) {
            if (!this.waterSpray) {
              this.waterSpray = new ParticlePool3D(Renderer3D.WATER_SPRAY_CFG.maxCount, Renderer3D.WATER_SPRAY_CFG.size, Renderer3D.WATER_SPRAY_CFG);
              this.scene.add(this.waterSpray.points);
            }
            this.waterSpray.emitBurst(pos.x, levelY + 0.02, pos.z, vx * 0.2, 0.7 + intensity * 1.5, vz * 0.2, Renderer3D.WATER_SPRAY_CFG, sprayCount);
          }
          if (canRipple) this.pushWaterImpact(pos.x, pos.z, 0.4 + intensity * 0.6);
        }
      }

      if (splashed && canRipple) this.lastWaterImpactAt.set(e.id, this.elapsed);
    }
  }

  private syncEntityScatter(e: Entity, node: EntityNode3D): void {
    const sc = e.get<Scatter3D>(C3D.Scatter3D);
    if (!sc || !sc.enabled) {
      if (node.scatter) {
        node.group.remove(node.scatter);
        disposeObject3D(node.scatter);
        node.scatter = undefined;
        node.scatterSig = '';
      }
      return;
    }
    const t3 = e.get<Transform3D>(C3D.Transform3D);
    const sig = JSON.stringify({ sc, wind: node.wind, x: Math.round((t3?.x ?? 0) * 10), z: Math.round((t3?.z ?? 0) * 10), t: this.terrainVersion });
    if (sig === node.scatterSig) return;
    node.scatterSig = sig;
    if (node.scatter) {
      node.group.remove(node.scatter);
      disposeObject3D(node.scatter);
    }
    const inst = buildScatterInstanced3D(sc, t3?.x ?? 0, t3?.y ?? 0, t3?.z ?? 0, this.lastMapRef, this.env.terrain);
    inst.userData = { entityId: e.id };
    if (sc.kind === 'trees' || sc.kind === 'grass') inst.name = 'Foliage';
    const windScale = (node.wind?.windScale ?? 1) * (sc.windSway ?? 1);
    this.wind.attach(inst, { ...node.wind, windScale }, '', false);
    node.scatter = inst;
    node.group.add(inst);
  }

  private syncEntityHelpers(e: Entity, node: EntityNode3D): void {
    const col = e.get<Collider3D>(C3D.Collider3D);
    const l = e.get<Light3D>(C3D.Light3D);
    const cam = e.get<Camera3D>(C3D.Camera3D);
    const sig = JSON.stringify({ col, l: l ? { kind: l.kind, color: l.color, enabled: l.enabled } : null, cam: Boolean(cam) });
    if (sig === node.helperSig) return;
    node.helperSig = sig;
    if (node.helperGroup) {
      node.group.remove(node.helperGroup);
      disposeObject3D(node.helperGroup);
      node.helperGroup = undefined;
    }
    if (!col && !l && !cam) return;
    const g = new THREE.Group();
    if (col) g.add(buildColliderHelper3D(col));
    if (l && l.enabled) g.add(buildLightHelper3D(l));
    if (cam) g.add(buildCameraGizmo3D(cam));
    node.helperGroup = g;
    node.group.add(g);
  }

  private updatePlayCamera(world: World, dt: number): void {
    let camEntity: Entity | undefined;
    let camCfg: Camera3D | undefined;
    for (const e of world.all()) {
      const c = e.get<Camera3D>(C3D.Camera3D);
      if (c && c.active) {
        camEntity = e;
        camCfg = c;
        break;
      }
    }

    const snap = this.snapCamera;
    this.snapCamera = false;
    const alpha = snap ? 1 : Math.min(1, dt * (camCfg?.smoothing ?? 8));
    const targetEntity = world.withTag(camCfg?.targetTag || 'player')[0];
    const targetNode = targetEntity ? this.nodes.get(targetEntity.id) : undefined;

    if (camCfg && camEntity) {
      if (camCfg.projection === 'orthographic') {
        const viewSize = Math.max(2, camCfg.orthoSize ?? 9);
        const asp = this.viewportAspect || 16 / 9;
        this.orthoCamera.left = -viewSize * asp;
        this.orthoCamera.right = viewSize * asp;
        this.orthoCamera.top = viewSize;
        this.orthoCamera.bottom = -viewSize;
        this.orthoCamera.zoom = camCfg.zoom || 1;
        this.orthoCamera.updateProjectionMatrix();
        this.activeCamera = this.orthoCamera;
      } else {
        if (this.camera.fov !== camCfg.fov + this.fovBoost) {
          this.camera.fov = camCfg.fov + this.fovBoost;
          this.camera.updateProjectionMatrix();
        }
        this.activeCamera = this.camera;
      }

      const cam = this.activeCamera;
      if (camCfg.followMode === 'fixed') {
        const cn = this.nodes.get(camEntity.id);
        if (cn) {
          cam.position.copy(cn.group.position);
          cam.rotation.copy(cn.group.rotation);
        }
        return;
      }

      if (targetNode) {
        const tp = targetNode.group.position;
        if (camCfg.followMode === 'topDown') {
          const offY = Math.abs(camCfg.offsetY) > 0.1 ? camCfg.offsetY : 15;
          const offZ = camCfg.offsetZ ?? 2.2;
          const desired = new THREE.Vector3(tp.x + (camCfg.offsetX || 0), tp.y + offY, tp.z + offZ);
          cam.position.lerp(desired, alpha);
          cam.lookAt(tp.x, tp.y + 0.4, tp.z);
          return;
        }
        if (camCfg.followMode === 'sideScroller') {
          const sp = targetEntity?.get<Sprite3D>(C3D.Sprite3D);
          const dirSign = sp ? (sp.flipX ? -1 : 1) : 1;
          const ahead = (camCfg.lookAhead ?? 1.4) * dirSign;
          const offY = camCfg.offsetY || 2.0;
          const offZ = Math.abs(camCfg.offsetZ) > 0.5 ? camCfg.offsetZ : 12;
          const desired = new THREE.Vector3(tp.x + ahead + (camCfg.offsetX || 0), tp.y + offY, tp.z + offZ);
          cam.position.lerp(desired, alpha);
          cam.lookAt(tp.x + ahead * 0.65, tp.y + (camCfg.lookAtHeight ?? 1.2), tp.z);
          return;
        }
        if (camCfg.followMode === 'hd2d') {
          const offY = camCfg.offsetY || 7.2;
          const offZ = camCfg.offsetZ || 10.8;
          const desired = new THREE.Vector3(tp.x + (camCfg.offsetX || 0), tp.y + offY, tp.z + offZ);
          cam.position.lerp(desired, alpha);
          cam.lookAt(tp.x, tp.y + (camCfg.lookAtHeight ?? 1.0), tp.z);
          return;
        }
        if (camCfg.followMode === 'firstPerson') {
          const desired = new THREE.Vector3(tp.x, tp.y + 1.58, tp.z);
          cam.position.lerp(desired, Math.min(1, alpha * 2.5));
          if (camCfg.mouseLook) {
            const yaw = camera3dState.yaw;
            const pitch = camera3dState.pitch;
            const lookX = tp.x - Math.sin(yaw) * Math.cos(pitch) * 5;
            const lookY = tp.y + 1.58 + Math.sin(pitch) * 5;
            const lookZ = tp.z - Math.cos(yaw) * Math.cos(pitch) * 5;
            cam.lookAt(lookX, lookY, lookZ);
          } else {
            const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(targetNode.group.quaternion);
            cam.lookAt(tp.x + forward.x * 5, tp.y + 1.58, tp.z + forward.z * 5);
          }
        } else {
          const car = targetEntity?.has(C3D.Vehicle3D) ? targetEntity : undefined;
          const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(targetNode.group.quaternion);
          const speed = car?.get<VehicleState3D>('state:vehicle3d')?.speed ?? 0;
          // Smooth vertical pivot Y independently so dune suspension chatter does not shake the horizon.
          if (car) {
            if (snap || this.chaseSmoothY === null || Math.abs(tp.y - this.chaseSmoothY) > 6) this.chaseSmoothY = tp.y;
            else this.chaseSmoothY += (tp.y - this.chaseSmoothY) * (1 - Math.exp(-dt * 4.5));
          } else {
            this.chaseSmoothY = null;
          }
          const smoothY = this.chaseSmoothY ?? tp.y;
          const pivot = { x: tp.x, y: smoothY + camCfg.lookAtHeight, z: tp.z };
          // Carry over horizontal XZ motion only so vertical bounces stay decoupled from camera height.
          if (car && this.chaseFrom && this.chaseFrom.distanceTo(tp) < 8) {
            cam.position.x += tp.x - this.chaseFrom.x;
            cam.position.z += tp.z - this.chaseFrom.z;
          }
          this.chaseFrom = car ? tp.clone() : null;
          const boost = car ? (camCfg.speedFov ?? 0) * Math.min(1, Math.abs(speed) / 25) : 0;
          this.fovBoost += (boost - this.fovBoost) * (1 - Math.exp(-dt * 3.5));
          const ahead = car ? (camCfg.lookAhead ?? 0) * Math.max(0, Math.min(1, speed / 25)) : 0;
          let desiredVec: THREE.Vector3;
          if (camCfg.mouseLook) {
            const dist = Math.max(1.5, Math.hypot(camCfg.offsetX, camCfg.offsetY - camCfg.lookAtHeight, camCfg.offsetZ));
            const yaw = camera3dState.yaw;
            const pitch = camera3dState.pitch;
            desiredVec = new THREE.Vector3(
              pivot.x + Math.sin(yaw) * Math.cos(pitch) * dist,
              pivot.y - Math.sin(pitch) * dist,
              pivot.z + Math.cos(yaw) * Math.cos(pitch) * dist,
            );
          } else {
            const offset = new THREE.Vector3(camCfg.offsetX, camCfg.offsetY, camCfg.offsetZ);
            const heading = targetEntity?.get<Transform3D>(C3D.Transform3D)?.ry;
            if (camCfg.followHeading && camCfg.followMode === 'thirdPerson' && heading !== undefined) {
              // Blend velocity heading with nose heading when drifting so the driver sees the car's slip angle.
              let targetYaw = Math.atan2(nose.x, nose.z) / DEG2RAD;
              if (car && speed > 3.5) {
                const body = targetEntity?.get<Body3D>(C3D.Body3D);
                const vx = body?.vx ?? 0;
                const vz = body?.vz ?? 0;
                const horizVel = Math.hypot(vx, vz);
                if (horizVel > 3.5) {
                  const velYaw = Math.atan2(vx, vz) / DEG2RAD;
                  const delta = ((velYaw - targetYaw + 540) % 360) - 180;
                  const weight = 0.65 * Math.min(1, (horizVel - 3.5) / 4.5);
                  targetYaw += delta * weight;
                }
              }
              this.headingYaw = car
                ? chaseHeadingYaw(this.headingYaw, targetYaw, dt, camCfg.headingDamping)
                : followHeadingYaw(this.headingYaw, heading, dt, camCfg.headingDamping);
              offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), this.headingYaw * DEG2RAD);
            }
            desiredVec = new THREE.Vector3(tp.x + offset.x, smoothY + offset.y, tp.z + offset.z);
          }

          // Spring-Arm wall collision: pull camera inward if blocked by walls/colliders/terrain!
          if (camCfg.springArmCollision !== false) {
            const safe = resolveSpringArm3D(
              { world, map: this.lastMapRef, terrain: this.env.terrain },
              pivot,
              { x: desiredVec.x, y: desiredVec.y, z: desiredVec.z },
              { radius: camCfg.springArmRadius ?? 0.3, excludeEntityId: targetEntity?.id },
            );
            desiredVec.set(safe.x, safe.y, safe.z);
          }

          const posAlpha = snap ? 1 : 1 - Math.exp(-dt * Math.max(0.5, camCfg.smoothing));
          cam.position.lerp(desiredVec, posAlpha);
          const flat = Math.hypot(nose.x, nose.z) || 1;
          cam.lookAt(pivot.x + (nose.x / flat) * ahead, pivot.y, pivot.z + (nose.z / flat) * ahead);
        }
      }
      return;
    }

    if (targetNode) {
      this.activeCamera = this.camera;
      const tp = targetNode.group.position;
      const desired = new THREE.Vector3(tp.x, tp.y + 6.5, tp.z + 9.5);
      this.camera.position.lerp(desired, alpha);
      this.camera.lookAt(tp.x, tp.y + 1.1, tp.z);
    }
  }

  /**
   * Run Frustum Culling, Distance Culling, Software Occlusion Culling, and 3-Tier LOD selection
   * right before rendering so anything you aren't looking at is NOT rendered and distant meshes
   * automatically use fewer triangles!
   */
  private applyCullingAndLod(): void {
    const cullCam = this.frozenCullCamera ?? this.activeCamera;
    cullCam.updateMatrixWorld();
    _projScreenMat.multiplyMatrices(cullCam.projectionMatrix, cullCam.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMat);
    cullCam.getWorldPosition(_camPos);

    const opt = this.opt;
    const maxDist = opt.maxDrawDistance;

    // With a reflecting water plane, something above the picture can still show in the water: test its mirror image too.
    const mirrorY = this.waterPlaneMesh && this.env.water?.reflections ? this.env.water.levelY : null;
    const inView = (box: THREE.Box3): boolean =>
      _frustum.intersectsBox(box) || (mirrorY !== null && box.max.y > mirrorY && _frustum.intersectsBox(mirrorBoxY(box, mirrorY, _mirrorBox)));

    // 1. Chunk-level Frustum & Distance Culling for TileMap
    let visibleChunks = 0;
    let culledChunks = 0;
    let fullTris = 0;
    let renderedTris = 0;

    for (const chunk of this.chunks) {
      fullTris += chunk.tris;
      const dist = chunk.center.distanceTo(_camPos);
      const inDist = maxDist <= 0 || dist <= maxDist + opt.chunkSize;
      const inFrustum = !opt.frustumCulling || inView(chunk.bounds);
      const show = inDist && inFrustum;
      chunk.group.visible = show;
      if (show) {
        visibleChunks++;
        renderedTris += chunk.tris;
      } else {
        culledChunks++;
      }
    }

    // 2. Register opaque occluders (entities marked isOccluder or large opaque boxes)
    this.occlusionCuller.beginFrame(cullCam);
    if (opt.occlusionCulling) {
      for (const node of this.nodes.values()) {
        if (!node.meshVisible || !node.lodCfg?.isOccluder) continue;
        node.group.updateWorldMatrix(true, false);
        _worldBox.copy(node.localBox).applyMatrix4(node.group.matrixWorld);
        if (_frustum.intersectsBox(_worldBox)) {
          this.occlusionCuller.addOccluderBox(_worldBox);
        }
      }
    }

    // 3. Per-Entity Frustum, Distance, Occlusion Culling + 3-Tier LOD selection
    let totalEntities = 0;
    let visibleEntities = 0;
    let frustumCulled = 0;
    let distanceCulled = 0;
    let occlusionCulled = 0;
    const lodCounts = { high: 0, medium: 0, low: 0 };

    for (const node of this.nodes.values()) {
      if (!node.lodHigh) continue;
      totalEntities++;
      fullTris += node.fullTris;

      if (!node.meshVisible) {
        node.group.visible = false;
        node.culledBy = 'none';
        continue;
      }

      node.group.updateWorldMatrix(true, false);
      node.group.getWorldPosition(_objPos);
      const dist = _objPos.distanceTo(_camPos);

      const entityCullDist = node.lodCfg?.cullDistance !== undefined ? node.lodCfg.cullDistance : maxDist;
      if (entityCullDist > 0 && dist > entityCullDist) {
        hideCulled(node);
        node.culledBy = 'distance';
        distanceCulled++;
        continue;
      }

      _worldBox.copy(node.localBox).applyMatrix4(node.group.matrixWorld);

      if (opt.frustumCulling && node.lodCfg?.frustumCull !== false && !inView(_worldBox)) {
        hideCulled(node);
        node.culledBy = 'frustum';
        frustumCulled++;
        continue;
      }

      if (opt.occlusionCulling && !node.lodCfg?.isOccluder && this.occlusionCuller.isOccluded(_worldBox)) {
        hideCulled(node);
        node.culledBy = 'occlusion';
        occlusionCulled++;
        continue;
      }

      // Visible! Choose LOD tier (High / Medium / Low)
      node.group.visible = true;
      node.culledBy = 'none';
      visibleEntities++;

      const lodOn = opt.lodEnabled && node.lodCfg?.enabled !== false;
      const medDist = (node.lodCfg?.mediumDistance ?? opt.lodMediumDistance) * opt.lodBias;
      const lowDist = (node.lodCfg?.lowDistance ?? opt.lodLowDistance) * opt.lodBias;

      let tier: LodTier = 'high';
      if (lodOn) {
        if (dist >= lowDist && node.lodLow) tier = 'low';
        else if (dist >= medDist && node.lodMedium) tier = 'medium';
      }

      node.follow?.[tier]?.();
      node.activeTier = tier;
      const shown = !node.outfit?.waiting;
      if (node.lodHigh) node.lodHigh.visible = shown && tier === 'high';
      if (node.lodMedium) node.lodMedium.visible = shown && tier === 'medium';
      if (node.lodLow) node.lodLow.visible = shown && tier === 'low';

      lodCounts[tier]++;
      renderedTris += node.tierTris[tier];

      // Optional LOD Heatmap debug tinting
      if (this.lodHeatmap) {
        const activeObj = tier === 'high' ? node.lodHigh : tier === 'medium' ? node.lodMedium : node.lodLow;
        activeObj?.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          if (!this.originalMats.has(m)) this.originalMats.set(m, m.material);
          m.material = HEATMAP_MATS[tier];
        });
      }
    }

    const savedTriangles = Math.max(0, fullTris - renderedTris);
    this.stats = {
      fps: this.currentFps,
      frameMs: Math.round(this.lastFrameMs * 10) / 10,
      drawCalls: this.renderer.info.render.calls,
      triangles: renderedTris,
      fullTriangles: fullTris,
      savedTriangles,
      savedPercent: fullTris > 0 ? Math.round((savedTriangles / fullTris) * 100) : 0,
      totalEntities,
      visibleEntities,
      frustumCulled,
      distanceCulled,
      occlusionCulled,
      totalChunks: this.chunks.length,
      visibleChunks,
      culledChunks,
      lodCounts,
    };
  }

  pickEntity(ndcX: number, ndcY: number): number | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.activeCamera);
    const hits = this.raycaster.intersectObjects(this.entitiesGroup.children, true);
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        if (typeof obj.userData?.entityId === 'number') return obj.userData.entityId as number;
        obj = obj.parent;
      }
    }
    return null;
  }

  pickWorldPoint(ndcX: number, ndcY: number): { x: number; y: number; z: number; normal?: THREE.Vector3 } | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.activeCamera);
    const targets: THREE.Object3D[] = [...this.mapGroup.children];
    if (this.terrainMesh) targets.push(this.terrainMesh);
    const hits = this.raycaster.intersectObjects(targets, true);
    if (hits.length > 0) {
      const h = hits[0]!;
      return { x: h.point.x, y: h.point.y, z: h.point.z, normal: h.face?.normal.clone() };
    }
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const pt = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(plane, pt)) {
      return { x: pt.x, y: 0, z: pt.z, normal: new THREE.Vector3(0, 1, 0) };
    }
    return null;
  }

  /** The sun's shadows cover a box of limited size: keep it where the camera is looking. */
  private aimSun(): void {
    const cam = this.activeCamera;
    cam.updateMatrixWorld();
    const box = this.sunLight.shadow.camera;
    const focus = sunShadowFocus(
      cam.getWorldPosition(_camPos),
      cam.getWorldDirection(_camDir),
      { x: this.env.sunX, y: this.env.sunY, z: this.env.sunZ },
      (box.right - box.left) / this.sunLight.shadow.mapSize.x,
    );
    this.sunLight.target.position.set(focus.x, focus.y, focus.z);
    this.sunLight.position.set(focus.x + this.env.sunX, focus.y + this.env.sunY, focus.z + this.env.sunZ);
  }

  render(): void {
    if (this.disposed) return;
    if (this.picture !== camera3dState.player.picture || this.look !== sceneLook3d.version) this.applyEnvironment(this.envAsMade);
    this.activeCamera.updateMatrixWorld();
    this.activeCamera.getWorldPosition(_camPos);
    this.skyMesh.position.copy(_camPos);
    const activeFar = 'far' in this.activeCamera ? (this.activeCamera as THREE.PerspectiveCamera | THREE.OrthographicCamera).far : SKY_DOME_RADIUS_3D;
    const skyScale = skyDomeScaleForCamera(activeFar);
    this.skyMesh.scale.setScalar(skyScale);
    this.aimSun();
    this.applyCullingAndLod();
    this.syncBeams();
    if (this.postProcess?.enabled) {
      this.postProcess.setSun(this.sunLight, this.elapsed);
      this.postProcess.render(this.activeCamera);
    } else {
      this.renderer.render(this.scene, this.activeCamera);
    }
    this.stats.drawCalls = this.renderer.info.render.calls;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const node of this.nodes.values()) {
      if (node.vehicleShadow) {
        this.scene.remove(node.vehicleShadow.mesh);
        disposeObject3D(node.vehicleShadow.mesh);
        node.vehicleShadow = undefined;
      }
      this.clearVisual(node);
      node.particles?.dispose();
      node.sprite3d?.dispose();
      if (node.helperGroup) disposeObject3D(node.helperGroup);
      disposeObject3D(node.group);
    }
    this.nodes.clear();
    if (this.waterSpray) {
      this.waterSpray.dispose();
      this.waterSpray = null;
    }
    this.dirt.dispose();
    disposeObject3D(this.mapGroup);
    if (this.terrainMesh) disposeObject3D(this.terrainMesh);
    if (this.waterPlaneMesh) this.disposeWaterPlane(this.waterPlaneMesh);
    if (this.rain) disposeObject3D(this.rain);
    if (this.navHelper) disposeObject3D(this.navHelper);
    this.iblTarget?.dispose();
    this.postProcess?.dispose();
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    for (const b of this.selectionBoxes) b.dispose();
    this.frozenFrustumHelper?.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
