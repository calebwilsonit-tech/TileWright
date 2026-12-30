import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  OPTIMIZATION_PRESETS,
  SoftwareOcclusionCuller,
  countGeometryTriangles,
  simplifyGeometry,
  simplifyObject3D,
} from './optimize';
import { Optimization3DSchema } from './types';

describe('3D Mesh Simplifier (Face Reduction)', () => {
  it('reduces triangle count significantly on high-poly spheres while preserving bounds and valid normals', () => {
    const highPoly = new THREE.SphereGeometry(2, 32, 24);
    const origTris = countGeometryTriangles(highPoly);
    expect(origTris).toBeGreaterThan(1000);

    const medium = simplifyGeometry(highPoly, 0.4);
    const low = simplifyGeometry(highPoly, 0.15);

    const medTris = countGeometryTriangles(medium);
    const lowTris = countGeometryTriangles(low);

    expect(medTris).toBeLessThan(origTris);
    expect(lowTris).toBeLessThan(medTris);
    expect(lowTris).toBeGreaterThan(12);

    // Silhouette / bounding box preserved closely
    highPoly.computeBoundingBox();
    medium.computeBoundingBox();
    expect(medium.boundingBox!.max.x).toBeGreaterThan(1.5);
    expect(medium.boundingBox!.min.x).toBeLessThan(-1.5);

    // Normals & UVs exist and are finite
    const norm = medium.getAttribute('normal');
    expect(norm).toBeDefined();
    expect(Number.isFinite(norm.getX(0))).toBe(true);
    expect(medium.getAttribute('uv')).toBeDefined();

    highPoly.dispose();
    medium.dispose();
    low.dispose();
  });

  it('simplifies multi-mesh 3D hierarchies cleanly via simplifyObject3D', () => {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    group.add(new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.4, 20, 40), mat));
    group.add(new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 2, 32), mat));

    const res = simplifyObject3D(group, 0.25);
    expect(res.originalTris).toBeGreaterThan(1200);
    expect(res.simplifiedTris).toBeLessThan(res.originalTris * 0.65);
    expect(res.simplifiedTris).toBeGreaterThan(40);
  });

  it('preserves UV atlas seams without smearing UVs across separate charts', () => {
    // Build a dense 2-chart strip sharing the same 3D seam at x = 0:
    // left island uses u in [0.02, 0.12], right island uses u in [0.88, 0.98].
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const rows = 8;
    const cols = 4;
    const addIsland = (xStart: number, xEnd: number, uStart: number, uEnd: number): void => {
      const base = positions.length / 3;
      for (let r = 0; r <= rows; r++) {
        for (let c = 0; c <= cols; c++) {
          const tx = c / cols;
          const tz = r / rows;
          positions.push(xStart + (xEnd - xStart) * tx, 0, tz * 2);
          uvs.push(uStart + (uEnd - uStart) * tx, tz);
        }
      }
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const a = base + r * (cols + 1) + c;
          const b = a + 1;
          const d = a + (cols + 1);
          const e = d + 1;
          indices.push(a, d, b, b, d, e);
        }
      }
    };
    addIsland(-1, 0, 0.02, 0.12);
    addIsland(0, 1, 0.88, 0.98);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);

    const simplified = simplifyGeometry(geom, 0.35);
    const outUv = simplified.getAttribute('uv');
    expect(outUv).toBeDefined();
    // Every vertex must stay in either the left island (<= 0.15) or right island (>= 0.85) — never averaged to ~0.5!
    for (let i = 0; i < outUv.count; i++) {
      const u = outUv.getX(i);
      expect(u <= 0.15 || u >= 0.85, `smeared UV u=${u} at vertex ${i}`).toBe(true);
    }
    geom.dispose();
    simplified.dispose();
  });
});

describe('SoftwareOcclusionCuller (Hidden behind walls)', () => {
  it('culls objects completely behind a large closer opaque wall and keeps visible ones', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    cam.position.set(0, 2, 10);
    cam.lookAt(0, 2, 0);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();

    const culler = new SoftwareOcclusionCuller();
    culler.beginFrame(cam);

    // Big opaque wall at z = 4 spanning x=[-6..6], y=[0..6]
    const wallBox = new THREE.Box3(new THREE.Vector3(-6, 0, 3.5), new THREE.Vector3(6, 6, 4.5));
    culler.addOccluderBox(wallBox);

    // Small crate tucked right behind the center of the wall at z = -2
    const hiddenCrate = new THREE.Box3(new THREE.Vector3(-0.5, 1.5, -2.5), new THREE.Vector3(0.5, 2.5, -1.5));
    expect(culler.isOccluded(hiddenCrate)).toBe(true);

    // Crate IN FRONT of the wall at z = 6 -> must NOT be culled!
    const frontCrate = new THREE.Box3(new THREE.Vector3(-0.5, 1.5, 5.5), new THREE.Vector3(0.5, 2.5, 6.5));
    expect(culler.isOccluded(frontCrate)).toBe(false);

    // Tall spire sticking out WAY above the wall -> must NOT be culled!
    const tallSpire = new THREE.Box3(new THREE.Vector3(-0.5, 1.5, -2.5), new THREE.Vector3(0.5, 12, -1.5));
    expect(culler.isOccluded(tallSpire)).toBe(false);
  });
});

describe('Optimization3D Presets', () => {
  it('validates all four presets with progressively tighter distances', () => {
    for (const preset of Object.values(OPTIMIZATION_PRESETS)) {
      const parsed = Optimization3DSchema.parse(preset);
      expect(parsed.frustumCulling).toBe(true);
      expect(parsed.lodEnabled).toBe(true);
    }
    expect(OPTIMIZATION_PRESETS.ultra.lodLowDistance).toBeGreaterThan(OPTIMIZATION_PRESETS.balanced.lodLowDistance);
    expect(OPTIMIZATION_PRESETS.balanced.lodLowDistance).toBeGreaterThan(OPTIMIZATION_PRESETS.performance.lodLowDistance);
    expect(OPTIMIZATION_PRESETS.performance.lodLowDistance).toBeGreaterThan(OPTIMIZATION_PRESETS.potato.lodLowDistance);
  });
});
