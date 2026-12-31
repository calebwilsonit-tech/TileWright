import * as THREE from 'three';
import { defaultOptimization3D, type Optimization3D, type OptimizationPreset } from './types';

/**
 * Built-in 3D Optimization Engine for Tilewright 3D:
 * 1. Quality-preserving Mesh Simplifier / Poly-Reducer (decrease face count cleanly without leaving the engine!)
 * 2. One-click Optimization Presets (Ultra, Balanced, Performance, Potato)
 * 3. Conservative Screen-Space Software Occlusion Culler (skip rendering objects hidden behind solid walls)
 * 4. Triangle counting & LOD utilities
 */

export const OPTIMIZATION_PRESETS: Record<Exclude<OptimizationPreset, 'custom'>, Optimization3D> = {
  ultra: defaultOptimization3D({
    preset: 'ultra',
    lodEnabled: true,
    lodBias: 1.8,
    lodMediumDistance: 24,
    lodLowDistance: 50,
    maxDrawDistance: 160,
    frustumCulling: true,
    occlusionCulling: true,
    globalMeshQuality: 1.0,
    chunkSize: 8,
    shadowMapSize: 2048,
    pixelRatioCap: 2.0,
  }),
  balanced: defaultOptimization3D({
    preset: 'balanced',
    lodEnabled: true,
    lodBias: 1.0,
    lodMediumDistance: 14,
    lodLowDistance: 30,
    maxDrawDistance: 90,
    frustumCulling: true,
    occlusionCulling: true,
    globalMeshQuality: 1.0,
    chunkSize: 8,
    shadowMapSize: 1024,
    pixelRatioCap: 1.5,
  }),
  performance: defaultOptimization3D({
    preset: 'performance',
    lodEnabled: true,
    lodBias: 0.7,
    lodMediumDistance: 10,
    lodLowDistance: 22,
    maxDrawDistance: 65,
    frustumCulling: true,
    occlusionCulling: true,
    globalMeshQuality: 0.7,
    chunkSize: 6,
    shadowMapSize: 512,
    pixelRatioCap: 1.0,
  }),
  potato: defaultOptimization3D({
    preset: 'potato',
    lodEnabled: true,
    lodBias: 0.45,
    lodMediumDistance: 7,
    lodLowDistance: 15,
    maxDrawDistance: 42,
    frustumCulling: true,
    occlusionCulling: true,
    globalMeshQuality: 0.4,
    chunkSize: 6,
    shadowMapSize: 512,
    pixelRatioCap: 0.75,
  }),
};

/** Count rendered triangles in a BufferGeometry. */
export function countGeometryTriangles(geom: THREE.BufferGeometry): number {
  if (geom.index) return Math.floor(Math.min(geom.index.count, geom.drawRange.count) / 3); // (clothes leave out what they hide)
  const pos = geom.getAttribute('position');
  return pos ? Math.floor(pos.count / 3) : 0;
}

/** Count total triangles across a Three.js Object3D hierarchy (including InstancedMeshes). */
export function countObjectTriangles(obj: THREE.Object3D): number {
  let total = 0;
  obj.traverse((child) => {
    const m = child as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const base = countGeometryTriangles(m.geometry);
    if ((m as THREE.InstancedMesh).isInstancedMesh) {
      total += base * (m as THREE.InstancedMesh).count;
    } else {
      total += base;
    }
  });
  return total;
}

export interface SimplifyOptions {
  /** Keep sharp hard-surface edges by separating clusters whose normals differ strongly. Default true. */
  preserveCreases?: boolean;
  /** Keep UV chart boundaries separate so simplifying a textured mesh never smears UVs across atlas seams. Default true. */
  preserveUvSeams?: boolean;
  /** Maximum UV distance allowed between vertices merged into the same cluster. Default 0.08. */
  uvSeamThreshold?: number;
  /** Recompute flat-shaded normals for crisp stylized low-poly look. Default false. */
  flatNormals?: boolean;
}

/**
 * Quality-preserving Real-Time Mesh Simplifier (Normal- & UV-Seam-Aware Spatial Vertex Clustering).
 * Reduces face/triangle count to approximately `targetRatio` (0.08..1.0) while preserving
 * UV chart seams, smooth/hard normals, and overall 3D silhouette — fast enough to run live as you drag
 * the "Mesh Quality / Face Count" slider!
 */
