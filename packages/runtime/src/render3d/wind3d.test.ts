import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { World } from '../scene/world';
import { DirtPainter3D } from './dirt-material3d';
import { applyLooks3D } from './looks3d';
import { applyCaustics3D, makeCausticUniforms } from './realism3d';
import { defaultEnvironment3D, makeMesh3D } from './types';
import { classifyWind3D, Wind3D } from './wind3d';

function part(name: string, mat = new THREE.MeshStandardMaterial()) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), mat);
  mesh.name = name;
  return mesh;
}
function compile(material: THREE.Material) {
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
}

describe('automatic wind', () => {
  it('recognises generated and imported parts without matching substrings in unrelated names', () => {
    const mat = new THREE.MeshStandardMaterial();
    for (const [mode, names] of Object.entries({
      foliage: 'foliage_cards LeafCard.001 canopy grass ferns bush shrub fronds plant',
      hair: 'Hair_01 fringe bangs PonyTail braids strands beard fur mane',
      cloth: 'garment outfit cape cloak coat jacket shirt dress skirt robe tunic scarf flags banner curtain sail tee trousers',
      rigid: 'terrain trunk bark_wood skin body head eyes teeth metal stone car wheel chassis vehicle chair hairstyleStone manifold',
    })) {
      for (const n of names.split(' ')) expect(classifyWind3D(part(n), mat), n).toBe(mode === 'rigid' ? null : mode);
    }
    const masked = new THREE.MeshStandardMaterial({ alphaTest: 0.42 });
    expect(classifyWind3D(part('card'), masked)).toBe('foliage');
    expect(classifyWind3D(part('trunk'), masked)).toBeNull();
    masked.userData.tilewrightShading = 'hair';
    expect(classifyWind3D(new THREE.SkinnedMesh(), masked)).toBe('hair');
    masked.name = 'bark_wood';
    delete masked.userData.tilewrightShading;
    expect(classifyWind3D(part('shrub'), masked)).toBeNull();
  });

  it('honours both ways to opt out and clamps a forced response', () => {
    const mesh = part('Stone');
    const wind = new Wind3D();
    expect(classifyWind3D(mesh, mesh.material, { windMode: 'hair' })).toBe('hair');
    expect(classifyWind3D(part('Cape'), mesh.material, { windMode: 'off' })).toBeNull();
    expect(classifyWind3D(part('Cape'), mesh.material, { windScale: 0 })).toBeNull();
    wind.attach(mesh, makeMesh3D({ windMode: 'cloth', windScale: 8 }));
    expect(compile(mesh.material).uniforms.twWindPin!.value).toMatchObject({ z: 3 });
  });

  it('reads bind heights from interleaved glTF vertices', () => {
    const mesh = part('Hair');
    const buffer = new THREE.InterleavedBuffer(new Float32Array([9, 0, -2, 0, 9, 0, 3, 0]), 4);
    mesh.geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 1));
    new Wind3D().attach(mesh, {});
    expect(compile(mesh.material).uniforms.twWindPin!.value).toMatchObject({ x: 3, y: -0.2 });
  });

  it('pins opposite ends in bind space, including a deeper pin for fitted tops', () => {
    const wind = new Wind3D();
    for (const name of ['shirt', 'cape', 'hair', 'grass']) {
      const mesh = part(name);
      wind.attach(mesh, {});
      const pin = compile(mesh.material).uniforms.twWindPin!.value as THREE.Vector4;
      const root = name === 'grass' ? -1 : 1;
      expect((root - pin.x) * pin.y).toBeCloseTo(0);
      expect((-root - pin.x) * pin.y).toBe(1);
      if (name === 'shirt') {
        expect(pin.w).toBeGreaterThan(0.5);
        expect(pin.z).toBeLessThan(0.1);
      }
    }
  });

  it('preserves prior hooks and isolates shared materials, instances, alpha tests, morphs and skinning', () => {
    const mat = new THREE.MeshStandardMaterial();
    mat.onBeforeCompile = (shader) => { shader.vertexShader += '\n// original'; };
    mat.customProgramCacheKey = () => 'base';
    const grass = new THREE.InstancedMesh(new THREE.BoxGeometry(), mat, 2);
    grass.name = 'Grass';
    const hair = new THREE.SkinnedMesh(new THREE.BoxGeometry(), mat);
    hair.name = 'Hair';
    const coat = part('coat', mat), trunk = part('trunk', mat);
    const wind = new Wind3D();
    wind.attach(new THREE.Group().add(grass, hair, coat, trunk), {});
    const keys = [grass, hair, coat, trunk].map((m) => m.material.customProgramCacheKey());
    expect(keys).toEqual(['base|tw-wind-foliage', 'base|tw-wind-hair', 'base|tw-wind-cloth', 'base']);
    expect(trunk.material).toBe(mat);
    for (const m of [grass, hair, coat]) {
      const shader = compile(m.material);
      const code = shader.vertexShader;
      expect(code).toContain('// original');
      expect(code).toContain('frame * instanceMatrix');
      expect(code.indexOf('if (uWindStrength > 0.0)')).toBeGreaterThan(code.indexOf('#include <skinning_vertex>'));
      expect(code.indexOf('transformed += inverse')).toBeGreaterThan(code.indexOf('#include <morphtarget_vertex>'));
      expect(code.indexOf('transformed += inverse')).toBeLessThan(code.indexOf('#include <project_vertex>'));
      expect(shader.uniforms.uWindTime).toBe(wind.uniforms.uWindTime);
    }
    const leafMap = new THREE.Texture();
    const masked = part('leaf', new THREE.MeshStandardMaterial({ map: leafMap, alphaTest: 0.35 }));
    masked.castShadow = true;
    wind.attach(masked, {});
    expect(masked.material.alphaTest).toBe(0.35);
    expect(compile(masked.material).fragmentShader).toContain('#include <alphatest_fragment>');
    const depthMat = masked.customDepthMaterial as THREE.MeshDepthMaterial;
    const distMat = masked.customDistanceMaterial as THREE.MeshDistanceMaterial;
    expect(depthMat.alphaTest).toBe(0.35);
    expect(depthMat.map).toBe(leafMap);
    expect(distMat.alphaTest).toBe(0.35);
    expect(distMat.map).toBe(leafMap);
  });

  it('keeps outlines, caustics, hair lighting and a dirt mask through shader changes', () => {
    const mesh = part('Hair', new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    mesh.material.userData = { tilewrightShading: 'hair', tw_look: 2, tw_outline: 0.002, tilewrightDirt: { mask: 0 } };
    applyLooks3D(mesh);
    new Wind3D().attach(mesh, {});
    applyCaustics3D(mesh, makeCausticUniforms());
    const ink = compile((mesh.children[0] as THREE.Mesh).material as THREE.Material);
    expect(ink.vertexShader).toContain('uInk');
    expect(ink.vertexShader).toContain('uWindTime');
    const painter = new DirtPainter3D();
    const world = new World();
    const e = world.spawn({ components: { dirt3d: { amount: 0.5 } } });
    painter.add(e.id, { parser: { getDependency: async () => null } }, mesh);
    painter.sync(world, new Map());
    const shader = compile(mesh.material);
    expect(shader.vertexShader).toContain('vTwDirtUv');
    expect(shader.vertexShader.match(/uniform float uWindTime/g)).toHaveLength(1);
    expect(shader.fragmentShader).toContain('twStrand');
    expect(shader.fragmentShader).toContain('uCausticTime');
    expect(mesh.material.customProgramCacheKey()).toContain('|tw-wind-hair|tw-dirt');
    painter.dispose();
  });

  it('keeps a single vector and program through changes of weather, including exact calm and frozen time', () => {
    const wind = new Wind3D();
    const mesh = part('Hair');
    mesh.castShadow = true;
    wind.attach(mesh, {});
    const version = mesh.material.version, u = wind.uniforms, dir = u.uWindDir.value;
    wind.sync(defaultEnvironment3D(), 0);
    expect(u.uWindStrength.value).toBe(0.25);
    expect(u.uWindTurbulence.value).toBe(0.4);
    expect(dir.angle()).toBeCloseTo(35 * Math.PI / 180);
    for (const [angle, x, z] of [[0, 1, 0], [90, 0, 1], [180, -1, 0], [270, 0, -1], [360, 1, 0]] as const) {
      wind.sync(defaultEnvironment3D({ windDirection: angle }), 42);
      expect(u.uWindDir.value).toBe(dir);
      expect(dir.x).toBeCloseTo(x);
      expect(dir.y).toBeCloseTo(z);
      expect(wind.active).toBe(true);
    }
    wind.sync(defaultEnvironment3D({ windStrength: 0 }), 42);
    expect(u.uWindTime.value).toBe(42);
    expect(u.uWindStrength.value).toBe(0);
    expect(wind.active).toBe(false);
    expect(mesh.material.version).toBe(version);
    const depth = vi.spyOn(mesh.customDepthMaterial!, 'dispose');
    const distance = vi.spyOn(mesh.customDistanceMaterial!, 'dispose');
    mesh.material.dispose();
    mesh.material.dispose(); // Shared cleanup paths must release the shadow pair only once.
    wind.sync(defaultEnvironment3D(), 43);
    expect(wind.active).toBe(false);
    expect(depth).toHaveBeenCalledOnce();
    expect(distance).toHaveBeenCalledOnce();
  });
});
