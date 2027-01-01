import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { compositeFrame, type SpriteData } from '../sprites';
import type { HumanoidBodyBoneName, HumanoidBoneName, HumanoidPoseData, HumanoidPoseTarget } from './humanoid-rig';
import { makeMaterial3D, makeSpriteRig3D, type Material3D, type SpriteRig3DConfig } from './types';

export interface RgbaImage2D {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export const SPRITE_RIG_3D_TIPS: readonly string[] = [
  'Draw your character facing forward (front view) with arms & legs slightly apart (A-pose or T-pose) so the auto-skinner separates arms from torso cleanly.',
  'Use a transparent background (no filled backdrop rectangle) so only your character inflates into 3D.',
  'Turn on "Chibi Proportions" for cute / big-headed characters, or turn it off for tall / heroic characters.',
  'Use "Smooth Inflated" for rounded Monster-Mash / vinyl toy 3D, or "Voxel 3D" for chunky retro pixel-art depth.',
  'Optional: draw a separate back-facing sprite in Sprite Studio and pick it as "Back View" so the back of your character has unique details.',
  'Once generated, your 2D character automatically works with live AI Webcam Mocap, 3D Animator clips (Aim Gun, Walk, Wave), Bone Sockets (hold 3D weapons!), and 1-click Export to .GLB!',
];

const BONE_ORDER: readonly HumanoidBodyBoneName[] = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
];

const BONE_PARENTS: Partial<Record<HumanoidBodyBoneName, HumanoidBodyBoneName>> = {
  spine: 'hips',
  chest: 'spine',
  neck: 'chest',
  head: 'neck',
  leftUpperArm: 'chest',
  leftLowerArm: 'leftUpperArm',
  leftHand: 'leftLowerArm',
  rightUpperArm: 'chest',
  rightLowerArm: 'rightUpperArm',
  rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips',
  leftLowerLeg: 'leftUpperLeg',
  leftFoot: 'leftLowerLeg',
  rightUpperLeg: 'hips',
  rightLowerLeg: 'rightUpperLeg',
  rightFoot: 'rightLowerLeg',
};

/** Built-in friendly pixel-art A-pose hero used when no Sprite Studio asset has been picked yet! */
export function makeDemoSpriteRigImage(): RgbaImage2D {
  const w = 24;
  const h = 32;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const put = (x: number, y: number, r: number, g: number, b: number, a = 255): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = a;
  };
  const rect = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number): void => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(x, y, r, g, b);
  };

  // Hair & rounded head
  rect(8, 2, 15, 5, 45, 34, 62);
  rect(7, 4, 16, 11, 245, 206, 174);
  rect(7, 3, 16, 5, 56, 40, 82);
  // Eyes & smile
  put(9, 7, 20, 28, 48);
  put(10, 7, 56, 189, 248);
  put(13, 7, 56, 189, 248);
  put(14, 7, 20, 28, 48);
  rect(10, 10, 13, 10, 198, 96, 104);
  // Neck
  rect(10, 12, 13, 12, 232, 185, 150);
  // Torso jacket + glowing core accent
  rect(8, 13, 15, 20, 37, 99, 235);
  rect(10, 14, 13, 19, 56, 189, 248);
  rect(8, 19, 15, 20, 30, 41, 59); // belt
  // Left & Right arms angled slightly out (clean A-pose!)
  rect(4, 13, 7, 16, 37, 99, 235);
  rect(3, 16, 5, 20, 245, 206, 174);
  rect(16, 13, 19, 16, 37, 99, 235);
  rect(18, 16, 20, 20, 245, 206, 174);
  // Left & Right legs clearly separated
  rect(8, 21, 10, 28, 30, 41, 59);
  rect(13, 21, 15, 28, 30, 41, 59);
  // Boots
  rect(7, 29, 10, 30, 249, 115, 22);
  rect(13, 29, 16, 30, 249, 115, 22);

  return { width: w, height: h, rgba };
}

/** Convert a Sprite Studio SpriteData asset into an RgbaImage2D. */
export function spriteDataToRgba(sprite: SpriteData, frame = 0): RgbaImage2D {
  return {
    width: sprite.width,
    height: sprite.height,
    rgba: compositeFrame(sprite, Math.max(0, Math.min(sprite.frames.length - 1, frame))),
  };
}

