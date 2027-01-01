import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MAX_BEAMS_3D, applyCaustics3D, applyMaterialRealism3D, buildRain3D, buildReflectiveWater3D, makeBeamUniforms3D, makeCausticUniforms, materialRealism3D, mirrorBoxY, realisticEnvironment3D, setBeams3D } from './realism3d';
import { SKY_DOME_RADIUS_3D, computeSunShadowBias, hideCulled, shareGlbImages, skyDomeScaleForCamera } from './renderer3d';
import { GltfHumanoidAdapter } from './humanoid-rig';
import { buildWaterPlane3D, createAdvancedMaterial3D, environmentIblCacheKey, needsPostPipeline3D } from './visuals3d';
import { defaultEnvironment3D, defaultTerrain3D, defaultWater3D, makeMaterial3D, resolveRain3D } from './types';

/** Run the material's shader hook on the real Three.js standard shader and hand back the result. */
function compiled(mat: THREE.Material): { vertexShader: string; fragmentShader: string; uniforms: Record<string, unknown> } {
  const lib = THREE.ShaderLib.standard;
  const shader = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} as Record<string, unknown> };
  mat.onBeforeCompile(shader as never, null as never);
  return shader;
}

describe('rain', () => {
  it('is one object with as many streaks as asked for, and the same ones every time', () => {
    const [a, b] = [buildRain3D(resolveRain3D({ enabled: true, drops: 200, wind: 6 })), buildRain3D(resolveRain3D({ enabled: true, drops: 200 }))];
    const seeds = (r: THREE.LineSegments) => [...r.geometry.getAttribute('seed').array];
    expect(seeds(a)).toHaveLength(200 * 2 * 4);
    expect(seeds(a)).toEqual(seeds(b));
    expect((a.material as THREE.ShaderMaterial).uniforms.uVelocity!.value.x).toBe(6);
    expect((a.material as THREE.ShaderMaterial).depthWrite).toBe(false);
  });
});

describe('realism is opt-in', () => {
  it('a scene saved before it existed gains no new keys when it is read and written', () => {
    const env = defaultEnvironment3D({ water: defaultWater3D({ enabled: true }), terrain: defaultTerrain3D({ enabled: true }) });
    for (const key of ['toneMapping', 'shadowSoftness', 'ambientOcclusion', 'volumetricFog', 'rain']) expect(env).not.toHaveProperty(key);
    for (const key of ['reflections', 'caustics']) expect(env.water).not.toHaveProperty(key);
    expect(env.terrain).not.toHaveProperty('surface');
    expect(needsPostPipeline3D(env)).toBe(false);
  });

  it('a plain material keeps the stock program', () => {
    expect(materialRealism3D(makeMaterial3D())).toBeNull();
    const mat = createAdvancedMaterial3D(makeMaterial3D());
    const lib = THREE.ShaderLib.standard;
    expect(compiled(mat).fragmentShader).toBe(lib.fragmentShader);
    expect(compiled(mat).vertexShader).toBe(lib.vertexShader);
  });
});

