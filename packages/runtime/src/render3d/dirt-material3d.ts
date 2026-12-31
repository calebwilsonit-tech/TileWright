/**
 * Dynamic dirt on screen. A model's material can carry a dirt mask (`extras.tilewrightDirt.mask`, the number of a
 * texture in the glTF file): red is how much dust settles there, green how readily mud clots there, blue the tone
 * and height of the clots. The object's `dirt3d` amount blends dust and mud over the material by that mask. At 0,
 * and on objects without the component, the picture is the clean model's. See docs/dirt.md.
 */
import * as THREE from 'three';
import type { Entity, World } from '../scene/world';
import { DIRT3D, makeDirt3D, type Dirt3D } from './dirt3d';
import { C3D, type Transform3D } from './types';

/** The part of a loaded glTF this needs. */
export interface DirtGltf {
  parser?: {
    json?: { textures?: unknown[] };
    getDependency(type: string, index: number): Promise<unknown>;
  };
}

export interface DirtUniforms {
  twDirt: { value: number };
  twDirtMask: { value: THREE.Texture };
  twDustColor: { value: THREE.Color };
  twMudColor: { value: THREE.Color };
  /** xyz moves the noise, w switches it on (0 when the model has no seed of its own). */
  twDirtSeed: { value: THREE.Vector4 };
}

/** The mask number a material carries, or null. */
export function dirtMaskIndex(material: THREE.Material): number | null {
  const mask = (material.userData?.tilewrightDirt as { mask?: unknown } | undefined)?.mask;
  return typeof mask === 'number' && Number.isInteger(mask) && mask >= 0 ? mask : null;
}

const VERTEX_DECLARE = `
varying vec2 vTwDirtUv;
varying vec3 vTwDirtPos;`;

const FRAGMENT_DECLARE = `
uniform float twDirt;
uniform sampler2D twDirtMask;
uniform vec3 twDustColor;
uniform vec3 twMudColor;
uniform vec4 twDirtSeed;
varying vec2 vTwDirtUv;
varying vec3 vTwDirtPos;
float twDust = 0.0;
float twMud = 0.0;
float twDirtTone = 0.5;
float twDirtHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.37, 0.73));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float twDirtNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(twDirtHash(i), twDirtHash(i + vec3(1, 0, 0)), f.x), mix(twDirtHash(i + vec3(0, 1, 0)), twDirtHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(twDirtHash(i + vec3(0, 0, 1)), twDirtHash(i + vec3(1, 0, 1)), f.x), mix(twDirtHash(i + vec3(0, 1, 1)), twDirtHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;

/** The colour, then everything that dirt takes away: shine, metal, glow, lacquer. All of it is skipped when clean. */
const COLOUR = `
if (twDirt > 0.0) {
  vec3 twMask = texture2D(twDirtMask, vTwDirtUv).rgb;
  float twVary = twDirtSeed.w * (twDirtNoise(vTwDirtPos * 7.0 + twDirtSeed.xyz) - 0.5);
  float twGrit = twDirtNoise(vTwDirtPos * 90.0 + twDirtSeed.xyz) - 0.5; // finer than the mask can hold
  twDirtTone = twMask.b;
  twDust = clamp(twMask.r * (1.0 + twVary * 1.2) * twDirt * 1.3, 0.0, 0.93);
  float twFrom = 1.0 - 0.75 * twDirt;
  float twClot = clamp(twMask.g * (1.0 + twVary + twGrit * 0.5), 0.0, 1.0);
  twMud = smoothstep(twFrom, twFrom + 0.16, twClot);
  // thin mud at the edge of a splash has dried pale; the thick of it is darker
  float twThick = smoothstep(twFrom + 0.04, twFrom + 0.34, twClot);
  vec3 twEarth = mix(mix(twMudColor, twDustColor, 0.6), twMudColor, twThick) * (0.6 + 0.8 * twDirtTone) * (1.0 + twGrit * 0.35);
  diffuseColor.rgb = mix(diffuseColor.rgb, twDustColor * (0.8 + 0.4 * twDirtTone), twDust);
  diffuseColor.rgb = mix(diffuseColor.rgb, twEarth, twMud * (0.82 + 0.18 * twThick));
  diffuseColor.a = mix(diffuseColor.a, 1.0, max(twDust * 0.6, twMud));
}`;

const SURFACE = `
if (twDirt > 0.0) {
  roughnessFactor = mix(mix(roughnessFactor, 0.95, twDust), 0.82, twMud);
  metalnessFactor *= 1.0 - max(twDust, twMud);
}`;

/** The clots stand a few millimetres proud. */
const RELIEF = `
if (twDirt > 0.0) {
  float twHeightM = twMud * (0.5 + twDirtTone) * 0.004;
  vec3 twSx = dFdx(-vViewPosition), twSy = dFdy(-vViewPosition);
  vec3 twR1 = cross(twSy, normal), twR2 = cross(normal, twSx);
  float twDet = dot(twSx, twR1);
  vec3 twGrad = sign(twDet) * (dFdx(twHeightM) * twR1 + dFdy(twHeightM) * twR2);
  if (dot(twGrad, twGrad) > 0.0) normal = normalize(abs(twDet) * normal - twGrad);
}`;

const GLOW = `
if (twDirt > 0.0) totalEmissiveRadiance *= 1.0 - 0.85 * max(twDust * 0.6, twMud);`;

const LACQUER = `
#ifdef USE_CLEARCOAT
if (twDirt > 0.0) material.clearcoat *= clamp(1.0 - twDust * 1.5 - twMud * 2.5, 0.0, 1.0);
#endif`;