function makeTextureFromRgba(img: RgbaImage2D, pixelArt: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(img.rgba.buffer, img.rgba.byteOffset, img.rgba.byteLength), img.width, img.height, THREE.RGBAFormat);
  tex.flipY = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = pixelArt ? THREE.NearestFilter : THREE.LinearMipmapLinearFilter;
  tex.magFilter = pixelArt ? THREE.NearestFilter : THREE.LinearFilter;
  tex.generateMipmaps = !pixelArt;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Compute a 2-pass approximate Euclidean Distance Transform (distance in grid cells to nearest transparent pixel). */
function computeDistanceField(mask: Uint8Array, gw: number, gh: number): Float32Array {
  const INF = 1e6;
  const d = new Float32Array(gw * gh);
  for (let i = 0; i < mask.length; i++) d[i] = mask[i] ? INF : 0;

  // Forward pass
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      const i = y * gw + x;
      if (!mask[i]) continue;
      let v = d[i]!;
      const l = d[i - 1]! + 1;
      const u = d[i - gw]! + 1;
      const ul = d[i - gw - 1]! + 1.4142;
      const ur = d[i - gw + 1]! + 1.4142;
      if (l < v) v = l;
      if (u < v) v = u;
      if (ul < v) v = ul;
      if (ur < v) v = ur;
      d[i] = v;
    }
  }
  // Backward pass
  for (let y = gh - 2; y >= 1; y--) {
    for (let x = gw - 2; x >= 1; x--) {
      const i = y * gw + x;
      if (!mask[i]) continue;
      let v = d[i]!;
      const r = d[i + 1]! + 1;
      const b = d[i + gw]! + 1;
      const bl = d[i + gw - 1]! + 1.4142;
      const br = d[i + gw + 1]! + 1.4142;
      if (r < v) v = r;
      if (b < v) v = b;
      if (bl < v) v = bl;
      if (br < v) v = br;
      d[i] = v;
    }
  }

  // Smooth the distance field inside the mask so inflated meshes look sculpted and organic!
  const tmp = new Float32Array(d.length);
  for (let pass = 0; pass < 2; pass++) {
    tmp.set(d);
    for (let y = 1; y < gh - 1; y++) {
      for (let x = 1; x < gw - 1; x++) {
        const i = y * gw + x;
        if (!mask[i]) continue;
        const sum =
          tmp[i]! * 4 +
          tmp[i - 1]! +
          tmp[i + 1]! +
          tmp[i - gw]! +
          tmp[i + gw]! +
          (tmp[i - gw - 1]! + tmp[i - gw + 1]! + tmp[i + gw - 1]! + tmp[i + gw + 1]!) * 0.5;
        d[i] = sum / 10;
      }
    }
  }
  return d;
}

interface SilhouetteMetrics {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  neckNormY: number;
  hipNormY: number;
  torsoHalfW: number;
  armReachHalfW: number;
}

