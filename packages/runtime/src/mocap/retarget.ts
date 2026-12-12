import * as THREE from 'three';
import type { HumanoidBoneName, HumanoidPoseData, QuatTuple } from '../render3d/humanoid-rig';
import { OneEuroFilter, QuatSmoother } from './filters';
import {
  emptyGestureScores,
  emptyGestures,
  type Landmark3D,
  type MocapFrame,
  type MocapGestureName,
} from './types';

/**
 * MediaPipe Pose Landmarker 33-point indices:
 * 0: nose, 7: left_ear, 8: right_ear,
 * 11: left_shoulder, 12: right_shoulder,
 * 13: left_elbow, 14: right_elbow,
 * 15: left_wrist, 16: right_wrist,
 * 19: left_index, 20: right_index,
 * 23: left_hip, 24: right_hip,
 * 25: left_knee, 26: right_knee,
 * 27: left_ankle, 28: right_ankle,
 * 31: left_foot_index, 32: right_foot_index
 */
const MP = {
  NOSE: 0,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_FOOT: 31,
  RIGHT_FOOT: 32,
} as const;

const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);

function toQuatTuple(q: THREE.Quaternion): QuatTuple {
  return [
    Math.round(q.x * 10000) / 10000,
    Math.round(q.y * 10000) / 10000,
    Math.round(q.z * 10000) / 10000,
    Math.round(q.w * 10000) / 10000,
  ];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface RetargetInput {
  t: number;
  poseWorld?: Landmark3D[];
  pose2d?: Landmark3D[];
  face2d?: Landmark3D[];
  faceBlendshapes?: Record<string, number>;
  /** Optional 4x4 column-major facial transformation matrix from MediaPipe FaceLandmarker. */
  faceMatrix?: Float32Array | number[];
  leftHand2d?: Landmark3D[];
  rightHand2d?: Landmark3D[];
  mirror: boolean;
  upperBodyOnly: boolean;
  smoothing: number;
}

interface CalibrationState {
  hipY: number;
  hipX: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
}

/**
 * Converts MediaPipe AI Pose (33 3D landmarks) + Face (52 ARKit blendshapes + head pose matrix)
 * into clean, smoothed, anatomically valid Humanoid bone rotations & high-level gesture triggers.
 */
export class MocapRetargeter {
  private readonly boneSmoothers = new Map<HumanoidBoneName, QuatSmoother>();
  private readonly bsFilters = new Map<string, OneEuroFilter>();
  private calibration: CalibrationState | null = null;
  private lastHeadEuler = new THREE.Euler();
  private lastHipY = 0;
  private lastHipX = 0;

  // Short sliding histories for motion-based gestures (wave, nod, headShake, punch, jump)
  private readonly history: {
    t: number;
    lWristX: number;
    rWristX: number;
    lWristZ: number;
    rWristZ: number;
    headPitch: number;
    headYaw: number;
    hipY: number;
  }[] = [];

  reset(): void {
    this.boneSmoothers.clear();
    this.bsFilters.clear();
    this.history.length = 0;
  }

  /** Capture the user's current relaxed posture as neutral zero offset. */
  calibrateNeutral(): void {
    this.calibration = {
      hipY: this.lastHipY,
      hipX: this.lastHipX,
      headPitch: this.lastHeadEuler.x,
      headYaw: this.lastHeadEuler.y,
      headRoll: this.lastHeadEuler.z,
    };
  }

  clearCalibration(): void {
    this.calibration = null;
  }

  private smoothBone(name: HumanoidBoneName, q: THREE.Quaternion, t: number, smoothing: number): THREE.Quaternion {
    let s = this.boneSmoothers.get(name);
    if (!s) {
      s = new QuatSmoother();
      this.boneSmoothers.set(name, s);
    }
    return s.filter(q, t, smoothing);
  }

  private smoothBlendshape(name: string, val: number, t: number, smoothing: number): number {
    if (smoothing <= 0.01) return clamp(val, 0, 1);
    let f = this.bsFilters.get(name);
    if (!f) {
      const minCutoff = 1.2 + (1 - smoothing) * 4.5;
      f = new OneEuroFilter(minCutoff, 0.25);
      this.bsFilters.set(name, f);
    } else {
      f.minCutoff = 1.2 + (1 - smoothing) * 4.5;
    }
    return clamp(f.filter(val, t), 0, 1);
  }

  /** Convert MediaPipe world landmark into avatar 3D space (+X = avatar left, +Y = up, +Z = forward). */
  private lmToVec(lm: Landmark3D, mirror: boolean): THREE.Vector3 {
    // MediaPipe world: +X = viewer right, +Y = down, +Z = away from camera.
    // Avatar facing viewer (+Z): +X = avatar left (viewer right when mirrored), +Y = up, +Z = toward viewer (-lm.z).
    return new THREE.Vector3(mirror ? -lm.x : lm.x, -lm.y, -lm.z);
  }

  retarget(input: RetargetInput): MocapFrame {
    const { t, mirror, upperBodyOnly, smoothing } = input;
    const bones: Partial<Record<HumanoidBoneName, QuatTuple>> = {};
    const blendshapes: Record<string, number> = {};
    const gestures = emptyGestures();
    const gestureScores = emptyGestureScores();
    let hipsOffset: [number, number, number] = [0, 0, 0];
    let confidence = 0;

    // 1. Face blendshapes (52 ARKit blendshapes)
    if (input.faceBlendshapes) {
      for (const [rawKey, rawVal] of Object.entries(input.faceBlendshapes)) {
        // Mirror Left/Right blendshapes when mirror mode is enabled so winking left eye winks avatar's mirror side!
        const key = mirror ? swapLeftRightName(rawKey) : rawKey;
        blendshapes[key] = this.smoothBlendshape(key, rawVal, t, smoothing * 0.65);
      }
      confidence = Math.max(confidence, 0.85);
    }

    // 2. Body skeleton from 33 3D MediaPipe world landmarks
    const worldQuats = new Map<HumanoidBoneName, THREE.Quaternion>();
    let lWristRel = new THREE.Vector3();
    let rWristRel = new THREE.Vector3();
    let lShoulderV = new THREE.Vector3();
    let rShoulderV = new THREE.Vector3();
    let hipCenter2dY = 0.5;
    let hipCenter2dX = 0.5;

    if (input.poseWorld && input.poseWorld.length >= 33) {
      const pw = input.poseWorld;
      // When mirror=true, swap anatomical left/right indices so raising your right arm raises the avatar's mirrored side cleanly!
      const idx = (l: number, r: number): [number, number] => (mirror ? [r, l] : [l, r]);
      const [iLS, iRS] = idx(MP.LEFT_SHOULDER, MP.RIGHT_SHOULDER);
      const [iLE, iRE] = idx(MP.LEFT_ELBOW, MP.RIGHT_ELBOW);
      const [iLW, iRW] = idx(MP.LEFT_WRIST, MP.RIGHT_WRIST);
      const [iLI, iRI] = idx(MP.LEFT_INDEX, MP.RIGHT_INDEX);
      const [iLH, iRH] = idx(MP.LEFT_HIP, MP.RIGHT_HIP);
      const [iLK, iRK] = idx(MP.LEFT_KNEE, MP.RIGHT_KNEE);
      const [iLA, iRA] = idx(MP.LEFT_ANKLE, MP.RIGHT_ANKLE);
      const [iLF, iRF] = idx(MP.LEFT_FOOT, MP.RIGHT_FOOT);

      const vLS = this.lmToVec(pw[iLS]!, mirror);
      const vRS = this.lmToVec(pw[iRS]!, mirror);
      const vLE = this.lmToVec(pw[iLE]!, mirror);
      const vRE = this.lmToVec(pw[iRE]!, mirror);
      const vLW = this.lmToVec(pw[iLW]!, mirror);
      const vRW = this.lmToVec(pw[iRW]!, mirror);
      const vLI = this.lmToVec(pw[iLI]!, mirror);
      const vRI = this.lmToVec(pw[iRI]!, mirror);
      const vLH = this.lmToVec(pw[iLH]!, mirror);
      const vRH = this.lmToVec(pw[iRH]!, mirror);
      const vLK = this.lmToVec(pw[iLK]!, mirror);
      const vRK = this.lmToVec(pw[iRK]!, mirror);
      const vLA = this.lmToVec(pw[iLA]!, mirror);
      const vRA = this.lmToVec(pw[iRA]!, mirror);
      const vLF = this.lmToVec(pw[iLF]!, mirror);
      const vRF = this.lmToVec(pw[iRF]!, mirror);

      lShoulderV = vLS;
      rShoulderV = vRS;
      lWristRel = vLW.clone().sub(vLS);
      rWristRel = vRW.clone().sub(vRS);

      const visSum =
        (pw[iLS]?.visibility ?? 0.5) +
        (pw[iRS]?.visibility ?? 0.5) +
        (pw[iLH]?.visibility ?? 0.5) +
        (pw[iRH]?.visibility ?? 0.5);
      confidence = Math.max(confidence, clamp(visSum / 4, 0, 1));

      const hipMid = vLH.clone().add(vRH).multiplyScalar(0.5);
      const shoulderMid = vLS.clone().add(vRS).multiplyScalar(0.5);

      // Compute Hips orientation basis (X = left, Y = spine up, Z = forward)
      const hipLeft = vLH.clone().sub(vRH).normalize();
      const spineDir = shoulderMid.clone().sub(hipMid).normalize();
      const hipFwd = new THREE.Vector3().crossVectors(hipLeft, spineDir).normalize();
      const hipRightOrtho = new THREE.Vector3().crossVectors(spineDir, hipFwd).normalize();
      const hipsMat = new THREE.Matrix4().makeBasis(hipRightOrtho, spineDir, hipFwd);
      const hipsWorldQ = this.smoothBone('hips', new THREE.Quaternion().setFromRotationMatrix(hipsMat), t, smoothing);
      worldQuats.set('hips', hipsWorldQ);
      bones.hips = toQuatTuple(hipsWorldQ);

      // Spine & Chest: split upper torso twist/lean cleanly
      const shLeft = vLS.clone().sub(vRS).normalize();
      const chestFwd = new THREE.Vector3().crossVectors(shLeft, spineDir).normalize();
      const chestLeftOrtho = new THREE.Vector3().crossVectors(spineDir, chestFwd).normalize();
      const chestMat = new THREE.Matrix4().makeBasis(chestLeftOrtho, spineDir, chestFwd);
      const chestTargetWorldQ = new THREE.Quaternion().setFromRotationMatrix(chestMat);
      const torsoDelta = hipsWorldQ.clone().invert().multiply(chestTargetWorldQ);
      const spineLocal = this.smoothBone('spine', new THREE.Quaternion().slerp(torsoDelta, 0.45), t, smoothing);
      const chestLocal = this.smoothBone('chest', new THREE.Quaternion().slerp(torsoDelta, 0.55), t, smoothing);
      bones.spine = toQuatTuple(spineLocal);
      bones.chest = toQuatTuple(chestLocal);
      const chestWorldQ = hipsWorldQ.clone().multiply(spineLocal).multiply(chestLocal);
      worldQuats.set('chest', chestWorldQ);

      // Helper for limb segments hanging along DOWN (0, -1, 0) in rest pose
      const solveLimb = (
        name: HumanoidBoneName,
        parentWorldQ: THREE.Quaternion,
        fromV: THREE.Vector3,
        toV: THREE.Vector3,
        restAxis = DOWN,
      ): THREE.Quaternion => {
        const dirWorld = toV.clone().sub(fromV);
        if (dirWorld.lengthSq() < 1e-6) return parentWorldQ.clone();
        dirWorld.normalize();
        const dirInParent = dirWorld.clone().applyQuaternion(parentWorldQ.clone().invert()).normalize();
        const localQ = new THREE.Quaternion().setFromUnitVectors(restAxis, dirInParent);
        const smoothed = this.smoothBone(name, localQ, t, smoothing);
        bones[name] = toQuatTuple(smoothed);
        const wq = parentWorldQ.clone().multiply(smoothed);
        worldQuats.set(name, wq);
        return wq;
      };

      // Arms
      const lUpperW = solveLimb('leftUpperArm', chestWorldQ, vLS, vLE);
      const lLowerW = solveLimb('leftLowerArm', lUpperW, vLE, vLW);
      solveLimb('leftHand', lLowerW, vLW, vLI);

      const rUpperW = solveLimb('rightUpperArm', chestWorldQ, vRS, vRE);
      const rLowerW = solveLimb('rightLowerArm', rUpperW, vRE, vRW);
      solveLimb('rightHand', rLowerW, vRW, vRI);

      // Legs (skip or keep neutral when upperBodyOnly is enabled)
      if (!upperBodyOnly) {
        const legVisL = Math.min(pw[iLK]?.visibility ?? 0, pw[iLA]?.visibility ?? 0);
        const legVisR = Math.min(pw[iRK]?.visibility ?? 0, pw[iRA]?.visibility ?? 0);
        if (legVisL > 0.3) {
          const lThighW = solveLimb('leftUpperLeg', hipsWorldQ, vLH, vLK);
          const lShinW = solveLimb('leftLowerLeg', lThighW, vLK, vLA);
          solveLimb('leftFoot', lShinW, vLA, vLF, FORWARD);
        }
        if (legVisR > 0.3) {
          const rThighW = solveLimb('rightUpperLeg', hipsWorldQ, vRH, vRK);
          const rShinW = solveLimb('rightLowerLeg', rThighW, vRK, vRA);
          solveLimb('rightFoot', rShinW, vRA, vRF, FORWARD);
        }
      }

      // Root hip vertical/lateral motion from 2D normalized pose landmarks (stable jump/crouch/lean)
      if (input.pose2d && input.pose2d.length >= 25) {
        const p2 = input.pose2d;
        hipCenter2dY = ((p2[MP.LEFT_HIP]?.y ?? 0.5) + (p2[MP.RIGHT_HIP]?.y ?? 0.5)) * 0.5;
        hipCenter2dX = ((p2[MP.LEFT_HIP]?.x ?? 0.5) + (p2[MP.RIGHT_HIP]?.x ?? 0.5)) * 0.5;
        this.lastHipY = hipCenter2dY;
        this.lastHipX = hipCenter2dX;
        const baseY = this.calibration?.hipY ?? 0.62;
        const baseX = this.calibration?.hipX ?? 0.5;
        const dy = clamp((baseY - hipCenter2dY) * 1.4, -0.45, 0.55);
        const dx = clamp((mirror ? baseX - hipCenter2dX : hipCenter2dX - baseX) * 1.5, -0.8, 0.8);
        hipsOffset = [dx, dy, 0];
      }

      // Fallback head pose from pose nose + ears if FaceLandmarker matrix isn't available
      if (!input.faceMatrix && pw[MP.NOSE] && pw[MP.LEFT_EAR] && pw[MP.RIGHT_EAR]) {
        const vNose = this.lmToVec(pw[MP.NOSE]!, mirror);
        const vLEar = this.lmToVec(pw[mirror ? MP.RIGHT_EAR : MP.LEFT_EAR]!, mirror);
        const vREar = this.lmToVec(pw[mirror ? MP.LEFT_EAR : MP.RIGHT_EAR]!, mirror);
        const earMid = vLEar.clone().add(vREar).multiplyScalar(0.5);
        const headFwd = vNose.clone().sub(earMid).normalize();
        const headLeft = vLEar.clone().sub(vREar).normalize();
        const headUp = new THREE.Vector3().crossVectors(headFwd, headLeft).normalize();
        const headLeftOrtho = new THREE.Vector3().crossVectors(headUp, headFwd).normalize();
        const headMat = new THREE.Matrix4().makeBasis(headLeftOrtho, headUp, headFwd);
        const headWorldQ = new THREE.Quaternion().setFromRotationMatrix(headMat);
        const chestW = worldQuats.get('chest') ?? new THREE.Quaternion();
        const headLocal = this.smoothBone('head', chestW.clone().invert().multiply(headWorldQ), t, smoothing);
        bones.head = toQuatTuple(headLocal);
        this.lastHeadEuler.setFromQuaternion(headLocal, 'YXZ');
      }
    }

    // 3. Precision 3-DOF Head Rotation from MediaPipe FaceLandmarker 4x4 matrix
    if (input.faceMatrix && input.faceMatrix.length >= 16) {
      const m = new THREE.Matrix4().fromArray(input.faceMatrix);
      const rawQ = new THREE.Quaternion().setFromRotationMatrix(m);
      const e = new THREE.Euler().setFromQuaternion(rawQ, 'YXZ');
      // Convert MediaPipe camera face euler to avatar head local euler
      const pitch = clamp(-e.x, -0.9, 0.9);
      const yaw = clamp(mirror ? -e.y : e.y, -1.2, 1.2);
      const roll = clamp(mirror ? e.z : -e.z, -0.8, 0.8);
      this.lastHeadEuler.set(pitch, yaw, roll, 'YXZ');

      const cal = this.calibration;
      const adjEuler = new THREE.Euler(
        pitch - (cal?.headPitch ?? 0),
        yaw - (cal?.headYaw ?? 0),
        roll - (cal?.headRoll ?? 0),
        'YXZ',
      );
      const fullHeadQ = new THREE.Quaternion().setFromEuler(adjEuler);
      const neckQ = this.smoothBone('neck', new THREE.Quaternion().slerp(fullHeadQ, 0.35), t, smoothing * 0.75);
      const headQ = this.smoothBone('head', new THREE.Quaternion().slerp(fullHeadQ, 0.65), t, smoothing * 0.7);
      bones.neck = toQuatTuple(neckQ);
      bones.head = toQuatTuple(headQ);
      confidence = Math.max(confidence, 0.9);
    }

    // 4. Record sliding history & evaluate high-level gestures & expressions
    this.history.push({
      t,
      lWristX: lWristRel.x,
      rWristX: rWristRel.x,
      lWristZ: lWristRel.z,
      rWristZ: rWristRel.z,
      headPitch: this.lastHeadEuler.x,
      headYaw: this.lastHeadEuler.y,
      hipY: hipsOffset[1],
    });
    while (this.history.length > 0 && t - this.history[0]!.t > 0.75) {
      this.history.shift();
    }

    this.detectGestures(blendshapes, lWristRel, rWristRel, lShoulderV, rShoulderV, hipsOffset, gestures, gestureScores);

    const pose: HumanoidPoseData = {
      bones,
      hipsOffset,
      blendshapes,
    };

    return {
      t,
      pose,
      gestures,
      gestureScores,
      rawPose2d: input.pose2d,
      rawFace2d: input.face2d,
      rawLeftHand2d: input.leftHand2d,
      rawRightHand2d: input.rightHand2d,
      confidence,
    };
  }

  private detectGestures(
    bs: Record<string, number>,
    lWrist: THREE.Vector3,
    rWrist: THREE.Vector3,
    lShoulder: THREE.Vector3,
    rShoulder: THREE.Vector3,
    hipsOffset: [number, number, number],
    out: Record<MocapGestureName, boolean>,
    scores: Record<MocapGestureName, number>,
  ): void {
    // Facial expressions
    const smile = ((bs['mouthSmileLeft'] ?? 0) + (bs['mouthSmileRight'] ?? 0)) * 0.5;
    scores.smile = clamp(smile, 0, 1);
    out.smile = smile > 0.42;

    const jaw = bs['jawOpen'] ?? 0;
    scores.jawOpen = clamp(jaw, 0, 1);
    out.jawOpen = jaw > 0.35;

    const blinkL = bs['eyeBlinkLeft'] ?? 0;
    const blinkR = bs['eyeBlinkRight'] ?? 0;
    scores.blinkLeft = clamp(blinkL, 0, 1);
    scores.blinkRight = clamp(blinkR, 0, 1);
    out.blinkLeft = blinkL > 0.55;
    out.blinkRight = blinkR > 0.55;

    const brow = Math.max(bs['browInnerUp'] ?? 0, ((bs['browOuterUpLeft'] ?? 0) + (bs['browOuterUpRight'] ?? 0)) * 0.5);
    scores.browRaise = clamp(brow, 0, 1);
    out.browRaise = brow > 0.45;

    // Hands up (both wrists above shoulders)
    const handsUpScore = clamp((Math.min(lWrist.y, rWrist.y) - 0.08) / 0.25, 0, 1);
    scores.handsUp = handsUpScore;
    out.handsUp = handsUpScore > 0.5;

    // T-pose (wrists level with shoulders and extended wide)
    const lOut = lWrist.x > 0.35 && Math.abs(lWrist.y) < 0.22;
    const rOut = rWrist.x < -0.35 && Math.abs(rWrist.y) < 0.22;
    scores.tPose = lOut && rOut ? 1 : 0;
    out.tPose = lOut && rOut;

    // Crouch / Jump from calibrated hip vertical offset
    scores.crouch = clamp(-hipsOffset[1] / 0.24, 0, 1);
    out.crouch = hipsOffset[1] < -0.14;
    scores.jump = clamp(hipsOffset[1] / 0.22, 0, 1);
    out.jump = hipsOffset[1] > 0.14;

    // Torso lean from shoulder tilt
    const shDeltaY = lShoulder.y - rShoulder.y;
    scores.leanLeft = clamp(-shDeltaY / 0.14, 0, 1);
    scores.leanRight = clamp(shDeltaY / 0.14, 0, 1);
    out.leanLeft = shDeltaY < -0.09;
    out.leanRight = shDeltaY > 0.09;

    // Temporal gestures: wave, headNod, headShake, punch
    if (this.history.length >= 6) {
      let lSpan = 0;
      let rSpan = 0;
      let pitchSpan = 0;
      let yawSpan = 0;
      let minLX = Infinity, maxLX = -Infinity;
      let minRX = Infinity, maxRX = -Infinity;
      let minPitch = Infinity, maxPitch = -Infinity;
      let minYaw = Infinity, maxYaw = -Infinity;
      for (const h of this.history) {
        if (h.lWristX < minLX) minLX = h.lWristX;
        if (h.lWristX > maxLX) maxLX = h.lWristX;
        if (h.rWristX < minRX) minRX = h.rWristX;
        if (h.rWristX > maxRX) maxRX = h.rWristX;
        if (h.headPitch < minPitch) minPitch = h.headPitch;
        if (h.headPitch > maxPitch) maxPitch = h.headPitch;
        if (h.headYaw < minYaw) minYaw = h.headYaw;
        if (h.headYaw > maxYaw) maxYaw = h.headYaw;
      }
      lSpan = maxLX - minLX;
      rSpan = maxRX - minRX;
      pitchSpan = maxPitch - minPitch;
      yawSpan = maxYaw - minYaw;

      scores.waveLeft = lWrist.y > 0.05 ? clamp((lSpan - 0.14) / 0.25, 0, 1) : 0;
      out.waveLeft = scores.waveLeft > 0.5;
      scores.waveRight = rWrist.y > 0.05 ? clamp((rSpan - 0.14) / 0.25, 0, 1) : 0;
      out.waveRight = scores.waveRight > 0.5;

      scores.headNod = clamp((pitchSpan - 0.22) / 0.3, 0, 1);
      out.headNod = pitchSpan > 0.32 && pitchSpan > yawSpan * 1.2;

      scores.headShake = clamp((yawSpan - 0.3) / 0.35, 0, 1);
      out.headShake = yawSpan > 0.42 && yawSpan > pitchSpan * 1.2;

      // Forward punch velocity (+Z toward camera)
      const recent = this.history[this.history.length - 1]!;
      const prev = this.history[Math.max(0, this.history.length - 5)]!;
      const dt = Math.max(0.05, recent.t - prev.t);
      const lVelZ = (recent.lWristZ - prev.lWristZ) / dt;
      const rVelZ = (recent.rWristZ - prev.rWristZ) / dt;
      scores.punchLeft = clamp((lVelZ - 0.9) / 1.2, 0, 1);
      out.punchLeft = lVelZ > 1.35 && lWrist.z > 0.25;
      scores.punchRight = clamp((rVelZ - 0.9) / 1.2, 0, 1);
      out.punchRight = rVelZ > 1.35 && rWrist.z > 0.25;
    }
  }
}

function swapLeftRightName(key: string): string {
  if (key.endsWith('Left')) return `${key.slice(0, -4)}Right`;
  if (key.endsWith('Right')) return `${key.slice(0, -5)}Left`;
  return key;
}

/** Suppress unused constant lint while keeping UP available for extensions. */
export const MOCAP_UP_AXIS = UP;