export function simplifyGeometry(
  source: THREE.BufferGeometry,
  targetRatio: number,
  options: SimplifyOptions = {},
): THREE.BufferGeometry {
  const ratio = Math.max(0.06, Math.min(1, targetRatio));
  const origTris = countGeometryTriangles(source);
  if (ratio >= 0.98 || origTris <= 12) {
    return source.clone();
  }

  const posAttr = source.getAttribute('position');
  if (!posAttr || posAttr.count < 4) return source.clone();

  // Ensure normals exist for crease-preserving clustering
  const working = source.index ? source : source.clone();
  if (!working.getAttribute('normal')) working.computeVertexNormals();
  const normAttr = working.getAttribute('normal');
  const uvAttr = working.getAttribute('uv');
  const uv1Attr = working.getAttribute('uv1');
  const colorAttr = working.getAttribute('color');

  working.computeBoundingBox();
  const bbox = working.boundingBox!;
  const size = new THREE.Vector3();
  bbox.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 1e-4);

  // Target vertex grid resolution calibrated from surface-area scaling:
  // Triangles scale ~ O(N^2) with linear grid resolution on a 2D manifold surface!
  const linearScale = Math.sqrt(ratio);
  const approxSurfVerts = Math.max(6, Math.sqrt(origTris * 0.5));
  const gridRes = Math.max(2, Math.min(96, Math.round(approxSurfVerts * linearScale * 1.15)));
  const cellSize = maxDim / gridRes;
  const invCell = 1 / Math.max(1e-5, cellSize);
  const preserveCreases = options.preserveCreases !== false;
  const preserveUvSeams = options.preserveUvSeams !== false && Boolean(uvAttr);
  const uvSeamThreshold = Math.max(0.01, options.uvSeamThreshold ?? 0.08);

  const vertCount = posAttr.count;
  const clusterOf = new Int32Array(vertCount);
  const cellClusters = new Map<number, number[]>();

  // Accumulate weighted centroid + normal + UV per cluster
  const sumX: number[] = [];
  const sumY: number[] = [];
  const sumZ: number[] = [];
  const sumNX: number[] = [];
  const sumNY: number[] = [];
  const sumNZ: number[] = [];
  const sumU: number[] = [];
  const sumV: number[] = [];
  const anchorU: number[] = [];
  const anchorV: number[] = [];
  const sumU1: number[] = [];
  const sumV1: number[] = [];
  const colorItemSize = colorAttr ? (colorAttr.itemSize >= 4 ? 4 : 3) : 0;
  const sumR: number[] = [];
  const sumG: number[] = [];
  const sumB: number[] = [];
  const sumA: number[] = [];
  const counts: number[] = [];

  for (let i = 0; i < vertCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const gx = Math.floor((x - bbox.min.x) * invCell);
    const gy = Math.floor((y - bbox.min.y) * invCell);
    const gz = Math.floor((z - bbox.min.z) * invCell);

    let nBucket = 0;
    if (preserveCreases && normAttr) {
      // Quantize normal into 6 coarse octants/directions so sharp 90° edges stay crisp!
      const nx = normAttr.getX(i);
      const ny = normAttr.getY(i);
      const nz = normAttr.getZ(i);
      const ax = Math.abs(nx);
      const ay = Math.abs(ny);
      const az = Math.abs(nz);
      nBucket =
        ax >= ay && ax >= az ? (nx >= 0 ? 0 : 1) : ay >= ax && ay >= az ? (ny >= 0 ? 2 : 3) : nz >= 0 ? 4 : 5;
    }
    // Pack (gx, gy, gz, nBucket) into a 53-bit safe integer key (no per-vertex string allocation).
    const key = (((gx + 2048) * 4096 + (gy + 2048)) * 4096 + (gz + 2048)) * 8 + nBucket;

    const u = uvAttr ? uvAttr.getX(i) : 0;
    const v = uvAttr ? uvAttr.getY(i) : 0;
    let bucket = cellClusters.get(key);
    let cid: number | undefined;
    if (bucket) {
      if (!preserveUvSeams) {
        cid = bucket[0];
      } else {
        for (const candidate of bucket) {
          if (Math.abs(u - anchorU[candidate]!) <= uvSeamThreshold && Math.abs(v - anchorV[candidate]!) <= uvSeamThreshold) {
            cid = candidate;
            break;
          }
        }
      }
    } else {
      bucket = [];
      cellClusters.set(key, bucket);
    }

    if (cid === undefined) {
      cid = sumX.length;
      bucket.push(cid);
      sumX.push(0);
      sumY.push(0);
      sumZ.push(0);
      sumNX.push(0);
      sumNY.push(0);
      sumNZ.push(0);
      sumU.push(0);
      sumV.push(0);
      anchorU.push(u);
      anchorV.push(v);
      sumU1.push(0);
      sumV1.push(0);
      sumR.push(0);
      sumG.push(0);
      sumB.push(0);
      if (colorItemSize === 4) sumA.push(0);
      counts.push(0);
    }

    clusterOf[i] = cid;
    sumX[cid]! += x;
    sumY[cid]! += y;
    sumZ[cid]! += z;
    if (normAttr) {
      sumNX[cid]! += normAttr.getX(i);
      sumNY[cid]! += normAttr.getY(i);
      sumNZ[cid]! += normAttr.getZ(i);
    }
    if (uvAttr) {
      sumU[cid]! += u;
      sumV[cid]! += v;
    }
    if (uv1Attr) {
      sumU1[cid]! += uv1Attr.getX(i);
      sumV1[cid]! += uv1Attr.getY(i);
    }
    if (colorAttr) {
      sumR[cid]! += colorAttr.getX(i);
      sumG[cid]! += colorAttr.getY(i);
      sumB[cid]! += colorAttr.getZ(i);
      if (colorItemSize === 4) sumA[cid]! += colorAttr.getW(i);
    }
    counts[cid]! += 1;
  }

  // Rebuild non-degenerate triangles using cluster indices
  const newIndices: number[] = [];
  const seenTri = new Set<string>();
  const idx = working.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(vertCount / 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const c0 = clusterOf[i0]!;
    const c1 = clusterOf[i1]!;
    const c2 = clusterOf[i2]!;
    // Collapse degenerate triangles whose corners merged into the same cluster
    if (c0 === c1 || c1 === c2 || c2 === c0) continue;
    // Deduplicate overlapping triangles
    const minC = Math.min(c0, c1, c2);
    const maxC = Math.max(c0, c1, c2);
    const midC = c0 + c1 + c2 - minC - maxC;
    const triKey = `${minC}_${midC}_${maxC}`;
    if (seenTri.has(triKey)) continue;
    seenTri.add(triKey);
    newIndices.push(c0, c1, c2);
  }

  if (newIndices.length < 3) {
    return source.clone();
  }

  // Compact used clusters into final BufferGeometry
  const clusterCount = sumX.length;
  const outPos = new Float32Array(clusterCount * 3);
  const outNorm = new Float32Array(clusterCount * 3);
  const outUv = uvAttr ? new Float32Array(clusterCount * 2) : null;
  const outUv1 = uv1Attr ? new Float32Array(clusterCount * 2) : null;
  const outColor = colorAttr ? new Float32Array(clusterCount * colorItemSize) : null;

  for (let c = 0; c < clusterCount; c++) {
    const n = Math.max(1, counts[c]!);
    outPos[c * 3] = sumX[c]! / n;
    outPos[c * 3 + 1] = sumY[c]! / n;
    outPos[c * 3 + 2] = sumZ[c]! / n;

    const nx = sumNX[c]!;
    const ny = sumNY[c]!;
    const nz = sumNZ[c]!;
    const nl = Math.hypot(nx, ny, nz) || 1;
    outNorm[c * 3] = nx / nl;
    outNorm[c * 3 + 1] = ny / nl;
    outNorm[c * 3 + 2] = nz / nl;

    if (outUv) {
      outUv[c * 2] = sumU[c]! / n;
      outUv[c * 2 + 1] = sumV[c]! / n;
    }
    if (outUv1) {
      outUv1[c * 2] = sumU1[c]! / n;
      outUv1[c * 2 + 1] = sumV1[c]! / n;
    }
    if (outColor) {
      outColor[c * colorItemSize] = sumR[c]! / n;
      outColor[c * colorItemSize + 1] = sumG[c]! / n;
      outColor[c * colorItemSize + 2] = sumB[c]! / n;
      if (colorItemSize === 4) outColor[c * colorItemSize + 3] = sumA[c]! / n;
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  if (outUv) out.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  if (outUv1) out.setAttribute('uv1', new THREE.BufferAttribute(outUv1, 2));
  if (outColor) out.setAttribute('color', new THREE.BufferAttribute(outColor, colorItemSize));
  out.setIndex(newIndices);
  if (options.flatNormals) {
    const nonIdx = out.toNonIndexed();
    nonIdx.computeVertexNormals();
    out.dispose();
    nonIdx.computeBoundingBox();
    nonIdx.computeBoundingSphere();
    return nonIdx;
  }
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Clone an imported Object3D / GLTF hierarchy and simplify every static mesh inside it to `targetRatio`.
 * SkinnedMeshes (rigged characters) preserve their skinWeight/skinIndex attributes cleanly untouched.
 */
export function simplifyObject3D(
  source: THREE.Object3D,
  targetRatio: number,
  options?: SimplifyOptions,
): { group: THREE.Group; originalTris: number; simplifiedTris: number } {
  const clone = source.clone(true);
  const group = new THREE.Group();
  group.add(clone);
  let originalTris = 0;
  let simplifiedTris = 0;

  clone.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const orig = countGeometryTriangles(mesh.geometry);
    originalTris += orig;
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
      simplifiedTris += orig;
      return;
    }
    if (targetRatio < 0.98 && orig > 16) {
      mesh.geometry = simplifyGeometry(mesh.geometry, targetRatio, options);
    }
    simplifiedTris += countGeometryTriangles(mesh.geometry);
  });

  return { group, originalTris, simplifiedTris };
}

