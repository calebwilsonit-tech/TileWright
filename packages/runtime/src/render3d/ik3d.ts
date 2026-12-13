import * as THREE from 'three';
import type { HumanoidPoseData, QuatTuple } from './humanoid-rig';
import type { Vec3 } from './physics3d';

export interface TwoBoneIKResult {
  upperQuat: QuatTuple;
  lowerQuat: QuatTuple;
  reached: boolean;
}

const _vRoot = new THREE.Vector3();
const _vTarget = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vAxis = new THREE.Vector3();
const _vUp = new THREE.Vector3();
const _vElbowDir = new THREE.Vector3();
const _vLowerDir = new THREE.Vector3();
const _vRestDown = new THREE.Vector3(0, -1, 0);
const _qUpper = new THREE.Quaternion();
const _qLowerWorld = new THREE.Quaternion();
const _qLowerLocal = new THREE.Quaternion();
const _qInvUpper = new THREE.Quaternion();

/**
 * Analytic 2-Bone Inverse Kinematics solver (Law of Cosines + Pole Vector).
 * Solves upper & lower bone local quaternions for a limb whose rest orientation points along `restDir` (default `(0, -1, 0)`).
 */
export function solveTwoBoneIK(
  rootPos: Vec3,
  targetPos: Vec3,
  poleDir: Vec3,
  upperLen: number,
  lowerLen: number,
  restDir: Vec3 = { x: 0, y: -1, z: 0 },
): TwoBoneIKResult {
  _vRoot.set(rootPos.x, rootPos.y, rootPos.z);
  _vTarget.set(targetPos.x, targetPos.y, targetPos.z);
  _vDir.subVectors(_vTarget, _vRoot);
  const rawDist = _vDir.length();
  const minDist = Math.abs(upperLen - lowerLen) + 0.01;
  const maxDist = upperLen + lowerLen - 0.005;
  const reached = rawDist <= maxDist + 0.01 && rawDist >= minDist - 0.01;
  const dist = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist < 1e-5) {
    _vDir.set(restDir.x, restDir.y, restDir.z).normalize();
  } else {
    _vDir.divideScalar(rawDist);
  }

  // Law of cosines for shoulder/hip angle `alpha`
  const cosAlpha = Math.max(
    -1,
    Math.min(1, (upperLen * upperLen + dist * dist - lowerLen * lowerLen) / (2 * upperLen * dist)),
  );
  const alpha = Math.acos(cosAlpha);

  // Build orthonormal bend plane using poleDir
  _vPole.set(poleDir.x, poleDir.y, poleDir.z);
  if (_vPole.lengthSq() < 1e-6) _vPole.set(0, 0, 1);
  _vPole.normalize();

  // Remove component along _vDir to get pure bend direction perpendicular to root->target
  const proj = _vPole.dot(_vDir);
  _vUp.copy(_vPole).addScaledVector(_vDir, -proj);
  if (_vUp.lengthSq() < 1e-6) {
    _vAxis.set(1, 0, 0);
    if (Math.abs(_vDir.dot(_vAxis)) > 0.9) _vAxis.set(0, 0, 1);
    _vUp.crossVectors(_vDir, _vAxis).normalize();
  } else {
    _vUp.normalize();
  }

  // Upper bone unit direction from root to elbow/knee
  _vElbowDir.copy(_vDir).multiplyScalar(Math.cos(alpha)).addScaledVector(_vUp, Math.sin(alpha)).normalize();

  // Joint position (elbow / knee) -> lower bone direction to clamped target
  const ex = _vElbowDir.x * upperLen;
  const ey = _vElbowDir.y * upperLen;
  const ez = _vElbowDir.z * upperLen;
  _vLowerDir.set(_vDir.x * dist - ex, _vDir.y * dist - ey, _vDir.z * dist - ez).normalize();

  _vRestDown.set(restDir.x, restDir.y, restDir.z).normalize();
  _qUpper.setFromUnitVectors(_vRestDown, _vElbowDir);
  _qLowerWorld.setFromUnitVectors(_vRestDown, _vLowerDir);

  // Local rotation of lower bone relative to upper bone
  _qInvUpper.copy(_qUpper).invert();
  _qLowerLocal.multiplyQuaternions(_qInvUpper, _qLowerWorld).normalize();

  return {
    upperQuat: [_qUpper.x, _qUpper.y, _qUpper.z, _qUpper.w],
    lowerQuat: [_qLowerLocal.x, _qLowerLocal.y, _qLowerLocal.z, _qLowerLocal.w],
    reached,
  };
}

