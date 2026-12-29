import * as THREE from 'three';
import { applyHairLight3D, applyMaterialRealism3D } from './realism3d';

/**
 * How a model asks to be drawn. glTF materials can only describe real surfaces, so the asset tools write the rest into a material's extras
 * (packages/asset-tools/py/face/blender.py, and tw_look.py shows the same in its previews):
 *
 * - `tw_shading`: "toon" (light in steps) or "unlit" (the plain colour); `tw_bands` how many steps, `tw_shade` the darkest one's tint (#hex)
 * - `tw_outline`: an ink line round the shape, in metres; `tw_ink` its colour (#hex)
 * - `tw_subsurface`: how much light goes into it, 0 to 1
 * - `tilewrightShading`: "hair" for cards of hair, whose edges are then softer
 * - `tw_look`: 2 for hair cut out of a picture whose strands are lit as strands, and for skin whose light takes its own colour along.
 *   The asset tools write it since they were made to be seen so; a model without it looks as it did before there was such a thing
 *
 * Any GLB may use them, whoever made it.
 */

const HEX = /^#[0-9a-f]{6}$/i;
const hex = (v: unknown, or: string): THREE.Color => new THREE.Color(typeof v === 'string' && HEX.test(v) ? v : or);
const amount = (v: unknown, max: number): number => (typeof v === 'number' && v > 0 ? Math.min(v, max) : 0);

const _steps = new Map<string, THREE.DataTexture>();
const STEPS = 128;
const INK = 'ink line';

/** The colours light takes on its way from the dark side to the lit one, shared by every material that asks for the same. */
export function toonSteps3D(bands: number, shade: THREE.Color): THREE.DataTexture {
  const n = Math.max(2, Math.min(8, Math.round(bands)));
  const key = `${n}:${shade.getHexString()}`;
  let tex = _steps.get(key);
  if (tex) return tex;
  const data = new Uint8Array(STEPS * 4);
  for (let x = 0; x < STEPS; x++) {
    const at = (x + 0.5) / STEPS;
    let band = 0;
    for (let i = 1; i < n; i++) if (at >= 0.5 + (0.42 * (i - 1)) / (n - 1)) band = i;
    const t = band / (n - 1);
    data.set([shade.r, shade.g, shade.b].map((d) => Math.round((d + (1 - d) * t) * 255)), x * 4);
    data[x * 4 + 3] = 255;
  }
  tex = new THREE.DataTexture(data, STEPS, 1, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  _steps.set(key, tex);
  return tex;
}

/** three's toon light reads one channel of its steps; ours have a colour, so that shade can be violet and not just darker. */
function tintSteps(shader: { fragmentShader: string }): void {
  const chunk = THREE.ShaderChunk.gradientmap_pars_fragment.replace('vec3( texture2D( gradientMap, coord ).r )', 'texture2D( gradientMap, coord ).rgb');
  shader.fragmentShader = shader.fragmentShader.replace('#include <gradientmap_pars_fragment>', chunk);
}

function redrawn(from: THREE.MeshStandardMaterial): THREE.Material {
  const x = from.userData as Record<string, unknown>;
  const same = {
    name: from.name,
    color: from.color,
    map: from.map,
    side: from.side,
    vertexColors: from.vertexColors,
    transparent: from.transparent,
    opacity: from.opacity,
    alphaTest: from.alphaTest,
  };
  let to: THREE.Material;
  if (x.tw_shading === 'unlit') to = new THREE.MeshBasicMaterial(same);
  else {
    to = new THREE.MeshToonMaterial({
      ...same,
      emissive: from.emissive,
      emissiveMap: from.emissiveMap,
      emissiveIntensity: from.emissiveIntensity,
      gradientMap: toonSteps3D(typeof x.tw_bands === 'number' ? x.tw_bands : 2, hex(x.tw_shade, '#a59ab8')),
    });
    to.onBeforeCompile = tintSteps;
    to.customProgramCacheKey = () => 'tw-toon-steps';
  }
  to.userData = from.userData;
  return to;
}

/** The ink: the shape again, a little bigger and seen from the inside. It grows before the face shapes and the bones move it. */
function inkMaterial(width: number, colour: THREE.Color): THREE.Material {
  const mat = new THREE.MeshBasicMaterial({ color: colour, side: THREE.BackSide });
  mat.name = INK;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uInk = { value: width };
    // Grown along the normals, then set back from the camera along its own line of sight: that leaves the picture of the line where it is,
    // and keeps it from showing through in creases (nostrils, the corners of a mouth, ears) where the shell crosses the skin.
    shader.vertexShader = `uniform float uInk;\n${shader.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\ttransformed += normalize( normal ) * uInk;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tmvPosition.xyz *= 1.0 + uInk * 2.5 / max( length( mvPosition.xyz ), 0.001 );\n\tgl_Position = projectionMatrix * mvPosition;')}`;
  };
  mat.customProgramCacheKey = () => 'tw-ink-line';
  return mat;
}

