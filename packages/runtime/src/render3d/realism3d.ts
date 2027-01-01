import * as THREE from 'three';
import { windPatch3D } from './wind3d';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import {
  defaultWater3D,
  resolveAmbientOcclusion3D,
  resolveVolumetricFog3D,
  type Environment3D,
  type Material3D,
  type Rain3D,
  type Surface3DKind,
  type ToneMapping3D,
  type VolumetricFog3D,
  type Water3D,
} from './types';

/**
 * Realism kit: the shader side of the twelve techniques in docs/realism.md.
 *
 * Everything here is opt-in. A material without any of the realism fields is never touched, so it compiles to exactly
 * the Three.js program it always did.
 */

// ---------- 1-3, 6, 9: surfaces, subsurface light and rim light on standard PBR materials ----------

type SurfaceName = Exclude<Surface3DKind, 'none'>;

const SURFACE_ID: Record<SurfaceName, number> = { sand: 1, rock: 2, rust: 3, dirt: 4 };

export interface MaterialRealism3D {
  surface: Surface3DKind;
  scale: number;
  color: number;
  bump: number;
  roughness: number;
  wear: number;
  subsurface: number;
  subsurfaceColor: number;
  /** The light comes out of the surface's own colour: dark hair painted on skin then does not glow like the skin beside it. */
  subsurfaceOwn: boolean;
  rim: number;
  rimColor: number;
  rimPower: number;
}

/** The realism settings of a material, or null when it uses none of them. */
export function materialRealism3D(m: Partial<Material3D>, subsurfaceOwn = false): MaterialRealism3D | null {
  const surface = m.surface ?? 'none';
  const subsurface = m.subsurface ?? 0;
  const rim = m.rimStrength ?? 0;
  if (surface === 'none' && subsurface <= 0 && rim <= 0) return null;
  return {
    surface,
    scale: m.surfaceScale ?? 1,
    color: m.surfaceColor ?? 0.6,
    bump: m.surfaceBump ?? 0.6,
    roughness: m.surfaceRoughness ?? 0.5,
    wear: m.surfaceWear ?? 0.4,
    subsurface,
    subsurfaceColor: m.subsurfaceColor ?? m.color ?? 0xffffff,
    subsurfaceOwn,
    rim,
    rimColor: m.rimColor ?? 0xffe2b8,
    rimPower: m.rimPower ?? 3,
  };
}

/** Uniforms every caustic-lit material of one renderer shares, so the water can change without recompiling anything. */
export interface CausticUniforms {
  uCausticTime: { value: number };
  uCausticLevel: { value: number };
  uCausticStrength: { value: number };
  /** Water rectangle: centre x, centre z, half width, half depth. */
  uCausticArea: { value: THREE.Vector4 };
}

export function makeCausticUniforms(): CausticUniforms {
  return {
    uCausticTime: { value: 0 },
    uCausticLevel: { value: 0 },
    uCausticStrength: { value: 0 },
    uCausticArea: { value: new THREE.Vector4(0, 0, 1, 1) },
  };
}

interface PatchState {
  realism: MaterialRealism3D | null;
  caustics: CausticUniforms | null;
  hair: boolean;
  lining: boolean;
}

const _patched = new WeakMap<THREE.Material, PatchState>();

const NOISE_GLSL = /* glsl */ `
float twHash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float twNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(twHash(i), twHash(i + vec3(1, 0, 0)), f.x), mix(twHash(i + vec3(0, 1, 0)), twHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(twHash(i + vec3(0, 0, 1)), twHash(i + vec3(1, 0, 1)), f.x), mix(twHash(i + vec3(0, 1, 1)), twHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
`;

const SURFACE_GLSL = /* glsl */ `
uniform mat4 modelMatrix;
uniform vec4 uSurf; // scale, colour variation, bump, roughness variation
uniform float uSurfWear;
varying vec3 vTwPos;
float twPix; // size of a pixel in noise space: detail finer than this fades out instead of shimmering

float twFade(float freq) { return 1.0 - smoothstep(0.25, 0.8, twPix * freq); }
float twFbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  float f = 1.0;
  for (int i = 0; i < 3; i++) {
    float w = twFade(f);
    v += a * (w > 0.02 ? mix(0.5, twNoise(p * f + float(i) * 17.3), w) : 0.5);
    f *= 2.03;
    a *= 0.5;
  }
  return v / 0.875;
}
// Relief of the surface, roughly 0..1. Colour, normals and roughness all read this one field, so they line up.
float twHeight(vec3 p) {
  #if TW_SURFACE == 1
    float warp = twNoise(p * 0.35) * 7.0 + twNoise(p * 1.1) * 1.6;
    float ripple = 0.5 + 0.5 * sin(p.x * 3.2 + p.z * 5.6 + warp);
    float rf = twFade(1.1);
    ripple = rf > 0.02 ? mix(0.5, ripple * ripple, rf) : 0.5;
    float gf = twFade(26.0);
    float grain = gf > 0.02 ? mix(0.5, twNoise(p * 26.0), gf) : 0.5;
    return ripple * 0.62 + grain * 0.07 + twNoise(p * 0.8) * 0.31;
  #elif TW_SURFACE == 2
    // sediment: hard and soft beds of uneven thickness, broken by a few vertical joints
    float w1 = twNoise(p * 0.9);
    vec3 q = p + vec3(w1 - 0.5, (twNoise(p * 0.9 + 31.0) - 0.5), (w1 - 0.5)) * 0.85;
    float bf = twFade(2.6);
    float beds = bf > 0.02 ? mix(0.5, smoothstep(0.3, 0.7, twNoise(vec3(q.x * 0.12, q.y * 2.6, q.z * 0.12))), bf) : 0.5;
    float ff = twFade(9.0);
    float fine = ff > 0.02 ? mix(0.5, twNoise(vec3(q.x * 0.5, q.y * 9.0, q.z * 0.5)), ff) : 0.5;
    float jf = twFade(5.0);
    float joint = 0.0;
    if (jf > 0.02) {
      float j0 = 1.0 - abs(twNoise(vec3(q.x * 1.1, q.y * 0.18, q.z * 1.1) + 13.0) * 2.0 - 1.0);
      joint = smoothstep(0.92, 1.0, j0) * jf;
    }
    return clamp(beds * 0.42 + fine * 0.2 + twFbm(p * 2.5) * 0.42 - joint * 0.32, 0.0, 1.0);
  #elif TW_SURFACE == 3
    return twFbm(p * 3.1);
  #else
    float clod = twFbm(p * 2.4);
    float pf = twFade(7.0);
    float pebble = pf > 0.02 ? smoothstep(0.62, 0.8, twNoise(p * 7.0)) * pf : 0.0;
    return clod * 0.7 + pebble * 0.3;
  #endif
}
`;