/** Add the dirt to a standard material's shader. Each piece goes just before the next step, after anything else added to this one. */
export function patchDirtShader(shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, unknown> }, uniforms: DirtUniforms): void {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>${VERTEX_DECLARE}`)
    .replace('#include <uv_vertex>', '#include <uv_vertex>\nvTwDirtUv = uv;\nvTwDirtPos = position;');
  const before = (anchor: string, add: string): void => {
    shader.fragmentShader = shader.fragmentShader.replace(anchor, `${add}\n${anchor}`);
  };
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>${FRAGMENT_DECLARE}`);
  before('#include <alphamap_fragment>', COLOUR);
  before('#include <normal_fragment_begin>', SURFACE);
  before('#include <clearcoat_normal_fragment_begin>', RELIEF);
  before('#include <lights_physical_fragment>', GLOW);
  before('#include <lights_fragment_begin>', LACQUER);
}

interface Dirtied {
  material: THREE.Material;
  uniforms: DirtUniforms;
  /** The hook put on the material, to notice when something else has replaced it. */
  hook?: THREE.Material['onBeforeCompile'];
}

function install(d: Dirtied): void {
  const { material, uniforms } = d;
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey;
  d.hook = (shader, renderer) => {
    compile.call(material, shader, renderer);
    patchDirtShader(shader, uniforms);
  };
  material.onBeforeCompile = d.hook;
  material.customProgramCacheKey = () => `${key.call(material)}|tw-dirt`;
  material.needsUpdate = true;
}

function dirtOf(world: World, ids: ReadonlyMap<string, number>, e: Entity): Dirt3D | undefined {
  let at: Entity | undefined = e;
  for (let depth = 0; at && depth < 8; depth++) {
    const d = at.get<Dirt3D>(DIRT3D);
    if (d) return d;
    const parent: string | undefined = at.get<Transform3D>(C3D.Transform3D)?.parent;
    const id: number | undefined = parent ? ids.get(parent) : undefined;
    at = id === undefined ? undefined : world.get(id);
  }
  return undefined;
}

/** Keeps the dirt of every loaded model that has a mask in step with its object (or the object it is a part of). */
export class DirtPainter3D {
  private readonly models = new Map<number, Dirtied[]>();
  /** Lists that have been let go of: a mask still on its way to one is thrown away when it arrives. */
  private readonly gone = new WeakSet<Dirtied[]>();