describe('material realism', () => {
  it('finds every place it needs in the installed Three.js shader', () => {
    // A Three.js update that renames a chunk would switch these effects off without an error; this notices.
    const mat = createAdvancedMaterial3D(makeMaterial3D({ surface: 'rust', subsurface: 1, rimStrength: 1 }));
    applyCaustics3D(new THREE.Mesh(new THREE.BoxGeometry(), mat), makeCausticUniforms());
    const s = compiled(mat);
    for (const part of ['#define TW_SURFACE 3', 'twRustColor', 'roughnessFactor = clamp', 'metalnessFactor *=', 'normal = normalize(abs(twDet) * normal - ', 'uSssColor *', 'uRimColor *', 'twCaustic(vTwWorld']) {
      expect(s.fragmentShader).toContain(part);
    }
    expect(s.vertexShader).toContain('vTwPos = position');
    expect(s.vertexShader).toContain('vTwWorld = ');
    // the noise must be declared before what uses it
    expect(s.fragmentShader.indexOf('float twNoise')).toBeLessThan(s.fragmentShader.indexOf('float twHeight'));
    expect(s.fragmentShader.indexOf('float twHash')).toBeLessThan(s.fragmentShader.indexOf('float twCell'));
  });

  it('reflective water shader includes interactive uWaterImpacts ripple and wake foam uniforms', () => {
    const water = buildReflectiveWater3D(defaultWater3D({ enabled: true, levelY: -0.15 }));
    const mat = water.material as THREE.ShaderMaterial;
    expect(Array.isArray(mat.uniforms.uWaterImpacts?.value)).toBe(true);
    expect((mat.uniforms.uWaterImpacts?.value as THREE.Vector4[]).length).toBe(8);
    expect(mat.fragmentShader).toContain('uWaterImpacts');
    expect(mat.fragmentShader).toContain('wakeFoam');
  });

  it('materials with different effects never share a program', () => {
    const key = (m: Parameters<typeof makeMaterial3D>[0]): string => createAdvancedMaterial3D(makeMaterial3D(m)).customProgramCacheKey();
    const keys = [{}, { surface: 'sand' as const }, { surface: 'rock' as const }, { subsurface: 1 }, { rimStrength: 1 }].map(key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('caustics keep the surface a material already had, and are added once', () => {
    const mat = createAdvancedMaterial3D(makeMaterial3D({ surface: 'sand' })) as THREE.MeshStandardMaterial;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mat);
    const uniforms = makeCausticUniforms();
    applyCaustics3D(mesh, uniforms);
    const version = mat.version;
    applyCaustics3D(mesh, uniforms);
    expect(mat.version).toBe(version);
    expect(compiled(mat).fragmentShader).toContain('#define TW_SURFACE 1');
  });

  it('leaves materials it cannot patch alone', () => {
    const toon = new THREE.MeshToonMaterial();
    const before = toon.onBeforeCompile;
    applyMaterialRealism3D(toon, { surface: 'rock' });
    expect(toon.onBeforeCompile).toBe(before);
  });
});

describe('the one-click look', () => {
  it('turns on the scene-wide techniques and keeps the author\'s colours and sun', () => {
    const env = defaultEnvironment3D({ skyColor: 0x123456, sunX: 3, water: defaultWater3D({ enabled: true, levelY: 2 }), terrain: defaultTerrain3D({ enabled: true, surface: 'sand' }) });
    const after = defaultEnvironment3D({ ...env, ...realisticEnvironment3D(env) });
    expect(after).toMatchObject({ skyColor: 0x123456, sunX: 3, toneMapping: 'aces', ambientOcclusion: { enabled: true }, volumetricFog: { enabled: true }, postProcess: { enabled: true, bloomEnabled: true } });
    expect(after.water).toMatchObject({ levelY: 2, reflections: true, caustics: true });
    expect(after.terrain?.surface).toBe('sand');
  });

  it('does not add water or terrain to a scene without them', () => {
    const patch = realisticEnvironment3D(defaultEnvironment3D());
    expect(patch).not.toHaveProperty('water');
    expect(patch).not.toHaveProperty('terrain');
  });
});

it('mirrors a box in the water line', () => {
  const out = mirrorBoxY(new THREE.Box3(new THREE.Vector3(0, 3, 0), new THREE.Vector3(1, 8, 1)), 1, new THREE.Box3());
  expect([out.min.y, out.max.y]).toEqual([-6, -1]);
});

describe('interactive water ripples', () => {
  it('allocates isolated uWaterImpacts arrays per reflective and non-reflective water plane', () => {
    const cfg = defaultWater3D({ enabled: true, levelY: 0.4 });
    const r1 = buildReflectiveWater3D(cfg);
    const r2 = buildReflectiveWater3D(cfg);
    const m1 = r1.material as THREE.ShaderMaterial;
    const m2 = r2.material as THREE.ShaderMaterial;
    expect(m1.fragmentShader).toContain('uWaterImpacts');
    expect(m1.fragmentShader).toContain('wakeFoam');
    const u1 = m1.uniforms.uWaterImpacts!.value as THREE.Vector4[];
    const u2 = m2.uniforms.uWaterImpacts!.value as THREE.Vector4[];
    expect(u1).toHaveLength(8);
    u1[0]!.set(12, 34, 5, 1);
    expect(u2[0]!.x).toBe(0);
    expect(u2[0]!.w).toBe(0);

    const p1 = buildWaterPlane3D(cfg);
    const p2 = buildWaterPlane3D(cfg);
    const pm1 = p1.material as THREE.ShaderMaterial;
    const pm2 = p2.material as THREE.ShaderMaterial;
    expect(pm1.fragmentShader).toContain('uWaterImpacts');
    expect(pm1.fragmentShader).toContain('wakeFoam');
    (pm1.uniforms.uWaterImpacts!.value as THREE.Vector4[])[0]!.set(7, 8, 2, 0.9);
    expect((pm2.uniforms.uWaterImpacts!.value as THREE.Vector4[])[0]!.w).toBe(0);
  });
});

describe('visible beams', () => {
  const spot = (over: Partial<{ intensity: number; angle: number }> = {}): THREE.SpotLight => {
    // (three.js starts a spot light one metre up)
    const l = new THREE.SpotLight(0xffffff, over.intensity ?? 10, 50, over.angle ?? 0.2, 0.5, 1);
    l.target.position.set(0, -1, 0);
    l.position.set(0, 0, 0);
    l.add(l.target);
    return l;
  };

  it('follows the light as its object turns: a spot shines down its own -Y', () => {
    const u = makeBeamUniforms3D();
    const group = new THREE.Group();
    const l = spot();
    group.add(l);
    group.position.set(3, 10, 4);
    group.rotation.x = Math.PI / 2;
    group.updateMatrixWorld(true);
    setBeams3D(u, [{ light: l, beam: 1 }]);
    expect(u.uBeamCount.value).toBe(1);
    expect(u.uBeamPos.value[0]!.toArray()).toEqual([3, 10, 4, 50]);
    const d = u.uBeamDir.value[0]!;
    expect([d.x, d.y, d.z].map((n) => Math.round(n * 1000) / 1000 + 0)).toEqual([0, 0, -1]);
    expect(d.w).toBeCloseTo(Math.cos(0.2));
  });

  it('skips lights that are off or have no beam, and takes at most three', () => {
    const u = makeBeamUniforms3D();
    const five = Array.from({ length: 5 }, () => ({ light: spot(), beam: 1 }));
    setBeams3D(u, [{ light: spot({ intensity: 0 }), beam: 1 }, { light: spot(), beam: 0 }]);
    expect(u.uBeamCount.value).toBe(0);
    setBeams3D(u, five);
    expect(u.uBeamCount.value).toBe(MAX_BEAMS_3D);
  });
});

describe('culling an object with a light', () => {
  it('hides its mesh and keeps its light', () => {
    const mesh = new THREE.Object3D();
    const lamp = { group: new THREE.Group(), light: new THREE.PointLight(), lodHigh: mesh };
    hideCulled(lamp);
    expect([lamp.group.visible, mesh.visible]).toEqual([true, false]);
    const crate = { group: new THREE.Group(), lodHigh: new THREE.Object3D() };
    hideCulled(crate);
    expect(crate.group.visible).toBe(false);
  });
});

describe('imported scenery', () => {
  const tower = (): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(6, 18, 6));
    m.position.set(2, 8, 0);
    return m;
  };
  const size = (o: THREE.Object3D): number[] => new THREE.Box3().setFromObject(o).min.toArray().map((n) => Math.round(n * 100) / 100 + 0);

  it('is made person-sized by default, and left alone when it keeps its own size', () => {
    expect(size(new GltfHumanoidAdapter(tower()).root)).toEqual([-0.29, 0, -0.29]);
    expect(size(new GltfHumanoidAdapter(tower(), undefined, true).root)).toEqual([-1, -1, -3]);
  });

  it('shares a picture that two models both carry', () => {
    const glb = (pixels: number[]) => {
      const bytes = new Uint8Array(28 + pixels.length);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, 0x46546c67, true);
      bytes.set(pixels, 28); // (an empty JSON chunk, then the picture)
      const texture = new THREE.Texture();
      const json = { textures: [{ source: 0 }], images: [{ bufferView: 0 }], bufferViews: [{ byteLength: pixels.length }] };
      return { texture, bytes, gltf: { parser: { json, associations: new Map([[texture, { textures: 0 }]]) } } as never };
    };
    const known = new Map<string, THREE.Texture['source']>();
    const [a, b, c] = [glb([1, 2, 3]), glb([1, 2, 3]), glb([1, 2, 4])];
    for (const m of [a, b, c]) shareGlbImages(m.gltf, m.bytes, known);
    expect(b.texture.source).toBe(a.texture.source);
    expect(c.texture.source).not.toBe(a.texture.source);
  });
});