const CAUSTIC_GLSL = /* glsl */ `
uniform float uCausticTime;
uniform float uCausticLevel;
uniform float uCausticStrength;
uniform vec4 uCausticArea;
varying vec3 vTwWorld;
float twCell(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d = 1.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec3 h = vec3(i + g, 4.0);
    vec2 o = 0.5 + 0.42 * sin(uCausticTime * 1.1 + 6.2831 * vec2(twHash(h), twHash(h + 19.7)));
    d = min(d, length(g + o - f));
  }
  return d;
}
float twCaustic(vec2 p) {
  float a = twCell(p * 0.9);
  float b = twCell(p * 1.27 + 11.0);
  return pow(a, 3.0) * 1.7 + pow(b, 3.0) * 1.3 + pow(a * b, 1.5) * 1.5;
}
`;

/** Metres a strand looks out of the hair for its shadow: hair lets light through, so the lock above does not put it in the dark. */
const HAIR_OPEN = 0.014;

/**
 * Hair cards. A card is a flat picture of many round strands, so the light of a flat surface is wrong for it: the back of a card went black,
 * locks threw hard shadows on each other, and a strand ended in a step of whole pixels.
 */
const HAIR_LIGHT_GLSL = /* glsl */ `
vec3 twStrand; // along the strands, in view space
void RE_Direct_Hair(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  float nl = dot(geometryNormal, directLight.direction);
  float round = saturate((nl + 0.45) / 1.45); // light goes on round the head through the hair
  vec3 own = material.diffuseContribution;
  reflectedLight.directDiffuse += directLight.color * round * own * RECIPROCAL_PI;
  // two lights run along a strand (Kajiya-Kay, moved as Marschner measured): one off its outside, one that went through it and took its colour
  vec3 halfway = normalize(directLight.direction + geometryViewDir);
  float outer = dot(normalize(twStrand + geometryNormal * 0.10), halfway);
  float inner = dot(normalize(twStrand - geometryNormal * 0.14), halfway);
  vec3 deep = own / max(max3(own), 0.02);
  float lit = saturate((nl + 0.2) / 1.2);
  reflectedLight.directSpecular += directLight.color * lit * (
    0.020 * pow(max(1.0 - outer * outer, 0.0), 60.0) + deep * (0.012 + 0.05 * max3(own)) * pow(max(1.0 - inner * inner, 0.0), 12.0));
}
#undef RE_Direct
#define RE_Direct RE_Direct_Hair
`;

function hairShader(shader: { vertexShader: string; fragmentShader: string }): void {
  const swap = (at: string, by: string): void => {
    shader.fragmentShader = shader.fragmentShader.replace(at, by);
  };
  shader.vertexShader = shader.vertexShader.replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
    #if defined(USE_SHADOWMAP) && defined(HAS_NORMAL)
      worldPosition.xyz += transformNormalByInverseViewMatrix(normalize(transformedNormal), viewMatrix) * length(modelMatrix[1].xyz) * ${HAIR_OPEN};
    #endif`);
  // Soft over one pixel, and as full from far away as from near: the small pictures of a texture average strands and gaps to too little.
  swap('#include <alphatest_fragment>', `
    #if defined(USE_ALPHATEST) && defined(USE_MAP)
      vec2 twDots = vMapUv * vec2(textureSize(map, 0));
      vec2 twDx = dFdx(twDots);
      vec2 twDy = dFdy(twDots);
      float twMip = max(0.0, 0.5 * log2(max(dot(twDx, twDx), dot(twDy, twDy))));
      float twCover = diffuseColor.a * (1.0 + 0.25 * twMip);
      #ifdef ALPHA_TO_COVERAGE
        diffuseColor.a = saturate((twCover - alphaTest) / max(fwidth(twCover), 0.85) + 0.5);
        if (diffuseColor.a < 0.05) discard;
      #else
        if (twCover < alphaTest) discard;
      #endif
    #else
      #include <alphatest_fragment>
    #endif`);
  // the hair's normals stand off the head on both sides of a card; where one looks away from the eye it is bent back to the rim
  swap('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'));
  swap('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
    {
      vec3 twEye = normalize(vViewPosition);
      normal = normalize(normal + twEye * max(0.0, 0.15 - dot(normal, twEye)));
      twStrand = vec3(0.0, 1.0, 0.0);
      #ifdef USE_MAP
        vec3 twPx = dFdx(vViewPosition);
        vec3 twPy = dFdy(vViewPosition);
        vec2 twUx = dFdx(vMapUv);
        vec2 twUy = dFdy(vMapUv);
        float twTurn = twUx.x * twUy.y - twUy.x * twUx.y;
        vec3 twAlong = (twPy * twUx.x - twPx * twUy.x) * sign(twTurn);
        if (dot(twAlong, twAlong) > 0.0) twStrand = normalize(twAlong);
      #endif
      twStrand = normalize(twStrand - normal * dot(twStrand, normal));
    }`);
  swap('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${HAIR_LIGHT_GLSL}`);
}