  /** Look for dirt masks in a model that has just been loaded for an object. */
  add(entityId: number, gltf: DirtGltf, root: THREE.Object3D, ...copies: (THREE.Object3D | undefined)[]): void {
    this.remove(entityId);
    this.attach(entityId, gltf, [root, ...copies], false);
  }

  /** Attach dirt masks from an additional baked LOD level of the same entity, sharing its live uniforms. */
  addExtra(entityId: number, gltf: DirtGltf, root: THREE.Object3D): void {
    this.attach(entityId, gltf, [root], true);
  }

  private attach(entityId: number, gltf: DirtGltf, roots: (THREE.Object3D | undefined)[], append: boolean): void {
    const parser = gltf.parser;
    if (!parser) return;
    const textureCount = Array.isArray(parser.json?.textures) ? parser.json.textures.length : null;
    const found = new Map<THREE.Material, number>();
    for (const root of roots) root?.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (!m) return;
      for (const material of Array.isArray(m) ? m : [m]) {
        const index = dirtMaskIndex(material);
        if (index !== null && (textureCount === null || index < textureCount) && (material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          found.set(material, index);
        }
      }
    });
    if (found.size === 0) return;
    const existing = append ? this.models.get(entityId) : undefined;
    const masks = new Map<number, DirtUniforms['twDirtMask']>();
    const dirt = existing?.[0]?.uniforms.twDirt ?? { value: 0 };
    const dust = existing?.[0]?.uniforms.twDustColor ?? { value: new THREE.Color() };
    const mud = existing?.[0]?.uniforms.twMudColor ?? { value: new THREE.Color() };
    const seed = existing?.[0]?.uniforms.twDirtSeed ?? { value: new THREE.Vector4() };
    const list: Dirtied[] = existing ?? [];
    for (const [material, index] of found) {
      let mask = masks.get(index);
      if (!mask) {
        // nothing shows until the mask arrives
        const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
        blank.needsUpdate = true;
        mask = { value: blank };
        masks.set(index, mask);
        const slot = mask;
        try {
          parser.getDependency('texture', index).then(
            (loaded) => {
              const texture = loaded as THREE.Texture | null;
              if (!texture?.isTexture) return;
              if (this.gone.has(list)) {
                texture.dispose();
                return;
              }
              texture.colorSpace = THREE.NoColorSpace;
              texture.needsUpdate = true;
              slot.value.dispose();
              slot.value = texture;
            },
            () => undefined,
          );
        } catch {
          /* out-of-bounds or invalid texture slot in model extras */
        }
      }
      list.push({ material, uniforms: { twDirt: dirt, twDirtMask: mask, twDustColor: dust, twMudColor: mud, twDirtSeed: seed } });
    }
    if (!existing) this.models.set(entityId, list);
  }

  /** The object's model is gone (or another is coming): free its masks. */
  remove(entityId: number): void {
    const list = this.models.get(entityId);
    if (!list) return;
    this.gone.add(list);
    for (const d of list) d.uniforms.twDirtMask.value.dispose();
    this.models.delete(entityId);
  }

  dispose(): void {
    for (const id of [...this.models.keys()]) this.remove(id);
  }

  /** Once a frame, after anything else that changes materials. */
  sync(world: World, ids: ReadonlyMap<string, number>): void {
    for (const [id, list] of this.models) {
      const e = world.get(id);
      if (!e) {
        this.remove(id);
        continue;
      }
      const d = dirtOf(world, ids, e);
      // a model nobody has given dirt keeps the shader it came with
      if (!d && !list[0]!.hook) continue;
      const set = d ? { ...makeDirt3D(), ...d } : makeDirt3D();
      const u = list[0]!.uniforms; // (shared by the whole model)
      u.twDirt.value = Math.min(1, Math.max(0, set.amount));
      u.twDustColor.value.setHex(set.dustColor);
      u.twMudColor.value.setHex(set.mudColor);
      const s = set.seed;
      u.twDirtSeed.value.set((s * 17.31) % 61, (s * 7.77) % 53, (s * 29.13) % 47, s ? 1 : 0);
      for (const item of list) if (!item.hook || item.material.onBeforeCompile !== item.hook) install(item);
    }
  }
}