function outlined(mesh: THREE.Mesh, ink: THREE.Material): THREE.Mesh {
  const skinned = mesh as THREE.SkinnedMesh;
  let hull: THREE.Mesh;
  if (skinned.isSkinnedMesh) {
    const s = new THREE.SkinnedMesh(mesh.geometry, ink);
    s.bindMode = skinned.bindMode;
    s.bind(skinned.skeleton, skinned.bindMatrix);
    hull = s;
  } else hull = new THREE.Mesh(mesh.geometry, ink);
  hull.name = `${mesh.name} ink`;
  // the very same weights, so the line follows the face; no names for them, or the face would be counted twice
  hull.morphTargetInfluences = mesh.morphTargetInfluences;
  hull.morphTargetDictionary = undefined;
  hull.userData = { ...mesh.userData };
  hull.castShadow = hull.receiveShadow = false;
  hull.frustumCulled = mesh.frustumCulled;
  hull.raycast = () => undefined; // a click means the shape under it
  return hull;
}

/** Whether a mesh is only the ink round another one: it throws no shadow and has no surface of its own. */
export const isInkLine3D = (mesh: THREE.Mesh): boolean => !Array.isArray(mesh.material) && mesh.material?.name === INK;

const isHair = (m: THREE.Material): boolean => (m.userData as Record<string, unknown>).tilewrightShading === 'hair';
const newLook = (m: THREE.Material): boolean => (m.userData as Record<string, unknown>).tw_look === 2;

/** Edges as soft as the picture's many samples allow. The canvas itself must stay opaque there, or the page behind it shines through as bright dots. */
function softEdges(m: THREE.Material): void {
  m.alphaToCoverage = true;
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.ZeroFactor;
  m.blendSrcAlpha = THREE.OneFactor;
  m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
}

/** Draw a loaded model the way its materials ask for. Returns how many meshes were changed. */
export function applyLooks3D(root: THREE.Object3D): number {
  const done = new Map<THREE.Material, THREE.Material>();
  const inks = new Map<string, THREE.Material>();
  const hulls: [THREE.Mesh, THREE.Mesh][] = [];
  let changed = 0;
  const look = (mat: THREE.Material): THREE.Material => {
    let to = done.get(mat);
    if (to) return to;
    to = mat;
    const x = mat.userData as Record<string, unknown>;
    if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
      if (x.tw_shading === 'toon' || x.tw_shading === 'unlit') {
        to = redrawn(mat as THREE.MeshStandardMaterial);
        mat.dispose();
      } else if (amount(x.tw_subsurface, 1)) {
        // a fifth of the engine's effect already warms the shadow side; in the new look it takes the skin's own colour along, or painted stubble would glow red
        applyMaterialRealism3D(mat, { subsurface: amount(x.tw_subsurface, 1) * 0.2, subsurfaceColor: 0xff6a4a }, newLook(mat));
      } else if (isHair(mat) && newLook(mat) && mat.alphaTest > 0 && !mat.transparent) {
        softEdges(mat);
        applyHairLight3D(mat);
      }
    }
    if (isHair(to)) to.alphaToCoverage = true;
    done.set(mat, to);
    return to;
  };
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const x = (list[0]?.userData ?? {}) as Record<string, unknown>;
    if (!list.some((m) => m && Object.keys(m.userData).some((k) => k.startsWith('tw_') || k === 'tilewrightShading'))) return;
    changed++;
    mesh.material = Array.isArray(mesh.material) ? list.map(look) : look(list[0]!);
    const width = amount(x.tw_outline, 1);
    if (!width) return;
    const colour = hex(x.tw_ink, '#000000');
    const key = `${width}:${colour.getHexString()}`;
    let ink = inks.get(key);
    if (!ink) inks.set(key, (ink = inkMaterial(width, colour)));
    hulls.push([mesh, outlined(mesh, ink)]);
  });
  // added afterwards: the walk above must not meet them. Under the shape, so that whatever moves it moves both.
  for (const [mesh, hull] of hulls) mesh.add(hull);
  return changed;
}