function patchMaterial(mat: THREE.MeshStandardMaterial, change: Partial<PatchState>): void {
  const wind = windPatch3D(mat);
  const state: PatchState = { ...(_patched.get(mat) ?? (wind && _patched.get(wind.source)) ?? { realism: null, caustics: null, hair: false, lining: false }), ...change };
  _patched.set(mat, state);
  const r = state.realism;
  const surf = r && r.surface !== 'none' ? SURFACE_ID[r.surface] : 0;
  const sss = Boolean(r && r.subsurface > 0);
  const rim = Boolean(r && r.rim > 0);
  const caustics = state.caustics;

  mat.customProgramCacheKey = () => `tw-realism:${surf}:${sss ? 1 : 0}:${rim ? 1 : 0}:${caustics ? 1 : 0}:${state.hair ? 1 : 0}:${state.lining ? 1 : 0}`;
  mat.onBeforeCompile = (shader) => {
    const vert = (at: string, add: string): void => {
      shader.vertexShader = shader.vertexShader.replace(at, `${at}\n${add}`);
    };
    const frag = (at: string, add: string): void => {
      shader.fragmentShader = shader.fragmentShader.replace(at, `${at}\n${add}`);
    };
    // Later calls for the same anchor land closer to it, so shared code goes in last.
    if (rim) {
      shader.uniforms.uRimColor = { value: new THREE.Color(r!.rimColor) };
      shader.uniforms.uRim = { value: new THREE.Vector2(r!.rim, r!.rimPower) };
      frag('#include <common>', 'uniform vec3 uRimColor;\nuniform vec2 uRim;');
      frag('#include <lights_fragment_end>', `
        totalEmissiveRadiance += uRimColor * uRim.x * pow(1.0 - saturate(dot(normal, geometryViewDir)), uRim.y);`);
    }
    if (sss) {
      shader.uniforms.uSssColor = { value: new THREE.Color(r!.subsurfaceColor) };
      shader.uniforms.uSss = { value: new THREE.Vector2(r!.subsurface, r!.subsurfaceOwn ? 1 : 0) };
      frag('#include <common>', 'uniform vec3 uSssColor;\nuniform vec2 uSss;');
      // Sunlight that enters the far side and leaves toward the eye. The lit side is shadowed by the sheet itself, so no shadow term.
      frag('#include <lights_fragment_end>', `
        #if NUM_DIR_LIGHTS > 0
          vec3 sssTint = uSssColor * uSss.x * mix(vec3(1.0), min(diffuseColor.rgb * 2.0, vec3(1.0)), uSss.y);
          for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
            vec3 sssL = directionalLights[i].direction;
            float back = saturate(dot(-normal, sssL));
            float through = pow(saturate(dot(geometryViewDir, -normalize(sssL + normal * 0.35))), 3.0);
            reflectedLight.directDiffuse += sssTint * directionalLights[i].color * RECIPROCAL_PI * (back * 0.75 + through * 1.5);
          }
        #endif`);
    }
    if (caustics) {
      Object.assign(shader.uniforms, caustics);
      vert('#include <common>', 'varying vec3 vTwWorld;');
      vert('#include <project_vertex>', `
        vec4 twWorld = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          twWorld = instanceMatrix * twWorld;
        #endif
        vTwWorld = (modelMatrix * twWorld).xyz;`);
      frag('#include <lights_fragment_end>', `
        float twDepth = uCausticLevel - vTwWorld.y;
        if (uCausticStrength > 0.0 && twDepth > 0.0 && all(lessThan(abs(vTwWorld.xz - uCausticArea.xy), uCausticArea.zw))) {
          float twC = twCaustic(vTwWorld.xz + vTwWorld.y * 0.35) * smoothstep(0.0, 0.25, twDepth) * exp(-twDepth * 0.35);
          reflectedLight.directDiffuse *= 1.0 + twC * uCausticStrength * 2.5;
        }`);
      frag('#include <common>', CAUSTIC_GLSL);
    }
    if (surf > 0) {
      shader.uniforms.uSurf = { value: new THREE.Vector4(r!.scale, r!.color, r!.bump, r!.roughness) };
      shader.uniforms.uSurfWear = { value: r!.wear };
      vert('#include <common>', 'varying vec3 vTwPos;');
      // Object space scaled to metres: the pattern sticks to a moving object and does not stretch with its scale.
      vert('#include <begin_vertex>', 'vTwPos = position * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));');
      frag('#include <color_fragment>', `
        vec3 twP = vTwPos * uSurf.x;
        twPix = length(fwidth(twP));
        float twH = twHeight(twP);
        float twMacro = twNoise(twP * 0.23 + 5.0);
        #if TW_SURFACE == 3
          float twEdge = mix(0.86, 0.22, uSurfWear);
          float twRust = uSurfWear <= 0.0 ? 0.0 : smoothstep(twEdge - 0.05, twEdge + 0.05, twH);
          vec3 twRustColor = mix(vec3(0.16, 0.045, 0.015), vec3(0.42, 0.15, 0.045), twNoise(twP * 9.0));
          diffuseColor.rgb = mix(diffuseColor.rgb * mix(1.0, 0.65 + 0.6 * twMacro, uSurf.y), twRustColor, twRust);
        #else
          diffuseColor.rgb *= mix(1.0, (0.45 + twH * 0.95) * (0.72 + 0.56 * twMacro), uSurf.y);
        #endif`);
      frag('#include <roughnessmap_fragment>', `
        #if TW_SURFACE == 3
          roughnessFactor = mix(roughnessFactor * mix(1.0, 0.55 + 0.9 * twMacro, uSurf.w), 0.96, twRust * max(uSurf.w, 0.35));
        #else
          roughnessFactor *= mix(1.0, 1.15 - twH * 0.45, uSurf.w);
        #endif
        roughnessFactor = clamp(roughnessFactor, 0.04, 1.0);`);
      frag('#include <metalnessmap_fragment>', `
        #if TW_SURFACE == 3
          metalnessFactor *= 1.0 - twRust * 0.9;
        #endif`);
      frag('#include <normal_fragment_maps>', `
        if (uSurf.z > 0.0) {
          // Mikkelsen screen-space derivative bump mapping (-vViewPosition = mvPosition.xyz in Three.js).
          vec3 twPos = -vViewPosition;
          vec3 twDpx = dFdx(twPos);
          vec3 twDpy = dFdy(twPos);
          vec3 twR1 = cross(twDpy, normal);
          vec3 twR2 = cross(normal, twDpx);
          float twDet = dot(twDpx, twR1);
          float twScale = uSurf.z * 0.35;
          #if TW_SURFACE == 3
            twScale *= twRust;
          #endif
          vec3 twGrad = (twR1 * dFdx(twH) + twR2 * dFdy(twH)) * twScale;
          normal = normalize(abs(twDet) * normal - sign(twDet) * twGrad);
        }`);
      frag('#include <common>', `#define TW_SURFACE ${surf}\n${SURFACE_GLSL}`);
    }
    if (surf > 0 || caustics) frag('#include <common>', NOISE_GLSL);
    if (state.lining) frag('#include <metalnessmap_fragment>', 'if (!gl_FrontFacing) { diffuseColor.rgb *= 0.5; roughnessFactor = 0.95; metalnessFactor = 0.0; }');
    if (state.hair) hairShader(shader); // last: it puts some of the anchors above in other words
  };
  wind?.install();
  mat.needsUpdate = true;
}

