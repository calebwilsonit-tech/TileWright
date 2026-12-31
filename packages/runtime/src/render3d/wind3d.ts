import * as THREE from 'three';
import { DEFAULT_WIND_3D, type Environment3D, type Mesh3D } from './types';

type Mode = 'foliage' | 'hair' | 'cloth';
type Options = Pick<Mesh3D, 'windMode' | 'windScale'>;
type Weather = Pick<Environment3D, 'windStrength' | 'windDirection' | 'windTurbulence'>;
const words = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z]+/g, ' ');
const rigid = /\b(skin|body|head|face|eyes?|lashes|eyelashes|eyebrows?|teeth|mouth|nails?|metal|stone|rocks?|wood|bark|trunks?|branches|branch|twigs?|terrain|ground|vehicle|car|truck|wheel|tyres?|tires?|chassis|glass|boots?|shoes?|helmet|armor|pole|poles)\b/;
const fitted = /\b(shirts?|tshirt|tee|jackets?|vest|jeans|cowl|pants|shorts|trousers|sleeves?|blouse|hoodie)\b/;
const hair = /\b(hair|haircards?|haircap|hairstyle|fringe|bangs|pony *tails?|braids?|strands?|beard|fur|mane)\b/;
const cloth = /\b(cloth|clothes|clothing|garments?|outfits?|capes?|cloaks?|coats?|dresses|dress|skirts?|robes?|tunics?|scarf|scarves|flags?|banners?|curtains?|sails?|fabric)\b/;
const foliage = /\b(foliage|leaf|leafcards?|leaves|canopy|grass|grasses|ferns?|bush|bushes|shrubs?|fronds?|plants?|petals?|reeds?|vines?|vegetation|flowers?|needles)\b/;

export function windForName(name: string): Mode | null {
  const part = words(name);
  if (rigid.test(part)) return null;
  if (hair.test(part)) return 'hair';
  if (cloth.test(part) || fitted.test(part)) return 'cloth';
  return foliage.test(part) ? 'foliage' : null;
}

/** A named material takes precedence over the enclosing mesh or garment. */
export function classifyWind3D(mesh: THREE.Mesh, material: THREE.Material, options: Options = {}, hint = ''): Mode | null {
  const mode = options.windMode;
  if (mode === 'off' || (options.windScale ?? 1) <= 0) return null;
  if (mode === 'foliage' || mode === 'hair' || mode === 'cloth') return mode;
  if (material.userData.tilewrightShading === 'hair') return 'hair';
  if (material.userData.tilewrightShading === 'skin') return null;
  for (const name of [material.name, mesh.name, hint, mesh.parent?.name]) {
    if (!name) continue;
    const kind = windForName(name);
    if (kind) return kind;
    if (rigid.test(words(name))) return null;
    // The generator calls the fitted torso 'top'. Avoid matching an arbitrary prop's top.
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && words(name).trim() === 'top') return 'cloth';
  }
  // Cutouts are common on imported vegetation, but an actor's masked detail is not a leaf.
  return material.alphaTest > 0 && !(mesh as THREE.SkinnedMesh).isSkinnedMesh ? 'foliage' : null;
}

const waves = {
  foliage: '0.047 * (0.56 + 0.42 * sin(phase) + 0.19 * sin(2.3 * phase + detail) + 0.13 * sin(5.7 * phase + 2.1 * detail))',
  hair: '0.078 * (0.57 + 0.38 * sin(1.6 * phase + drop) + 0.18 * sin(4.7 * phase + detail + 5.0 * drop))',
  cloth: '0.085 * (0.52 + 0.40 * sin(phase - 4.0 * drop) + 0.25 * sin(2.6 * phase - 7.0 * drop + detail))',
};

// Weight in bind space so animation never moves the pin. Apply the offset AFTER skinning
// in world axes, including instance rotation and scale, before projection and shadow lookup.
function displacement(mode: Mode): string {
  return `
if (uWindStrength > 0.0) {
  float height = dot(position, twWindAxis);
  float drop = clamp((height - twWindPin.x) * twWindPin.y, 0.0, 1.0);
  float weight = smoothstep(twWindPin.w, 1.0, drop);
  if (weight > 0.0) {
    mat4 frame = modelMatrix;
    #ifdef USE_INSTANCING
      frame = frame * instanceMatrix;
    #endif
    vec3 wp = (frame * vec4(transformed, 1.0)).xyz;
    float span = length(mat3(frame) * twWindAxis) / abs(twWindPin.y);
    float travel = dot(wp.xz, uWindDir);
    float phase = uWindTime * 2.45 - travel * 0.83 + wp.y * 0.35;
    float detail = dot(wp, vec3(5.2, 3.1, 4.0));
    float gust = 1.0 + uWindTurbulence * (0.48 * sin(uWindTime * 1.17 - travel * 0.39) + 0.22 * sin(phase * 1.71));
    float bend = ${waves[mode]};
    vec2 flow = uWindDir * bend + vec2(-uWindDir.y, uWindDir.x) * (0.012 * sin(phase * 1.54 + detail));
    vec3 offset = vec3(flow.x, 0.004 * sin(phase + detail), flow.y) * (span * weight * gust * uWindStrength * twWindPin.z);
    mat3 basis = mat3(frame);
    if (abs(determinant(basis)) > 1e-12) transformed += inverse(basis) * offset;
  }
}`;
}

const patches = new WeakMap<THREE.Material, { source: THREE.Material; install(): void }>();
/** A later realism pass (e.g. enabling water caustics) rebuilds the base shader. */
export const windPatch3D = (mat: THREE.Material) => patches.get(mat);