/**
 * Compute head Look-At local quaternion for a character facing `charYawDeg` looking at `targetPos` from `headPos`.
 */
export function solveHeadLookAtIK(
  headPos: Vec3,
  charYawDeg: number,
  targetPos: Vec3,
  maxAngleDeg = 65,
  weight = 1,
): QuatTuple {
  const dx = targetPos.x - headPos.x;
  const dy = targetPos.y - headPos.y;
  const dz = targetPos.z - headPos.z;
  const horiz = Math.hypot(dx, dz);
  if (horiz < 1e-4 && Math.abs(dy) < 1e-4) return [0, 0, 0, 1];

  const worldYaw = Math.atan2(dx, dz);
  const charYaw = (charYawDeg * Math.PI) / 180;
  let relYaw = worldYaw - charYaw;
  while (relYaw > Math.PI) relYaw -= Math.PI * 2;
  while (relYaw < -Math.PI) relYaw += Math.PI * 2;

  const pitch = -Math.atan2(dy, Math.max(0.01, horiz));
  const maxRad = (Math.max(5, Math.min(85, maxAngleDeg)) * Math.PI) / 180;
  const w = Math.max(0, Math.min(1, weight));

  const clampedYaw = Math.max(-maxRad, Math.min(maxRad, relYaw)) * w;
  const clampedPitch = Math.max(-maxRad * 0.65, Math.min(maxRad * 0.65, pitch)) * w;

  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(clampedPitch, clampedYaw, 0, 'YXZ'));
  return [q.x, q.y, q.z, q.w];
}

/**
 * Compute Foot-Planting IK pose delta when left/right foot ground heights differ (slopes, stairs, uneven terrain).
 * Returns partial `HumanoidPoseData` (hipsOffset Y drop + bent knee/thigh quaternions for the higher foot).
 */
export function solveFootPlantIK(
  baseY: number,
  leftGroundY: number,
  rightGroundY: number,
  maxRayHeight = 0.6,
): HumanoidPoseData {
  const dl = Math.max(-maxRayHeight, Math.min(maxRayHeight, leftGroundY - baseY));
  const dr = Math.max(-maxRayHeight, Math.min(maxRayHeight, rightGroundY - baseY));
  const hipDrop = Math.min(0, Math.min(dl, dr));

  const upperLen = 0.42;
  const lowerLen = 0.43;
  const legRestY = upperLen + lowerLen; // 0.85m
  const bones: HumanoidPoseData['bones'] = {};

  // Left leg: hip is at y = legRestY + hipDrop, foot target is at y = dl
  const leftSpan = legRestY + hipDrop - dl;
  if (Math.abs(leftSpan - legRestY) > 0.02) {
    const res = solveTwoBoneIK(
      { x: -0.1, y: legRestY + hipDrop, z: 0 },
      { x: -0.1, y: dl, z: 0.02 },
      { x: 0, y: 0, z: 1 }, // knee bends forward (+Z)
      upperLen,
      lowerLen,
    );
    bones.leftUpperLeg = res.upperQuat;
    bones.leftLowerLeg = res.lowerQuat;
  }

  // Right leg
  const rightSpan = legRestY + hipDrop - dr;
  if (Math.abs(rightSpan - legRestY) > 0.02) {
    const res = solveTwoBoneIK(
      { x: 0.1, y: legRestY + hipDrop, z: 0 },
      { x: 0.1, y: dr, z: 0.02 },
      { x: 0, y: 0, z: 1 },
      upperLen,
      lowerLen,
    );
    bones.rightUpperLeg = res.upperQuat;
    bones.rightLowerLeg = res.lowerQuat;
  }

  return {
    bones,
    hipsOffset: [0, hipDrop, 0],
  };
}