/** Give a standard material its procedural surface, subsurface light and rim light (does nothing when none are set). */
export function applyMaterialRealism3D(mat: THREE.Material, settings: Partial<Material3D>, subsurfaceOwn = false): void {
  const realism = materialRealism3D(settings, subsurfaceOwn);
  if (!realism || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
  patchMaterial(mat as THREE.MeshStandardMaterial, { realism });
}

/** The inside of a garment is lining: darker than its outside, and without the shine of leather or a zip. */
export function applyLining3D(mat: THREE.Material): void {
  if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) patchMaterial(mat as THREE.MeshStandardMaterial, { lining: true });
}

/** Light a material as cards of hair: soft ends, light that goes round and through, and a shine that runs across the strands. */
export function applyHairLight3D(mat: THREE.Material): void {
  if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) patchMaterial(mat as THREE.MeshStandardMaterial, { hair: true });
}

/** Let caustics fall on every standard material under `root`. Materials already done are skipped, so this can run each frame. */
export function applyCaustics3D(root: THREE.Object3D, uniforms: CausticUniforms): void {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) {
      if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial || _patched.get(mat)?.caustics === uniforms) continue;
      patchMaterial(mat as THREE.MeshStandardMaterial, { caustics: uniforms });
    }
  });
}

// ---------- 7: planar reflection ----------

// ---------- visible spot-light beams (shared by the fog and the water) ----------

export const MAX_BEAMS_3D = 3;

export interface BeamUniforms3D {
  uBeamCount: { value: number };
  /** xyz: where the light is, w: its range. */
  uBeamPos: { value: THREE.Vector4[] };
  /** xyz: which way it points, w: cosine of the outer angle. */
  uBeamDir: { value: THREE.Vector4[] };
  /** rgb: colour times intensity, w: distance decay. */
  uBeamColor: { value: THREE.Vector4[] };
  /** x: how much the cone shows in fog, y: cosine of the inner angle. */
  uBeamShape: { value: THREE.Vector2[] };
}

export function makeBeamUniforms3D(): BeamUniforms3D {
  const four = (): THREE.Vector4[] => Array.from({ length: MAX_BEAMS_3D }, () => new THREE.Vector4());
  return { uBeamCount: { value: 0 }, uBeamPos: { value: four() }, uBeamDir: { value: four() }, uBeamColor: { value: four() }, uBeamShape: { value: Array.from({ length: MAX_BEAMS_3D }, () => new THREE.Vector2()) } };
}

const _beamPos = new THREE.Vector3();
const _beamAim = new THREE.Vector3();

