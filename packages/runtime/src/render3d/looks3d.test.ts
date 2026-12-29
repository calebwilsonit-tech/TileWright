import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GltfHumanoidAdapter } from './humanoid-rig';
import { applyLooks3D, isInkLine3D, toonSteps3D } from './looks3d';

function face(extras: Record<string, unknown>, more: THREE.MeshPhysicalMaterialParameters = {}): THREE.Mesh {
  const geo = new THREE.SphereGeometry(0.1, 8, 6);
  geo.morphAttributes.position = [geo.attributes.position!.clone(), geo.attributes.position!.clone()];
  const mat = new THREE.MeshPhysicalMaterial({ name: 'skin', color: 0xd0bcd4, ...more });
  mat.userData = extras;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'face';
  mesh.updateMorphTargets();
  mesh.morphTargetDictionary = { jawOpen: 0, eyeBlinkLeft: 1 };
  return mesh;
}

const compiled = (mat: THREE.Material): { vertexShader: string; fragmentShader: string } => {
  const lib = mat instanceof THREE.MeshToonMaterial ? THREE.ShaderLib.toon : THREE.ShaderLib.basic;
  const shader = { uniforms: {}, vertexShader: lib!.vertexShader, fragmentShader: lib!.fragmentShader };
  mat.onBeforeCompile(shader as never, undefined as never);
  return shader;
};

