import * as THREE from 'three';

/**
 * What a generated model asks for that glTF cannot say, read from its materials' extras: toon light in bands, flat colour,
 * an ink line round the shape, and soft edges on hair cards. A model without these extras is left as it is.
 *
 * Extras: `tw_shading` "toon" (with `tw_bands` and `tw_shade`, the darkest band's tint) or "unlit"; `tw_outline` (width in
 * metres) with `tw_ink` (#rrggbb); `tilewrightShading` "hair". Colours are written #rrggbb.
 */
export function applyModelLook(root: THREE.Object3D): void {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const redrawn = new Map<THREE.Material, THREE.Material>();
  for (const mesh of meshes) {
    const material = mesh.material;
    if (Array.isArray(material)) continue;
    const extras = material.userData as { tw_shading?: unknown; tw_bands?: unknown; tw_shade?: unknown; tw_outline?: unknown; tw_ink?: unknown; tilewrightShading?: unknown };
    if (extras.tw_shading === 'toon' || extras.tw_shading === 'unlit') {
      let other = redrawn.get(material);
      if (!other) {
        other = redraw(material as THREE.MeshStandardMaterial, extras.tw_shading, Number(extras.tw_bands) || 3, hex(extras.tw_shade, '#b4b4b4'));
        redrawn.set(material, other);
      }
      mesh.material = other;
    }
    if (extras.tilewrightShading === 'hair') (mesh.material as THREE.Material).alphaToCoverage = true;
    const width = Number(extras.tw_outline);
    if (width > 0 && width < 0.1) mesh.add(outline(mesh, width, hex(extras.tw_ink, '#000000')));
  }
}

const hex = (value: unknown, otherwise: string): THREE.Color => new THREE.Color(typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : otherwise);

/** The steps of light a toon material takes, from the shade's tint up to full light. */
function bandTexture(bands: number, shade: THREE.Color): THREE.DataTexture {
  const count = Math.min(8, Math.max(2, Math.round(bands)));
  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) data.set([shade.r, shade.g, shade.b].map((dark) => Math.round(255 * (dark + ((1 - dark) * i) / (count - 1)))).concat(255), i * 4);
  const texture = new THREE.DataTexture(data, count, 1);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

function redraw(from: THREE.MeshStandardMaterial, shading: 'toon' | 'unlit', bands: number, shade: THREE.Color): THREE.Material {
  const same = {
    name: from.name,
    color: from.color,
    map: from.map,
    alphaTest: from.alphaTest,
    transparent: from.transparent,
    opacity: from.opacity,
    side: from.side,
    vertexColors: from.vertexColors,
  };
  let material: THREE.MeshToonMaterial | THREE.MeshBasicMaterial;
  if (shading === 'unlit') material = new THREE.MeshBasicMaterial(same);
  else {
    material = new THREE.MeshToonMaterial({
      ...same,
      normalMap: from.normalMap,
      emissive: from.emissive,
      emissiveMap: from.emissiveMap,
      emissiveIntensity: from.emissiveIntensity,
      gradientMap: bandTexture(bands, shade),
    });
    // three reads one channel of the steps; these have a colour, so that shade can be violet and not only darker
    material.onBeforeCompile = (shader) => {
      const steps = THREE.ShaderChunk.gradientmap_pars_fragment.replace('vec3( texture2D( gradientMap, coord ).r )', 'texture2D( gradientMap, coord ).rgb');
      shader.fragmentShader = shader.fragmentShader.replace('#include <gradientmap_pars_fragment>', steps);
    };
    material.customProgramCacheKey = () => 'tw-toon';
  }
  material.userData = from.userData;
  from.dispose();
  return material;
}

/** An inside-out copy of a mesh, pushed out along its normals, that follows the same bones and face shapes. */
function outline(mesh: THREE.Mesh, width: number, ink: THREE.Color): THREE.Mesh {
  const material = new THREE.MeshBasicMaterial({ color: ink, side: THREE.BackSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.twOutline = { value: width };
    // Grown along the normals, then set back from the camera along its own line of sight: that leaves the picture of the line where
    // it is, and keeps it from showing through in creases (nostrils, the corners of a mouth, ears) where the shell crosses the skin.
    shader.vertexShader = `uniform float twOutline;\n${shader.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\ttransformed += normalize( normal ) * twOutline;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tmvPosition.xyz *= 1.0 + twOutline * 2.5 / max( length( mvPosition.xyz ), 0.001 );\n\tgl_Position = projectionMatrix * mvPosition;')}`;
  };
  material.customProgramCacheKey = () => 'tw-outline';
  let shell: THREE.Mesh;
  if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
    const source = mesh as THREE.SkinnedMesh;
    const skinned = new THREE.SkinnedMesh(mesh.geometry, material);
    skinned.bind(source.skeleton, source.bindMatrix);
    skinned.frustumCulled = source.frustumCulled;
    shell = skinned;
  } else shell = new THREE.Mesh(mesh.geometry, material);
  shell.name = `${mesh.name} outline`;
  // the same arrays, so whatever moves the face moves its line
  shell.morphTargetDictionary = mesh.morphTargetDictionary;
  shell.morphTargetInfluences = mesh.morphTargetInfluences;
  shell.raycast = () => undefined;
  shell.userData.outline = true;
  return shell;
}