/** Describe the lit spot lights that have a visible beam (the first MAX_BEAMS_3D of them). Their world matrices must be up to date. */
export function setBeams3D(u: BeamUniforms3D, lights: Iterable<{ light: THREE.SpotLight; beam: number }>): void {
  let n = 0;
  for (const { light, beam } of lights) {
    if (n >= MAX_BEAMS_3D) break;
    if (beam <= 0 || light.intensity <= 0) continue;
    light.getWorldPosition(_beamPos);
    light.target.getWorldPosition(_beamAim).sub(_beamPos).normalize();
    u.uBeamPos.value[n]!.set(_beamPos.x, _beamPos.y, _beamPos.z, light.distance > 0 ? light.distance : 200);
    u.uBeamDir.value[n]!.set(_beamAim.x, _beamAim.y, _beamAim.z, Math.cos(light.angle));
    u.uBeamColor.value[n]!.set(light.color.r * light.intensity, light.color.g * light.intensity, light.color.b * light.intensity, light.decay);
    u.uBeamShape.value[n]!.set(beam, Math.max(Math.cos(light.angle * (1 - light.penumbra)), Math.cos(light.angle) + 1e-5));
    n++;
  }
  u.uBeamCount.value = n;
}

const BEAM_GLSL = /* glsl */ `
  uniform int uBeamCount;
  uniform vec4 uBeamPos[${MAX_BEAMS_3D}];
  uniform vec4 uBeamDir[${MAX_BEAMS_3D}];
  uniform vec4 uBeamColor[${MAX_BEAMS_3D}];
  uniform vec2 uBeamShape[${MAX_BEAMS_3D}];
  /** Light of beam i arriving at p. */
  vec3 beamAt(int i, vec3 p) {
    vec3 v = p - uBeamPos[i].xyz;
    float d = max(length(v), 0.01);
    float edge = smoothstep(uBeamDir[i].w, uBeamShape[i].y, dot(v / d, uBeamDir[i].xyz));
    float fade = clamp(1.0 - pow(d / uBeamPos[i].w, 4.0), 0.0, 1.0);
    return uBeamColor[i].rgb * edge * fade * fade / pow(max(d, 1.0), uBeamColor[i].w);
  }
`;

export const MAX_WATER_IMPACTS_3D = 8;

const REFLECTIVE_WATER_SHADER = {
  name: 'TilewrightReflectiveWater',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uTime: { value: 0 },
    uShallow: { value: new THREE.Color() },
    uDeep: { value: new THREE.Color() },
    uOpacity: { value: 0.8 },
    uWaveHeight: { value: 0.1 },
    uWaveSpeed: { value: 1 },
    uReflect: { value: 1 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color() },
    uWaterImpacts: { value: Array.from({ length: MAX_WATER_IMPACTS_3D }, () => new THREE.Vector4(0, 0, -100, 0)) },
    ...makeBeamUniforms3D(),
  },
  // The plane lies in local XY facing +Z, as Reflector expects; the mesh is rotated flat.
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    uniform float uTime;
    uniform float uWaveHeight;
    uniform float uWaveSpeed;
    varying vec4 vReflUv;
    varying vec3 vWorldPos;
    void main() {
      vec3 p = position;
      float t = uTime * uWaveSpeed;
      p.z += (sin(p.x * 0.65 + t * 1.4) * cos(p.y * 0.55 + t * 1.1) + sin((p.x + p.y) * 1.1 - t * 1.9) * 0.45) * uWaveHeight;
      vReflUv = textureMatrix * vec4(position, 1.0);
      vec4 wp = modelMatrix * vec4(p, 1.0);
      vWorldPos = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uWaveSpeed;
    uniform float uWaveHeight;
    uniform vec3 uShallow;
    uniform vec3 uDeep;
    uniform float uOpacity;
    uniform float uReflect;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec4 uWaterImpacts[${MAX_WATER_IMPACTS_3D}];
    varying vec4 vReflUv;
    varying vec3 vWorldPos;
    #include <common>
    ${NOISE_GLSL}
    ${BEAM_GLSL}
    float ripple(vec2 p, float t) {
      return twNoise(vec3(p * 1.3, t * 0.6)) * 0.65 + twNoise(vec3(p * 3.4 + 7.0, t * 0.95)) * 0.35;
    }
    void main() {
      float t = uTime * uWaveSpeed;
      vec2 p = vWorldPos.xz;
      vec3 toEye = cameraPosition - vWorldPos;
      float dist = length(toEye);
      vec3 V = toEye / max(dist, 1e-4);
      float h = ripple(p, t);
      float wakeFoam = 0.0;
      for (int i = 0; i < ${MAX_WATER_IMPACTS_3D}; i++) {
        vec4 imp = uWaterImpacts[i];
        if (imp.w <= 0.001) continue;
        float age = uTime - imp.z;
        if (age < 0.0 || age > 2.8) continue;
        float d = length(p - imp.xy);
        float radius = age * 2.6;
        float band = exp(-abs(d - radius) * 1.35);
        float fade = exp(-age * 1.15) * imp.w;
        float ring = sin((d - radius) * 5.2) * band * fade;
        h += ring * 0.55;
        float core = exp(-d * 1.1) * exp(-age * 2.2) * imp.w;
        wakeFoam += (core * 0.75 + band * fade * 0.45 * max(0.0, sin((d - radius) * 5.2 + 0.8)));
      }
      wakeFoam = saturate(wakeFoam);
      float amount = (0.14 + uWaveHeight * 1.35) / (1.0 + dist * 0.035);
      // Screen-space derivative ripple slope: 3x fewer noise evaluations than finite differences.
      vec2 dpx = dFdx(p);
      vec2 dpy = dFdy(p);
      float det = dpx.x * dpy.y - dpx.y * dpy.x;
      float dhx = dFdx(h);
      float dhy = dFdy(h);
      vec2 slope = abs(det) > 1e-8 ? vec2(dpy.y * dhx - dpx.y * dhy, -dpy.x * dhx + dpx.x * dhy) / det * amount : vec2(0.0);
      vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));

      float fresnel = 0.02 + 0.98 * pow(1.0 - saturate(dot(N, V)), 5.0);
      float mirror = saturate((0.2 + 0.8 * pow(1.0 - saturate(dot(N, V)), 3.0)) * uReflect);
      vec2 uv = vReflUv.xy / vReflUv.w + slope * vec2(0.10, 0.16);
      vec3 reflected = texture2D(tDiffuse, clamp(uv, 0.002, 0.998)).rgb;

      vec3 body = mix(uDeep, uShallow, 0.35 + h * 0.4);
      vec3 H = normalize(uSunDir + V);
      vec3 glint = uSunColor * pow(saturate(dot(N, H)), 900.0) * 2.5;
      // a searchlight on the sea: a little of it scatters in the water, the rest glitters off the ripples
      for (int i = 0; i < ${MAX_BEAMS_3D}; i++) {
        if (i >= uBeamCount) break;
        vec3 L = normalize(uBeamPos[i].xyz - vWorldPos);
        vec3 lit = beamAt(i, vWorldPos);
        glint += lit * (uShallow * (0.25 + 0.5 * h) + 0.35 * pow(saturate(dot(N, normalize(L + V))), 60.0));
      }
      vec3 foamCol = mix(vec3(0.88, 0.96, 1.0), uSunColor, 0.25);
      vec3 col = mix(mix(body, reflected, mirror) + glint, foamCol, wakeFoam * 0.72);
      // Looking down you see into the water; toward the horizon it turns into a mirror.
      float alpha = saturate(max(mix(uOpacity * 0.55, uOpacity, fresnel), mirror) + glint.r + wakeFoam * 0.35);
      gl_FragColor = vec4(col, alpha);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
};