// ---------- Conservative Screen-Space Software Occlusion Culling ----------

interface ProjectedRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

const _corners = Array.from({ length: 8 }, () => new THREE.Vector3());

/**
 * Lightweight Conservative Screen-Space Occlusion Culler.
 * Collects large opaque occluders (solid buildings, walls, tall blocks) and projects their
 * conservative inner NDC coverage rectangle. Any entity whose entire projected screen footprint
 * falls strictly behind a closer opaque occluder is skipped completely!
 */
export class SoftwareOcclusionCuller {
  private readonly occluders: ProjectedRect[] = [];
  private readonly viewProj = new THREE.Matrix4();

  beginFrame(camera: THREE.Camera): void {
    this.occluders.length = 0;
    camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  }

  /** Register a large opaque axis-aligned world Box3 as an occluder. */
  addOccluderBox(box: THREE.Box3): void {
    const proj = this.projectBox(box, true);
    if (!proj) return;
    // Only bother storing occluders that cover a meaningful portion of the screen
    const area = (proj.maxX - proj.minX) * (proj.maxY - proj.minY);
    if (area < 0.03) return;
    this.occluders.push(proj);
  }

  /** Returns true if the world Box3 is completely hidden behind one of the closer registered occluders. */
  isOccluded(box: THREE.Box3): boolean {
    if (this.occluders.length === 0) return false;
    const proj = this.projectBox(box, false);
    if (!proj) return false;
    for (const occ of this.occluders) {
      if (
        proj.minZ > occ.maxZ + 0.002 &&
        proj.minX >= occ.minX &&
        proj.maxX <= occ.maxX &&
        proj.minY >= occ.minY &&
        proj.maxY <= occ.maxY
      ) {
        return true;
      }
    }
    return false;
  }