export class Wind3D {
  readonly uniforms = {
    uWindTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2() },
    uWindStrength: { value: 0 },
    uWindTurbulence: { value: 0 },
  };
  private count = 0;
  get active(): boolean { return this.count > 0 && this.uniforms.uWindStrength.value > 0; }

  sync(env: Weather, time: number): void {
    const u = this.uniforms;
    const angle = ((env.windDirection ?? DEFAULT_WIND_3D.windDirection) % 360) * Math.PI / 180;
    u.uWindTime.value = time;
    u.uWindDir.value.set(Math.cos(angle), Math.sin(angle));
    u.uWindStrength.value = env.windStrength ?? DEFAULT_WIND_3D.windStrength;
    u.uWindTurbulence.value = env.windTurbulence ?? DEFAULT_WIND_3D.windTurbulence;
  }

  /** Run only on creation. Shared glTF materials need separate pins, even for two locks of hair. */
  attach(root: THREE.Object3D, options: Options, hint = '', shared = true): void {
    const scale = THREE.MathUtils.clamp(options.windScale ?? 1, 0, 3);
    if (!scale || options.windMode === 'off') return;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry.attributes.position) return;
      const prepare = (source: THREE.Material): THREE.Material => {
        if (patches.has(source)) return source;
        // User-written shaders can opt in with the standard Three.js projection chunk.
        if (source instanceof THREE.ShaderMaterial && !source.vertexShader.includes('#include <project_vertex>')) return source;
        // Ink hulls use the same geometry and movement as their parent, even for unnamed hair cards.
        const parent = mesh.parent as THREE.Mesh | null;
        const base = source.name === 'ink line' && parent?.isMesh ? parent : mesh;
        const sample = base === mesh ? source : Array.isArray(base.material) ? base.material[0]! : base.material;
        const mode = classifyWind3D(base, sample, options, hint);
        if (!mode) return source;
        // Geometry bounding boxes can include a morph's extremes. Only the rest pose defines the root.
        const positions = mesh.geometry.attributes.position!;
        const box = new THREE.Box3(), point = new THREE.Vector3();
        for (let i = 0; i < positions.count; i++) box.expandByPoint(point.fromBufferAttribute(positions, i));
        // TileWright plane primitives lie in XZ before the author rotates them upright.
        const flat = box.max.y - box.min.y < 1e-6;
        const axis = flat ? 'z' : 'y';
        const span = box.max[axis] - box.min[axis];
        if (!(span > 1e-6)) return source;
        const top = mode !== 'foliage';
        const snug = mode === 'cloth' && (fitted.test(words(`${base.name} ${sample.name} ${hint}`)) ||
          ((base as THREE.SkinnedMesh).isSkinnedMesh && words(sample.name).trim() === 'top'));
        const rootHeight = flat ? (top ? -box.min.z : -box.max.z) : (top ? box.max.y : box.min.y);
        const pin = new THREE.Vector4(rootHeight, (top ? -1 : 1) / span,
          scale * (snug ? 0.09 : 1), snug ? 0.55 : mode === 'hair' ? 0.32 : 0.08);
        const up = flat ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
        const material = shared ? source.clone() : source;
        const install = (mat: THREE.Material): void => {
          const compile = mat.onBeforeCompile;
          const cache = mat.customProgramCacheKey;
          // Three's default key reads onBeforeCompile, which is about to change.
          const key = cache === THREE.Material.prototype.customProgramCacheKey ? () => compile.toString() : () => cache.call(mat);
          mat.onBeforeCompile = (shader, renderer) => {
            compile.call(mat, shader, renderer);
            const anchor = '#include <project_vertex>';
            if (!shader.vertexShader.includes(anchor)) return;
            Object.assign(shader.uniforms, this.uniforms, { twWindPin: { value: pin }, twWindAxis: { value: up } });
            shader.vertexShader = `uniform float uWindTime, uWindStrength, uWindTurbulence;
uniform vec2 uWindDir;
uniform vec4 twWindPin;
uniform vec3 twWindAxis;
${shader.vertexShader.replace(anchor, displacement(mode) + '\n' + anchor)}`;
          };
          mat.customProgramCacheKey = () => `${key()}|tw-wind-${mode}`;
          mat.needsUpdate = true;
        };
        material.onBeforeCompile = source.onBeforeCompile;
        material.customProgramCacheKey = source.customProgramCacheKey;
        patches.set(material, { source, install: () => install(material) });
        install(material);
        if (mesh.castShadow && !Array.isArray(mesh.material) && !mesh.customDepthMaterial && !mesh.customDistanceMaterial) {
          const textured = source as { map?: THREE.Texture | null; alphaMap?: THREE.Texture | null };
          const cutout = source.alphaTest > 0
            ? { map: textured.map ?? null, alphaMap: textured.alphaMap ?? null, alphaTest: source.alphaTest }
            : {};
          const depth = mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, ...cutout });
          const distance = mesh.customDistanceMaterial = new THREE.MeshDistanceMaterial(cutout);
          install(depth);
          install(distance);
          material.addEventListener('dispose', function releaseShadows() {
            material.removeEventListener('dispose', releaseShadows);
            depth.dispose();
            distance.dispose();
          });
        }
        this.count++;
        const release = () => {
          material.removeEventListener('dispose', release);
          this.count--;
        };
        material.addEventListener('dispose', release);
        return material;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(prepare) : prepare(mesh.material);
    });
  }
}