/** Water that renders the scene a second time from below and shows it as a rippled reflection. */
export function buildReflectiveWater3D(cfg: Water3D, centerX = 8, centerZ = 8, beams?: BeamUniforms3D): Reflector {
  const w = defaultWater3D(cfg);
  const size = Math.round(512 * Math.max(0.25, Math.min(2, w.reflectionQuality ?? 1)));
  const mesh = new Reflector(new THREE.PlaneGeometry(w.width, w.depth, 32, 32), {
    textureWidth: size,
    textureHeight: size,
    multisample: 0,
    clipBias: 0.003,
    shader: REFLECTIVE_WATER_SHADER,
  });
  const mat = mesh.material as THREE.ShaderMaterial;
  mat.transparent = true;
  mat.depthWrite = false;
  // UniformsUtils.clone shallow-copies uniform arrays; allocate fresh Vector4 slots per Reflector instance.
  mat.uniforms.uWaterImpacts = {
    value: Array.from({ length: MAX_WATER_IMPACTS_3D }, () => new THREE.Vector4(0, 0, -100, 0)),
  };
  if (beams) Object.assign(mat.uniforms, beams);
  mat.uniforms.uShallow!.value.set(w.color);
  mat.uniforms.uDeep!.value.set(w.deepColor);
  mat.uniforms.uOpacity!.value = w.opacity;
  mat.uniforms.uWaveHeight!.value = w.waveHeight;
  mat.uniforms.uWaveSpeed!.value = w.waveSpeed;
  mat.uniforms.uReflect!.value = w.reflectionStrength ?? 1;
  mesh.name = 'Water3D';
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(centerX, w.levelY, centerZ);
  return mesh;
}

/** Mirror a world-space box in a horizontal plane (what a flat reflection of it occupies). */
export function mirrorBoxY(box: THREE.Box3, levelY: number, out: THREE.Box3): THREE.Box3 {
  out.min.set(box.min.x, 2 * levelY - box.max.y, box.min.z);
  out.max.set(box.max.x, 2 * levelY - box.min.y, box.max.z);
  return out;
}

// ---------- 4, 10: passes that need scene depth ----------

/** Draws the scene into its own multisampled target with a depth texture, then hands the picture to the composer. */
export class SceneDepthPass3D extends Pass {
  readonly target: THREE.WebGLRenderTarget;
  private readonly quad: FullScreenQuad;
  private readonly copy: THREE.ShaderMaterial;

  constructor(
    private readonly scene: THREE.Scene,
    public camera: THREE.Camera,
    width: number,
    height: number,
  ) {
    super();
    this.needsSwap = false;
    const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    this.target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: 2, depthTexture });
    this.copy = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: this.target.texture } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main() { gl_FragColor = texture2D(tDiffuse, vUv); }',
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.quad = new FullScreenQuad(this.copy);
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(width, height);
  }

  override render(renderer: THREE.WebGLRenderer, _writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(readBuffer);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.copy.dispose();
    this.quad.dispose();
  }
}

/** Ray-marched fog: thick near the ground, drifting, lit by the sun and cut by its shadows (light shafts). */
export class VolumetricFogPass3D extends Pass {
  private readonly quad: FullScreenQuad;
  readonly material: THREE.ShaderMaterial;