/** Analyze opaque silhouette rows to detect head/neck pinch, hip/crotch split, and torso/arm width! */
function analyzeSilhouette(mask: Uint8Array, gw: number, gh: number, chibiMode: boolean): SilhouetteMetrics {
  let minX = gw;
  let maxX = 0;
  let minY = gh;
  let maxY = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (mask[y * gw + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (minX > maxX || minY > maxY) {
    return { minX: 1, maxX: gw - 2, minY: 1, maxY: gh - 2, neckNormY: 0.72, hipNormY: 0.44, torsoHalfW: 0.16, armReachHalfW: 0.42 };
  }

  const spanH = Math.max(1, maxY - minY);
  const spanW = Math.max(1, maxX - minX);

  // Scan rows from bottom (normY = 0) to top (normY = 1)
  // Remember image y=minY is TOP (normY = 1), y=maxY is BOTTOM (normY = 0)!
  const rowWidth = (normY: number): { width: number; gaps: number } => {
    const iy = Math.max(minY, Math.min(maxY, Math.round(maxY - normY * spanH)));
    let cnt = 0;
    let inRun = false;
    let runs = 0;
    for (let x = minX; x <= maxX; x++) {
      const solid = mask[iy * gw + x] === 1;
      if (solid) {
        cnt++;
        if (!inRun) {
          inRun = true;
          runs++;
        }
      } else {
        inRun = false;
      }
    }
    const gaps = Math.max(0, runs - 1);
    return { width: cnt / spanW, gaps };
  };

  // Find neck pinch in upper region (0.50..0.82 for chibi, 0.65..0.86 for heroic)
  let neckNormY = chibiMode ? 0.6 : 0.76;
  let bestNeckW = 999;
  const nLo = chibiMode ? 0.46 : 0.64;
  const nHi = chibiMode ? 0.72 : 0.86;
  for (let ny = nLo; ny <= nHi; ny += 0.03) {
    const rw = rowWidth(ny);
    if (rw.width > 0.05 && rw.width < bestNeckW) {
      bestNeckW = rw.width;
      neckNormY = ny;
    }
  }

  // Find hip/crotch split where legs separate (highest row in 0.18..0.52 that has >= 2 opaque horizontal runs)
  let hipNormY = chibiMode ? 0.32 : 0.46;
  for (let ny = 0.52; ny >= 0.16; ny -= 0.025) {
    if (rowWidth(ny).gaps >= 1) {
      hipNormY = Math.min(neckNormY - 0.18, ny + 0.05);
      break;
    }
  }

  const chestNormY = hipNormY + (neckNormY - hipNormY) * 0.65;
  const chestSpan = rowWidth(chestNormY).width;
  const torsoHalfW = Math.max(0.14, Math.min(0.26, chestSpan * 0.28));
  const armReachHalfW = Math.max(torsoHalfW + 0.12, Math.min(0.49, chestSpan * 0.48));

  return { minX, maxX, minY, maxY, neckNormY, hipNormY, torsoHalfW, armReachHalfW };
}

/** Distance from 3D point P to line segment A-B (used for smooth bone skin weighting). */
function pointToSegmentDist(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const vz = bz - az;
  const l2 = vx * vx + vy * vy + vz * vz;
  if (l2 < 1e-6) return Math.hypot(px - ax, py - ay, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy + (pz - az) * vz) / l2));
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t), pz - (az + vz * t));
}

const _q = new THREE.Quaternion();
const _restQ = new THREE.Quaternion();

/**
 * A 3D SkinnedMesh Avatar automatically generated from ANY 2D Sprite Studio sprite or transparent PNG!
 * Implements `HumanoidPoseTarget`, so it works out of the box with live AI Webcam Face & Body Mocap,
 * 3D Animator keyframes, crossfading state machines, IK, and runtime Bone Sockets!
 */
export class InflatedSpriteAvatar implements HumanoidPoseTarget {
  readonly root = new THREE.Group();
  readonly skinnedMesh: THREE.SkinnedMesh | THREE.Mesh;
  readonly skeleton?: THREE.Skeleton;
  private readonly boneMap = new Map<HumanoidBoneName, THREE.Bone>();
  private readonly restQuats = new Map<HumanoidBoneName, THREE.Quaternion>();
  private readonly restHipsPos = new THREE.Vector3();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  constructor(
    frontImg: RgbaImage2D,
    cfgPartial?: Partial<SpriteRig3DConfig>,
    opts?: { backImg?: RgbaImage2D; material?: Partial<Material3D> },
  ) {
    const cfg = makeSpriteRig3D(cfgPartial);
    this.root.name = `SpriteRig3D_${cfg.spriteAsset || 'demo'}`;

    const res = Math.max(18, Math.min(64, Math.round(cfg.resolution || 40)));
    const aspect = frontImg.width / Math.max(1, frontImg.height);
    const innerH = aspect >= 1 ? Math.max(12, Math.round(res / aspect)) : res;
    const innerW = aspect >= 1 ? res : Math.max(12, Math.round(res * aspect));
    const gw = innerW + 2; // 1px transparent border around all sides
    const gh = innerH + 2;

    // 1. Sample opacity mask onto grid
    const mask = new Uint8Array(gw * gh);
    for (let gy = 0; gy < innerH; gy++) {
      const sy = Math.min(frontImg.height - 1, Math.floor(((gy + 0.5) / innerH) * frontImg.height));
      for (let gx = 0; gx < innerW; gx++) {
        const sx = Math.min(frontImg.width - 1, Math.floor(((gx + 0.5) / innerW) * frontImg.width));
        const a = frontImg.rgba[(sy * frontImg.width + sx) * 4 + 3] ?? 0;
        if (a > 96) mask[(gy + 1) * gw + (gx + 1)] = 1;
      }
    }

    const metrics = analyzeSilhouette(mask, gw, gh, cfg.chibiMode);
    const dist = computeDistanceField(mask, gw, gh);
    let maxDist = 0.001;
    for (let i = 0; i < dist.length; i++) if (dist[i]! > maxDist) maxDist = dist[i]!;

    const targetH = Math.max(0.3, cfg.height || 1.72);
    const spanY = Math.max(1, metrics.maxY - metrics.minY);
    const spanX = Math.max(1, metrics.maxX - metrics.minX);
    const scale = targetH / spanY;
    const worldW = spanX * scale;
    const cx = (metrics.minX + metrics.maxX) * 0.5;
    const maxDepth = Math.max(0.03, Math.min(worldW * 0.34, targetH * 0.19) * Math.max(0.1, Math.min(1.5, cfg.puffiness)));

    // Height profile at vertex (gx, gy)
    const sampleZ = (gx: number, gy: number): number => {
      if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) return 0;
      const d = dist[gy * gw + gx]!;
      if (d <= 0.001) return 0;
      if (cfg.style === 'voxel') return maxDepth * 0.58;
      const nd = Math.max(0, Math.min(1, d / maxDist));
      // Smooth elliptic bulge (Monster Mash cross-section!)
      return maxDepth * Math.sqrt(Math.max(0, 1 - (1 - nd) * (1 - nd)));
    };