describe('sun shadow bias and IBL reflection cache key', () => {
  it('keeps normalBias tight to avoid detached tyre shadows while scaling with map resolution', () => {
    const soft15 = computeSunShadowBias(1.5, 56, 2048);
    const soft30 = computeSunShadowBias(3, 56, 2048);
    const crisp = computeSunShadowBias(0, 56, 2048);
    expect(crisp.normalBias).toBe(0);
    expect(soft15.normalBias).toBeGreaterThan(0);
    expect(soft15.normalBias).toBeLessThan(0.02);
    expect(soft30.normalBias).toBeLessThanOrEqual(0.026);
    expect(soft30.normalBias).toBeGreaterThan(soft15.normalBias);
    expect(soft30.bias).toBeLessThan(0);
  });

  it('invalidates the IBL cache key when groundColor, sunColor, or sun direction change', () => {
    const base = defaultEnvironment3D({ iblPreset: 'sky', skyColor: 0x2b6ec2, horizonColor: 0xcde0f0, groundColor: 0x5a3420, sunColor: 0xfff4e0, sunX: 10, sunY: 20, sunZ: -15 });
    const kBase = environmentIblCacheKey(base);
    expect(environmentIblCacheKey({ ...base, groundColor: 0xcba678 })).not.toBe(kBase);
    expect(environmentIblCacheKey({ ...base, sunColor: 0xffd090 })).not.toBe(kBase);
    expect(environmentIblCacheKey({ ...base, sunX: -20, sunZ: 15 })).not.toBe(kBase);
    // Scaling sun vector uniformly keeps the same direction -> same cache key.
    expect(environmentIblCacheKey({ ...base, sunX: 20, sunY: 40, sunZ: -30 })).toBe(kBase);
    expect(environmentIblCacheKey({ ...base, iblPreset: 'none' })).toBe('none');
    expect(environmentIblCacheKey({ ...base, iblPreset: 'studio' })).toBe('studio');
  });

  it('keeps the sky dome strictly inside both orthographic and short-far camera clipping planes', () => {
    expect(SKY_DOME_RADIUS_3D).toBeGreaterThan(200);
    // Default orthographic far (600) and perspective far (500) hold the full sky dome without clipping.
    expect(SKY_DOME_RADIUS_3D * skyDomeScaleForCamera(600)).toBeLessThan(600);
    expect(SKY_DOME_RADIUS_3D * skyDomeScaleForCamera(500)).toBeLessThan(500);
    // Even if a custom orthographic or perspective camera sets far < SKY_DOME_RADIUS_3D (including very small far = 5 or 10),
    // the scaled sky radius stays strictly inside the camera far plane so GPU depth clipping never punches a hole.
    for (const far of [300, 120, 40, 10, 5]) {
      const scaledRadius = SKY_DOME_RADIUS_3D * skyDomeScaleForCamera(far);
      expect(scaledRadius).toBeGreaterThan(0);
      expect(scaledRadius).toBeLessThan(far);
    }
  });
});