  private projectBox(box: THREE.Box3, shrinkConservative: boolean): ProjectedRect | null {
    const { min, max } = box;
    _corners[0]!.set(min.x, min.y, min.z);
    _corners[1]!.set(min.x, min.y, max.z);
    _corners[2]!.set(min.x, max.y, min.z);
    _corners[3]!.set(min.x, max.y, max.z);
    _corners[4]!.set(max.x, min.y, min.z);
    _corners[5]!.set(max.x, min.y, max.z);
    _corners[6]!.set(max.x, max.y, min.z);
    _corners[7]!.set(max.x, max.y, max.z);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const c of _corners) {
      c.applyMatrix4(this.viewProj);
      // If any corner is behind the near plane (z < -1 or > 1), skip conservative occlusion test
      if (c.z < -1 || c.z > 1) return null;
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
      if (c.z < minZ) minZ = c.z;
      if (c.z > maxZ) maxZ = c.z;
    }

    if (shrinkConservative) {
      // Shrink occluder footprint by 15% inward so tilted boxes never falsely cull peeking edges!
      const dx = (maxX - minX) * 0.15;
      const dy = (maxY - minY) * 0.15;
      minX += dx;
      maxX -= dx;
      minY += dy;
      maxY -= dy;
      if (minX >= maxX || minY >= maxY) return null;
    }

    return { minX, maxX, minY, maxY, minZ, maxZ };
  }
}