    // 2. Build Watertight 3D BufferGeometry (Front surface + Back surface + Sealed Silhouette Rim!)
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const frontVert = new Int32Array(gw * gh).fill(-1);
    const backVert = new Int32Array(gw * gh).fill(-1);

    const addVert = (gx: number, gy: number, z: number, mirrorU: boolean): number => {
      const wx = (gx - cx) * scale;
      const wy = (metrics.maxY - gy) * scale; // feet sit cleanly at y = 0!
      const uRaw = Math.max(0, Math.min(1, (gx - 0.5) / innerW));
      const vRaw = Math.max(0, Math.min(1, 1 - (gy - 0.5) / innerH));
      const idx = positions.length / 3;
      positions.push(wx, wy, z);
      uvs.push(mirrorU ? 1 - uRaw : uRaw, vRaw);
      return idx;
    };

    // Create front and back vertices for every vertex touched by an opaque cell
    const cellOpaque = (x: number, y: number): boolean =>
      x >= 0 && y >= 0 && x < gw && y < gh && mask[y * gw + x] === 1;

    const getFront = (x: number, y: number): number => {
      const k = y * gw + x;
      if (frontVert[k]! >= 0) return frontVert[k]!;
      const z = sampleZ(x, y);
      const id = addVert(x, y, z, false);
      frontVert[k] = id;
      return id;
    };

    const getBack = (x: number, y: number): number => {
      const k = y * gw + x;
      if (backVert[k]! >= 0) return backVert[k]!;
      const z = -sampleZ(x, y);
      const id = addVert(x, y, z, Boolean(opts?.backImg));
      backVert[k] = id;
      return id;
    };