  constructor(
    public camera: THREE.Camera,
    depth: THREE.DepthTexture,
    beams: BeamUniforms3D = makeBeamUniforms3D(),
  ) {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: depth },
        tShadow: { value: null },
        uUseShadow: { value: 0 },
        uShadowMatrix: { value: new THREE.Matrix4() },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color() },
        uFogColor: { value: new THREE.Color() },
        uFog: { value: new THREE.Vector4() }, // density, height falloff, base y, max distance
        uScatter: { value: 1 },
        uNoise: { value: 0.5 },
        uTime: { value: 0 },
        uWaterY: { value: -1e6 },
        ...beams,
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform highp sampler2D tDepth;
        uniform highp sampler2DShadow tShadow;
        uniform float uUseShadow;
        uniform mat4 uShadowMatrix;
        uniform mat4 uInvProj;
        uniform mat4 uCamWorld;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uFogColor;
        uniform vec4 uFog;
        uniform float uScatter;
        uniform float uNoise;
        uniform float uTime;
        varying vec2 vUv;
        uniform float uWaterY;
        #define STEPS 14
        #define BEAM_STEPS 10
        ${NOISE_GLSL}
        ${BEAM_GLSL}
        float fogAt(vec3 p) {
          float d = uFog.x * exp(-max(0.0, p.y - uFog.z) * uFog.y);
          if (uNoise <= 0.01) return d;
          return d * mix(1.0, twNoise(p * 0.16 + vec3(uTime * 0.35, 0.0, uTime * 0.12)) * 2.0, uNoise);
        }
        /** The stretch of the ray that is inside beam i's cone (x > y: none), so a thin beam far away is never stepped over. */
        vec2 insideBeam(int i, vec3 a, vec3 ray, float len) {
          vec3 co = a - uBeamPos[i].xyz;
          vec3 d = uBeamDir[i].xyz;
          float c2 = uBeamDir[i].w * uBeamDir[i].w;
          float rd = dot(ray, d);
          float cd = dot(co, d);
          float A = rd * rd - c2;
          float B = rd * cd - c2 * dot(ray, co);
          float C = cd * cd - c2 * dot(co, co);
          float disc = B * B - A * C;
          if (disc <= 0.0 || abs(A) < 1e-7) return vec2(1.0, 0.0);
          float q = sqrt(disc);
          float t0 = min((-B - q) / A, (-B + q) / A);
          float t1 = max((-B - q) / A, (-B + q) / A);
          vec2 s;
          if (A < 0.0) s = vec2(t0, t1);
          else s = rd > 0.0 ? vec2(t1, len) : vec2(0.0, t0);
          s = vec2(max(s.x, 0.0), min(s.y, len));
          // the cone behind the light is its mirror image, not the beam
          if (cd + rd * 0.5 * (s.x + s.y) < 0.0) return vec2(1.0, 0.0);
          // no further than the light reaches
          float along = cd + rd * s.y;
          if (rd > 1e-4 && along > uBeamPos[i].w) s.y = (uBeamPos[i].w - cd) / rd;
          return s;
        }
        vec3 toWorld(float depth) {
          vec4 v = uInvProj * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0);
          return (uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz;
        }
        float sunVisible(vec3 p) {
          if (uUseShadow < 0.5) return 1.0;
          vec4 s = uShadowMatrix * vec4(p, 1.0);
          s.xyz /= s.w;
          if (any(lessThan(s.xyz, vec3(0.0))) || any(greaterThan(s.xyz, vec3(1.0)))) return 1.0;
          return texture(tShadow, vec3(s.xy, s.z - 0.002));
        }
        void main() {
          vec4 scene = texture2D(tDiffuse, vUv);
          vec3 a = toWorld(0.0);
          vec3 b = toWorld(texture2D(tDepth, vUv).r);
          vec3 ray = b - a;
          float len = length(ray);
          ray /= max(len, 1e-4);
          // water does not write depth: stop at its surface, or the fog under it would be counted too
          if (a.y > uWaterY && ray.y < 0.0) len = min(len, (a.y - uWaterY) / -ray.y);
          len = min(len, uFog.w);

          float g = 0.72;
          float c = dot(ray, uSunDir);
          float phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5) * 0.25;
          float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

          float T = 1.0;
          vec3 light = vec3(0.0);
          float prev = 0.0;
          for (int i = 0; i < STEPS; i++) {
            // steps grow with distance, so the near fog keeps its detail
            float f = (float(i) + 1.0) / float(STEPS);
            float next = len * f * f;
            float ds = next - prev;
            vec3 p = a + ray * (prev + ds * jitter);
            prev = next;
            float stepT = exp(-fogAt(p) * ds);
            vec3 lit = uFogColor * 0.55 + uSunColor * phase * uScatter * sunVisible(p) * 0.35;
            light += T * (1.0 - stepT) * lit;
            T *= stepT;
          }
          for (int i = 0; i < ${MAX_BEAMS_3D}; i++) {
            if (i >= uBeamCount) break;
            vec2 s = insideBeam(i, a, ray, len);
            if (s.x >= s.y) continue;
            float ds = (s.y - s.x) / float(BEAM_STEPS);
            // fog throws most light onward, so a beam is brightest when it points at you
            float k = dot(ray, uBeamDir[i].xyz);
            float glow = 0.35 + 0.65 * pow(0.5 - 0.5 * k, 4.0) * 3.0;
            for (int j = 0; j < BEAM_STEPS; j++) {
              float t = s.x + (float(j) + jitter) * ds;
              vec3 p = a + ray * t;
              light += beamAt(i, p) * uBeamShape[i].x * glow * fogAt(p) * ds * pow(max(T, 1e-4), t / max(len, 1e-3));
            }
          }
          gl_FragColor = vec4(scene.rgb * T + light, scene.a);
        }
      `,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  configure(fog: VolumetricFog3D, fallbackColor: number): void {
    const f = resolveVolumetricFog3D(fog);
    const u = this.material.uniforms;
    u.uFogColor!.value.set(f.color ?? fallbackColor);
    u.uFog!.value.set(f.density, f.heightFalloff, f.baseY, f.maxDistance);
    u.uScatter!.value = f.sunScatter;
    u.uNoise!.value = f.noise;
  }

  /** The height of the water's surface, or null when there is none. */
  setWater(levelY: number | null): void {
    this.material.uniforms.uWaterY!.value = levelY ?? -1e6;
  }

  /** Follow the sun and its shadow map (call after the shadow map was drawn, or a frame late: the map is reused). */
  setSun(sun: THREE.DirectionalLight, time: number): void {
    const u = this.material.uniforms;
    u.uSunDir!.value.copy(sun.position).sub(sun.target.position).normalize();
    u.uSunColor!.value.copy(sun.color).multiplyScalar(sun.intensity);
    u.uTime!.value = time;
    const map = sun.castShadow ? sun.shadow.map?.depthTexture : null;
    u.tShadow!.value = map ?? null;
    u.uUseShadow!.value = map ? 1 : 0;
    u.uShadowMatrix!.value.copy(sun.shadow.matrix);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const u = this.material.uniforms;
    u.tDiffuse!.value = readBuffer.texture;
    u.uInvProj!.value.copy(this.camera.projectionMatrixInverse);
    u.uCamWorld!.value.copy(this.camera.matrixWorld);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}

// ---------- 12: tone mapping ----------

export const TONE_MAPPING_3D: Record<ToneMapping3D, THREE.ToneMapping> = {
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
  none: THREE.NoToneMapping,
};

// ---------- rain ----------

/** Half the width of the box of rain that goes along with the camera, and its height. */
const RAIN_BOX = [22, 26] as const;

export function buildRain3D(cfg: Rain3D): THREE.LineSegments {
  const seeds = new Float32Array(cfg.drops * 2 * 4);
  // (the same rain every time: a picture of a scene does not change by itself)
  let s = 1;
  const next = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < cfg.drops; i++) {
    const [x, y, z] = [next(), next(), next()];
    seeds.set([x, y, z, 0, x, y, z, 1], i * 8);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cfg.drops * 2 * 3), 3));
  geom.setAttribute('seed', new THREE.BufferAttribute(seeds, 4));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uVelocity: { value: new THREE.Vector3(cfg.wind, -cfg.speed, cfg.wind * 0.3) },
      uBox: { value: new THREE.Vector3(RAIN_BOX[0] * 2, RAIN_BOX[1], RAIN_BOX[0] * 2) },
      uNearest: { value: cfg.nearest },
      uColor: { value: new THREE.Color(cfg.color) },
      uOpacity: { value: cfg.opacity },
    },
    vertexShader: `
      attribute vec4 seed;
      uniform float uTime;
      uniform vec3 uVelocity;
      uniform vec3 uBox;
      uniform float uNearest;
      varying float vFade;
      void main() {
        vec3 fall = uVelocity * (0.8 + 0.4 * fract(seed.x * 57.0 + seed.z * 13.0));
        // every drop comes back in at the top of a box that goes along with the camera
        vec3 at = mod(seed.xyz * uBox + fall * uTime - cameraPosition, uBox) - uBox * 0.5;
        float away = length(at.xz);
        vFade = smoothstep(uNearest, uNearest + 0.6, away) * (1.0 - smoothstep(uBox.x * 0.32, uBox.x * 0.5, away)) * (0.25 + 0.75 * seed.w);
        gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + at + fall * 0.045 * seed.w, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vFade;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity * vFade);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const rain = new THREE.LineSegments(geom, mat);
  rain.name = 'rain';
  rain.frustumCulled = false;
  return rain;
}

