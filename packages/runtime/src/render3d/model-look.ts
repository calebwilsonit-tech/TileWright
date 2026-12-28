import * as THREE from 'three';

/**
 * What a generated model asks for that glTF cannot say, read from its materials' extras: toon light in bands, an ink line
 * round the shape, and soft edges on hair cards. A model without these extras is left as it is.
 *
 * Extras: `tw_shading` "toon" with `tw_bands`; `tw_outline` (width in metres) with `tw_ink` (#rrggbb);
 * `tilewrightShading` "hair".
 */
export function applyModelLook(root: THREE.Object3D): void {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const toon = new Map<THREE.Material, THREE.Material>();
  for (const mesh of meshes) {
    const material = mesh.material;
    if (Array.isArray(material)) continue;
    const extras = material.userData as { tw_shading?: unknown; tw_bands?: unknown; tw_outline?: unknown; tw_ink?: unknown; tilewrightShading?: unknown };
    if (extras.tilewrightShading === 'hair') material.alphaToCoverage = true;
    if (extras.tw_shading === 'toon') {
      let banded = toon.get(material);
      if (!banded) {
        banded = toonMaterial(material as THREE.MeshStandardMaterial, Number(extras.tw_bands) || 3);
        toon.set(material, banded);
      }
      mesh.material = banded;
    }
    const width = Number(extras.tw_outline);
    if (width > 0 && width < 0.1) mesh.add(outline(mesh, width, typeof extras.tw_ink === 'string' ? extras.tw_ink : '#000000'));
  }
}

/** The steps of light a toon material takes, darkest first. */
function bandTexture(bands: number): THREE.DataTexture {
  const count = Math.min(8, Math.max(2, Math.round(bands)));
  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) data.set([0, 1, 2].map(() => Math.round(255 * (0.45 + (0.55 * i) / (count - 1)))).concat(255), i * 4);
  const texture = new THREE.DataTexture(data, count, 1);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

function toonMaterial(from: THREE.MeshStandardMaterial, bands: number): THREE.MeshToonMaterial {
  const material = new THREE.MeshToonMaterial({
    name: from.name,
    color: from.color,
    map: from.map,
    normalMap: from.normalMap,
    alphaTest: from.alphaTest,
    transparent: from.transparent,
    opacity: from.opacity,
    side: from.side,
    vertexColors: from.vertexColors,
    gradientMap: bandTexture(bands),
  });
  material.userData = from.userData;
  from.dispose();
  return material;
}

/** An inside-out copy of a mesh, pushed out along its normals, that follows the same bones and face shapes. */
function outline(mesh: THREE.Mesh, width: number, ink: string): THREE.Mesh {
  const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(ink), side: THREE.BackSide });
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