describe('looks a model asks for in its material extras', () => {
  it('leaves a model that asks for nothing as it is', () => {
    const mesh = face({ note: 1 });
    const mat = mesh.material;
    expect(applyLooks3D(new THREE.Group().add(mesh))).toBe(0);
    expect(mesh.material).toBe(mat);
    expect(mesh.children).toHaveLength(0);
  });

  it('lights in steps, with the shade in its own colour', () => {
    const map = new THREE.Texture();
    const mesh = face({ tw_shading: 'toon', tw_bands: 2, tw_shade: '#8060c0' }, { map, side: THREE.DoubleSide });
    applyLooks3D(mesh);
    const mat = mesh.material as THREE.MeshToonMaterial;
    expect(mat.isMeshToonMaterial).toBe(true);
    expect(mat).toMatchObject({ name: 'skin', map, side: THREE.DoubleSide });
    expect(mat.color.getHex()).toBe(0xd0bcd4);
    const steps = (mat.gradientMap as THREE.DataTexture).image.data as Uint8Array;
    const shade = new THREE.Color('#8060c0');
    expect([...steps.slice(0, 3)]).toEqual([shade.r, shade.g, shade.b].map((v) => Math.round(v * 255)));
    expect([...steps.slice(-4)]).toEqual([255, 255, 255, 255]);
    // three may reword its shader: then the tint would silently be gone
    expect(compiled(mat).fragmentShader).toContain('texture2D( gradientMap, coord ).rgb');
  });

  it('shares steps between materials, and has as many as were asked for', () => {
    const shade = new THREE.Color('#404040');
    expect(toonSteps3D(3, shade)).toBe(toonSteps3D(3, shade.clone()));
    const data = toonSteps3D(4, shade).image.data as Uint8Array;
    expect(new Set(Array.from({ length: 128 }, (_, x) => data[x * 4])).size).toBe(4);
  });

  it('shows a plain colour without light', () => {
    const mesh = face({ tw_shading: 'unlit' });
    applyLooks3D(mesh);
    expect((mesh.material as THREE.MeshBasicMaterial).isMeshBasicMaterial).toBe(true);
  });

  it('draws an ink line that follows the face, and does not count its shapes twice', () => {
    const mesh = face({ tw_outline: 0.002, tw_ink: '#2f2030' });
    const root = new THREE.Group().add(mesh);
    applyLooks3D(root);
    const ink = mesh.children[0] as THREE.Mesh;
    expect(isInkLine3D(ink)).toBe(true);
    expect(isInkLine3D(mesh)).toBe(false);
    expect(ink.geometry).toBe(mesh.geometry);
    expect((ink.material as THREE.MeshBasicMaterial).side).toBe(THREE.BackSide);
    expect((ink.material as THREE.MeshBasicMaterial).color.getHexString()).toBe('2f2030');
    expect(compiled(ink.material as THREE.Material).vertexShader).toMatch(/begin_vertex>\s+transformed \+= normalize\( normal \) \* uInk/);
    mesh.morphTargetInfluences![0] = 0.7;
    expect(ink.morphTargetInfluences![0]).toBe(0.7);
    expect(new GltfHumanoidAdapter(root).foundMorphCount).toBe(2);
  });

  it('puts the line on the same bones', () => {
    const bone = new THREE.Bone();
    const from = face({ tw_outline: 0.002 });
    const count = from.geometry.attributes.position!.count;
    from.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
    from.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
    const mesh = new THREE.SkinnedMesh(from.geometry, from.material);
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    applyLooks3D(mesh);
    const ink = mesh.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.SkinnedMesh;
    expect(ink.isSkinnedMesh).toBe(true);
    expect(ink.skeleton).toBe(mesh.skeleton);
  });

  it('lets light into skin that says so', () => {
    const mesh = face({ tw_subsurface: 1 });
    const mat = mesh.material as THREE.MeshPhysicalMaterial;
    const before = mat.onBeforeCompile;
    applyLooks3D(mesh);
    expect(mesh.material).toBe(mat);
    expect(mat.onBeforeCompile).not.toBe(before);
  });

  it('is not upset by nonsense', () => {
    const mesh = face({ tw_shading: 'oil', tw_outline: 'wide', tw_ink: 7, tw_subsurface: -1 });
    expect(() => applyLooks3D(mesh)).not.toThrow();
    expect(mesh.children).toHaveLength(0);
  });

  const cards = (extras: Record<string, unknown>, more: THREE.MeshStandardMaterialParameters): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> => {
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, alphaTest: 0.5, map: new THREE.Texture(), ...more });
    mat.userData = extras;
    return new THREE.Mesh(new THREE.PlaneGeometry(), mat);
  };
  const standard = (mat: THREE.Material): { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> } => {
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    mat.onBeforeCompile(shader as never, undefined as never);
    return shader;
  };

  it('lights cards of hair as strands when the model was made to be seen so', () => {
    {
      const mesh = cards({ tilewrightShading: 'hair', tw_look: 2 }, { name: 'x' });
      expect(applyLooks3D(mesh)).toBe(1);
      expect(mesh.material.alphaToCoverage).toBe(true);
      // soft edges must not make holes in the canvas, or the page behind it shines through them
      expect(mesh.material).toMatchObject({ blending: THREE.CustomBlending, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
      const s = standard(mesh.material);
      // every place it needs in the installed three.js
      for (const part of ['#define RE_Direct RE_Direct_Hair', 'float twCover', 'float faceDirection = 1.0;', 'twStrand = normalize(']) expect(s.fragmentShader).toContain(part);
      expect(s.fragmentShader).not.toContain('#include <normal_fragment_begin>');
      expect(s.vertexShader).toContain('worldPosition.xyz += ');
    }
  });

  it('draws hair made before, blended hair and hair of other programs as it always did', () => {
    const before = (mesh: ReturnType<typeof cards>) => ({ patch: mesh.material.onBeforeCompile, blending: mesh.material.blending, transparent: mesh.material.transparent });
    for (const [mesh, soft] of [
      [cards({}, { name: 'hair volume-1024-packed' }), false], // only called hair
      [cards({ tilewrightShading: 'hair' }, { name: 'hair' }), true], // the engine's own characters before the new look
      [cards({ tilewrightShading: 'hair', tw_look: 2 }, { name: 'hair', alphaTest: 0, transparent: true }), true], // see-through strands need their own blending
    ] as const) {
      const was = before(mesh);
      applyLooks3D(mesh);
      expect(before(mesh)).toEqual(was);
      expect(mesh.material.alphaToCoverage).toBe(soft);
    }
  });

  it('lets light into skin in the colour the skin has there, but not into skin made before', () => {
    const own = (extras: object): number => {
      const mesh = face({ tw_subsurface: 1, ...extras });
      applyLooks3D(mesh);
      const s = standard(mesh.material as THREE.Material);
      expect(s.fragmentShader).toContain('min(diffuseColor.rgb * 2.0');
      return (s.uniforms.uSss!.value as THREE.Vector2).y;
    };
    expect(own({ tw_look: 2 })).toBe(1);
    expect(own({})).toBe(0);
  });
});