    // Front & back quads for every opaque grid cell (and border bridging quads)
    for (let y = 1; y < gh - 1; y++) {
      for (let x = 1; x < gw - 1; x++) {
        if (!cellOpaque(x, y)) continue;
        // Front quad (CCW facing +Z): (x,y), (x,y+1), (x+1,y+1), (x+1,y)
        const f00 = getFront(x, y);
        const f10 = getFront(x + 1, y);
        const f01 = getFront(x, y + 1);
        const f11 = getFront(x + 1, y + 1);
        indices.push(f00, f01, f11, f00, f11, f10);

        // Back quad (CCW facing -Z)
        const b00 = getBack(x, y);
        const b10 = getBack(x + 1, y);
        const b01 = getBack(x, y + 1);
        const b11 = getBack(x + 1, y + 1);
        indices.push(b00, b11, b01, b00, b10, b11);

        // Stitch sealed side rim walls wherever an opaque cell borders a transparent neighbor!
        if (!cellOpaque(x, y - 1)) {
          // Top boundary edge
          indices.push(f00, f10, b10, f00, b10, b00);
        }
        if (!cellOpaque(x, y + 1)) {
          // Bottom boundary edge
          indices.push(f11, f01, b01, f11, b01, b11);
        }
        if (!cellOpaque(x - 1, y)) {
          // Left boundary edge
          indices.push(f01, f00, b00, f01, b00, b01);
        }
        if (!cellOpaque(x + 1, y)) {
          // Right boundary edge
          indices.push(f10, f11, b11, f10, b11, b10);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    this.geometries.push(geo);

    const frontTex = makeTextureFromRgba(frontImg, cfg.pixelArt !== false);
    this.textures.push(frontTex);

    const matCfg = makeMaterial3D(opts?.material);
    const mat = new THREE.MeshStandardMaterial({
      color: matCfg.color === 0x4ea1f3 ? 0xffffff : matCfg.color,
      map: frontTex,
      roughness: cfg.style === 'voxel' ? 0.72 : 0.52,
      metalness: matCfg.metalness ?? 0.05,
      flatShading: cfg.style === 'voxel',
      side: THREE.DoubleSide,
    });
    this.materials.push(mat);

    if (!cfg.autoRig) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.skinnedMesh = mesh;
      this.root.add(mesh);
      return;
    }

    // 3. Auto-build 17-Bone Humanoid Skeleton sized directly to this sprite's silhouette!
    const hipY = metrics.hipNormY * targetH;
    const neckY = metrics.neckNormY * targetH;
    const chestY = hipY + (neckY - hipY) * 0.68;
    const spineY = hipY + (neckY - hipY) * 0.34;
    const headY = neckY + (targetH - neckY) * 0.25;
    const shoulderX = Math.max(0.11, metrics.torsoHalfW * worldW * 0.92);
    const armOutX = Math.max(shoulderX + 0.14, metrics.armReachHalfW * worldW);
    const elbowX = shoulderX + (armOutX - shoulderX) * 0.52;
    const elbowY = chestY - (chestY - hipY) * 0.35;
    const handY = hipY + (chestY - hipY) * 0.05;
    const legX = Math.max(0.08, metrics.torsoHalfW * worldW * 0.58);
    const kneeY = hipY * 0.5;
    const footY = 0.06;

    const worldJoints: Record<HumanoidBodyBoneName, THREE.Vector3> = {
      hips: new THREE.Vector3(0, hipY, 0),
      spine: new THREE.Vector3(0, spineY, 0),
      chest: new THREE.Vector3(0, chestY, 0),
      neck: new THREE.Vector3(0, neckY, 0),
      head: new THREE.Vector3(0, headY, 0),
      leftUpperArm: new THREE.Vector3(shoulderX, chestY, 0),
      leftLowerArm: new THREE.Vector3(elbowX, elbowY, 0),
      leftHand: new THREE.Vector3(armOutX, handY, 0),
      rightUpperArm: new THREE.Vector3(-shoulderX, chestY, 0),
      rightLowerArm: new THREE.Vector3(-elbowX, elbowY, 0),
      rightHand: new THREE.Vector3(-armOutX, handY, 0),
      leftUpperLeg: new THREE.Vector3(legX, hipY, 0),
      leftLowerLeg: new THREE.Vector3(legX, kneeY, 0),
      leftFoot: new THREE.Vector3(legX, footY, 0),
      rightUpperLeg: new THREE.Vector3(-legX, hipY, 0),
      rightLowerLeg: new THREE.Vector3(-legX, kneeY, 0),
      rightFoot: new THREE.Vector3(-legX, footY, 0),
    };

    const bones: THREE.Bone[] = [];
    for (const name of BONE_ORDER) {
      const bone = new THREE.Bone();
      bone.name = name;
      const pName = BONE_PARENTS[name];
      const wPos = worldJoints[name];
      if (pName) {
        const pPos = worldJoints[pName];
        bone.position.copy(wPos).sub(pPos);
        this.boneMap.get(pName)!.add(bone);
      } else {
        bone.position.copy(wPos);
        this.restHipsPos.copy(wPos);
      }
      this.boneMap.set(name, bone);
      this.restQuats.set(name, bone.quaternion.clone());
      bones.push(bone);
    }

    // 4. Anatomical region-aware smooth 4-bone Linear Blend Skinning!
    const boneIndexOf = (n: HumanoidBodyBoneName): number => BONE_ORDER.indexOf(n);
    const segments: Array<{ boneIdx: number; a: THREE.Vector3; b: THREE.Vector3; region: 'head' | 'torso' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg' }> = [
      { boneIdx: boneIndexOf('hips'), a: worldJoints.hips, b: worldJoints.spine, region: 'torso' },
      { boneIdx: boneIndexOf('spine'), a: worldJoints.spine, b: worldJoints.chest, region: 'torso' },
      { boneIdx: boneIndexOf('chest'), a: worldJoints.chest, b: worldJoints.neck, region: 'torso' },
      { boneIdx: boneIndexOf('neck'), a: worldJoints.neck, b: worldJoints.head, region: 'head' },
      { boneIdx: boneIndexOf('head'), a: worldJoints.head, b: new THREE.Vector3(0, targetH, 0), region: 'head' },
      { boneIdx: boneIndexOf('leftUpperArm'), a: worldJoints.leftUpperArm, b: worldJoints.leftLowerArm, region: 'leftArm' },
      { boneIdx: boneIndexOf('leftLowerArm'), a: worldJoints.leftLowerArm, b: worldJoints.leftHand, region: 'leftArm' },
      { boneIdx: boneIndexOf('leftHand'), a: worldJoints.leftHand, b: new THREE.Vector3(armOutX * 1.08, handY - 0.08, 0), region: 'leftArm' },
      { boneIdx: boneIndexOf('rightUpperArm'), a: worldJoints.rightUpperArm, b: worldJoints.rightLowerArm, region: 'rightArm' },
      { boneIdx: boneIndexOf('rightLowerArm'), a: worldJoints.rightLowerArm, b: worldJoints.rightHand, region: 'rightArm' },
      { boneIdx: boneIndexOf('rightHand'), a: worldJoints.rightHand, b: new THREE.Vector3(-armOutX * 1.08, handY - 0.08, 0), region: 'rightArm' },
      { boneIdx: boneIndexOf('leftUpperLeg'), a: worldJoints.leftUpperLeg, b: worldJoints.leftLowerLeg, region: 'leftLeg' },
      { boneIdx: boneIndexOf('leftLowerLeg'), a: worldJoints.leftLowerLeg, b: worldJoints.leftFoot, region: 'leftLeg' },
      { boneIdx: boneIndexOf('leftFoot'), a: worldJoints.leftFoot, b: new THREE.Vector3(legX, 0, 0), region: 'leftLeg' },
      { boneIdx: boneIndexOf('rightUpperLeg'), a: worldJoints.rightUpperLeg, b: worldJoints.rightLowerLeg, region: 'rightLeg' },
      { boneIdx: boneIndexOf('rightLowerLeg'), a: worldJoints.rightLowerLeg, b: worldJoints.rightFoot, region: 'rightLeg' },
      { boneIdx: boneIndexOf('rightFoot'), a: worldJoints.rightFoot, b: new THREE.Vector3(-legX, 0, 0), region: 'rightLeg' },
    ];

    const vCount = positions.length / 3;
    const skinIndices = new Uint16Array(vCount * 4);
    const skinWeights = new Float32Array(vCount * 4);
    const falloff = Math.max(0.06, targetH * 0.08);

    for (let i = 0; i < vCount; i++) {
      const vx = positions[i * 3]!;
      const vy = positions[i * 3 + 1]!;
      const vz = positions[i * 3 + 2]!;

      // Determine anatomical region so left/right legs & arms never bleed across!
      let region: 'head' | 'torso' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg';
      if (vy >= neckY - targetH * 0.02) {
        region = 'head';
      } else if (vy < hipY + targetH * 0.02) {
        region = vx >= 0 ? 'leftLeg' : 'rightLeg';
      } else if (vx > shoulderX * 0.85) {
        region = 'leftArm';
      } else if (vx < -shoulderX * 0.85) {
        region = 'rightArm';
      } else {
        region = 'torso';
      }

      // Compute top-4 weights with strong region isolation + smooth joint transition
      const scored: Array<{ idx: number; w: number }> = [];
      for (const seg of segments) {
        // Prevent opposite legs/arms from cross-influencing each other
        if (region === 'leftLeg' && (seg.region === 'rightLeg' || seg.region === 'leftArm' || seg.region === 'rightArm' || seg.region === 'head')) continue;
        if (region === 'rightLeg' && (seg.region === 'leftLeg' || seg.region === 'leftArm' || seg.region === 'rightArm' || seg.region === 'head')) continue;
        if (region === 'leftArm' && (seg.region === 'rightArm' || seg.region === 'leftLeg' || seg.region === 'rightLeg')) continue;
        if (region === 'rightArm' && (seg.region === 'leftArm' || seg.region === 'leftLeg' || seg.region === 'rightLeg')) continue;
        if (region === 'head' && seg.region !== 'head' && seg.boneIdx !== boneIndexOf('chest')) continue;

        const d = pointToSegmentDist(vx, vy, vz, seg.a.x, seg.a.y, seg.a.z, seg.b.x, seg.b.y, seg.b.z);
        const penalty = seg.region === region ? 1.0 : 0.22;
        const w = penalty / (Math.pow(d / falloff, 3.2) + 0.02);
        scored.push({ idx: seg.boneIdx, w });
      }
      scored.sort((a, b) => b.w - a.w);
      const top = scored.slice(0, 4);
      let sum = 0;
      for (const t of top) sum += t.w;
      if (sum < 1e-6) {
        skinIndices[i * 4] = 0;
        skinWeights[i * 4] = 1;
      } else {
        for (let k = 0; k < 4; k++) {
          const item = top[k];
          skinIndices[i * 4 + k] = item ? item.idx : 0;
          skinWeights[i * 4 + k] = item ? item.w / sum : 0;
        }
      }
    }

    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

    const skinned = new THREE.SkinnedMesh(geo, mat);
    skinned.name = 'InflatedSpriteSkinnedMesh';
    skinned.castShadow = true;
    skinned.receiveShadow = true;
    skinned.add(bones[0]!);
    const skeleton = new THREE.Skeleton(bones);
    skinned.bind(skeleton);

    this.skinnedMesh = skinned;
    this.skeleton = skeleton;
    this.root.add(skinned);
  }

  getBoneObject(name: HumanoidBoneName): THREE.Object3D | null {
    return this.boneMap.get(name) ?? null;
  }

  applyPose(pose: HumanoidPoseData, options?: { body?: boolean; face?: boolean; rootMotion?: boolean }): void {
    const applyBody = options?.body !== false;
    const applyFace = options?.face !== false;
    const applyRoot = options?.rootMotion !== false;

    for (const [name, bone] of this.boneMap) {
      const isHead = name === 'head' || name === 'neck';
      if (!applyBody && !isHead) continue;
      if (!applyFace && isHead) continue;
      const q = pose.bones[name];
      const rest = this.restQuats.get(name);
      if (q && rest) {
        _restQ.copy(rest);
        _q.set(q[0], q[1], q[2], q[3]);
        bone.quaternion.copy(_restQ).multiply(_q);
      }
    }

    if (applyBody && applyRoot && pose.hipsOffset) {
      const hips = this.boneMap.get('hips');
      if (hips) {
        hips.position.set(
          this.restHipsPos.x + pose.hipsOffset[0],
          Math.max(0.2, this.restHipsPos.y + pose.hipsOffset[1]),
          this.restHipsPos.z + pose.hipsOffset[2],
        );
      }
    }

    // Expressive squash/stretch pulse on head bone when smiling/talking on webcam!
    if (applyFace && pose.blendshapes) {
      const head = this.boneMap.get('head');
      if (head) {
        const jaw = pose.blendshapes['jawOpen'] ?? 0;
        const smile = ((pose.blendshapes['mouthSmileLeft'] ?? 0) + (pose.blendshapes['mouthSmileRight'] ?? 0)) * 0.5;
        const sy = 1 + jaw * 0.08;
        const sx = 1 + smile * 0.06 - jaw * 0.03;
        head.scale.set(sx, sy, 1);
      }
    }
  }

  resetPose(): void {
    for (const [name, bone] of this.boneMap) {
      const rest = this.restQuats.get(name);
      if (rest) bone.quaternion.copy(rest);
      bone.scale.set(1, 1, 1);
    }
    const hips = this.boneMap.get('hips');
    if (hips) hips.position.copy(this.restHipsPos);
  }

  dispose(): void {
    this.skeleton?.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}

/** Export any generated 3D SpriteRig (or 3D Object3D) as a binary `.glb` file ready for Blender, Godot, or reuse! */
export function exportObject3DToGlb(root: THREE.Object3D): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const exporter = new GLTFExporter();
    exporter.parse(
      root,
      (res) => {
        if (res instanceof ArrayBuffer) {
          resolve(new Uint8Array(res));
        } else {
          const text = JSON.stringify(res);
          resolve(new TextEncoder().encode(text));
        }
      },
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
      { binary: true },
    );
  });
}