// ---------- the whole look ----------

/**
 * One click from a plain scene to the full look: turns the scene-wide techniques on and leaves the author's colours, sun
 * and terrain shape alone. Water and terrain only change when the scene has them.
 */
export function realisticEnvironment3D(env: Environment3D): Partial<Environment3D> {
  return {
    shadows: true,
    shadowSoftness: 3,
    toneMapping: 'aces',
    ambientOcclusion: resolveAmbientOcclusion3D({ ...env.ambientOcclusion, enabled: true }),
    // the ray-marched fog replaces the flat distance fog
    fogEnabled: false,
    volumetricFog: resolveVolumetricFog3D({ ...env.volumetricFog, enabled: true }),
    postProcess: {
      bloomEnabled: true,
      bloomStrength: 0.4,
      bloomRadius: 0.5,
      bloomThreshold: 1,
      vignette: 0.25,
      saturation: 1.05,
      contrast: 1.03,
      chromaticAberration: 0,
      ...env.postProcess,
      enabled: true,
    },
    ...(env.terrain?.enabled ? { terrain: { ...env.terrain, surface: env.terrain.surface && env.terrain.surface !== 'none' ? env.terrain.surface : 'dirt' } } : {}),
    ...(env.water?.enabled ? { water: { ...env.water, reflections: true, caustics: true } } : {}),
  };
}
