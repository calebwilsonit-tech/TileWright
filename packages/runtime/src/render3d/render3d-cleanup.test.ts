import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GltfHumanoidAdapter, disposeObject3D } from './humanoid-rig';
import { simplifyGeometry } from './optimize';
import { sampleWorldGroundY } from './physics3d';
import { C3D, defaultTerrain3D, makeParticles3D } from './types';
import { Renderer3D } from './renderer3d';
import { World } from '../scene/world';

describe('disposeObject3D and GltfHumanoidAdapter.dispose', () => {
  it('disposes shared geometry, materials, textures (including ShaderMaterial uniforms), and skeletons once each', () => {
    const root = new THREE.Group();
    const sharedGeom = new THREE.BoxGeometry(1, 1, 1);
    const vCount = sharedGeom.getAttribute('position').count;
    sharedGeom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(vCount * 4), 4));
    const weights = new Float32Array(vCount * 4);
    for (let i = 0; i < vCount; i++) weights[i * 4] = 1;
    sharedGeom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));

    const sharedTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const uniformTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const matA = new THREE.MeshStandardMaterial({ map: sharedTex, roughnessMap: sharedTex });
    const matB = new THREE.ShaderMaterial({ uniforms: { uTex: { value: uniformTex }, uShared: { value: sharedTex } } });
    const bone = new THREE.Bone();
    const sharedSkeleton = new THREE.Skeleton([bone]);

    const meshA = new THREE.SkinnedMesh(sharedGeom, [matA, matB]);
    const meshB = new THREE.SkinnedMesh(sharedGeom, matA);
    meshA.add(bone);
    meshA.bind(sharedSkeleton);
    meshB.bind(sharedSkeleton);
    root.add(meshA, meshB);

    const geomSpy = vi.spyOn(sharedGeom, 'dispose');
    const matASpy = vi.spyOn(matA, 'dispose');
    const matBSpy = vi.spyOn(matB, 'dispose');
    const sharedTexSpy = vi.spyOn(sharedTex, 'dispose');
    const uniformTexSpy = vi.spyOn(uniformTex, 'dispose');
    const skelSpy = vi.spyOn(sharedSkeleton, 'dispose');

    const adapter = new GltfHumanoidAdapter(root);
    adapter.dispose();

    expect(geomSpy).toHaveBeenCalledTimes(1);
    expect(matASpy).toHaveBeenCalledTimes(1);
    expect(matBSpy).toHaveBeenCalledTimes(1);
    expect(sharedTexSpy).toHaveBeenCalledTimes(1);
    expect(uniformTexSpy).toHaveBeenCalledTimes(1);
    expect(skelSpy).toHaveBeenCalledTimes(1);
  });

  it('disposeObject3D handles standalone non-mesh primitives without adapter initialization', () => {
    const lineGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0)]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff });
    const line = new THREE.Line(lineGeom, lineMat);
    const gSpy = vi.spyOn(lineGeom, 'dispose');
    const mSpy = vi.spyOn(lineMat, 'dispose');

    disposeObject3D(line);
    expect(gSpy).toHaveBeenCalledTimes(1);
    expect(mSpy).toHaveBeenCalledTimes(1);
  });
});

describe('simplifyGeometry vertex color preservation', () => {
  it('reduces triangles and preserves 4-component RGBA vertex colors across vertices and flatNormals', () => {
    const sphere = new THREE.SphereGeometry(1, 16, 12);
    const pos = sphere.getAttribute('position');
    const rgba = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const t = (pos.getY(i) + 1) * 0.5;
      rgba[i * 4] = 0.2 + 0.6 * t;
      rgba[i * 4 + 1] = 0.4;
      rgba[i * 4 + 2] = 0.8 - 0.5 * t;
      rgba[i * 4 + 3] = 0.25 + 0.5 * t;
    }
    sphere.setAttribute('color', new THREE.BufferAttribute(rgba, 4));

    const simplified = simplifyGeometry(sphere, 0.35);
    expect(simplified.index!.count).toBeLessThan(sphere.index!.count);
    const outColor = simplified.getAttribute('color');
    expect(outColor.itemSize).toBe(4);
    for (const idx of [0, 1, outColor.count - 1]) {
      expect(outColor.getW(idx)).toBeGreaterThanOrEqual(0.24);
      expect(outColor.getW(idx)).toBeLessThanOrEqual(0.76);
    }

    const flat = simplifyGeometry(sphere, 0.35, { flatNormals: true });
    expect(flat.getAttribute('color').itemSize).toBe(4);

    sphere.dispose();
    simplified.dispose();
    flat.dispose();
  });

  it('keeps 3-component RGB vertex colors as itemSize 3', () => {
    const sphere = new THREE.SphereGeometry(1, 16, 12);
    const count = sphere.getAttribute('position').count;
    const rgb = new Float32Array(count * 3).fill(0.6);
    sphere.setAttribute('color', new THREE.BufferAttribute(rgb, 3));

    const simplified = simplifyGeometry(sphere, 0.35);
    expect(simplified.index!.count).toBeLessThan(sphere.index!.count);
    expect(simplified.getAttribute('color').itemSize).toBe(3);

    sphere.dispose();
    simplified.dispose();
  });
});

describe('sampleWorldGroundY negative-height valleys', () => {
  it('returns negative terrain height when floorY is -Infinity instead of clamping to 0', () => {
    const terrain = defaultTerrain3D({
      enabled: true,
      width: 10,
      depth: 10,
      segments: 8,
      offsetX: 0,
      offsetZ: 0,
      baseY: 0,
      heightScale: 1,
      heights: new Array(81).fill(-2.5),
    });
    const y = sampleWorldGroundY(0, 0, null, terrain, -Infinity);
    expect(y).toBeCloseTo(-2.5, 3);
    expect(sampleWorldGroundY(999, 999, null, terrain, -Infinity)).toBe(-Infinity);
  });
});

it('keeps short-lived particles alive after a delayed render and covers the same time as frequent renders', () => {
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
  const renderer: Renderer3D = Object.create(Renderer3D.prototype);
  const entity = new World().spawn({ components: { [C3D.Particles3D]: makeParticles3D({ rate: 60, lifetime: 0.06, soft: false }) } });
  /** The heights of the particles in the air (a dead slot is parked far below). */
  const particleHeights = (steps: number, dt: number) => {
    const node = { group: new THREE.Group() } as Parameters<Renderer3D['syncEntityParticles']>[1];
    for (let i = 0; i < steps; i++) renderer['syncEntityParticles'](entity, node, dt);
    const pool = node.particles!;
    const position = pool.points.geometry.getAttribute('position');
    const heights = Array.from({ length: position.count }, (_, i) => position.getY(i)).filter((y) => y > -9000).sort((a, b) => a - b);
    expect(pool.points.visible).toBe(true);
    expect(heights).toHaveLength(pool.aliveCount);
    pool.dispose();
    return heights;
  };
  try {
    const often = particleHeights(60, 1 / 60);
    expect(often.length).toBeGreaterThan(0);
    // one late draw after a second, and after ten minutes in a hidden window
    for (const late of [particleHeights(1, 1), particleHeights(1, 600)]) {
      expect(late).toHaveLength(often.length);
      late.forEach((y, i) => expect(y).toBeCloseTo(often[i]!, 5));
    }
  } finally {
    random.mockRestore();
  }
});
