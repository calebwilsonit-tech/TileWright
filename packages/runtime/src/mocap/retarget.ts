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
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  MOUTH_LEFT: 9,
  MOUTH_RIGHT: 10,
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
  /** Optional 21-point 3D metric hand landmarks from MediaPipe HandLandmarker.worldLandmarks. */
  leftHandWorld?: Landmark3D[];
  rightHandWorld?: Landmark3D[];
  mirror: boolean;
  upperBodyOnly: boolean;
  smoothing: number;
  /** Head rotation & lean gain (0.5..3.0, default 1.35). */
  headSensitivity?: number;
  /** Enable scale-normalized forward/back & side-to-side depth tracking (default true). */
  depthTracking?: boolean;
  /** Forward/back arm depth amplification via foreshortening reconstruction (0.5..2.5, default 1.65). */
  armDepthGain?: number;
  /** Anti-jitter stability strength (0..1, default 0.6). */
  stability?: number;
}

interface CalibrationState {
  hipY: number;
  hipX: number;
  refScale: number;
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
  private readonly rawLimbQuats = new Map<HumanoidBoneName, THREE.Quaternion>();
  private readonly bsFilters = new Map<string, OneEuroFilter>();
  private calibration: CalibrationState | null = null;
  private lastHeadEuler = new THREE.Euler();
  private lastHipY = 0.55;
  private lastHipX = 0.5;
  private lastRefScale = 0.24;
  private readonly hipFilterX = new OneEuroFilter(1.6, 0.2);
  private readonly hipFilterY = new OneEuroFilter(1.6, 0.2);
  private readonly hipFilterZ = new OneEuroFilter(1.4, 0.22);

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
    this.rawLimbQuats.clear();
    this.bsFilters.clear();
    this.hipFilterX.reset();
    this.hipFilterY.reset();
    this.hipFilterZ.reset();
    this.history.length = 0;
  }

  /** Capture the user's current relaxed posture & distance as neutral zero offset. */
  calibrateNeutral(): void {
    this.calibration = {
      hipY: this.lastHipY,
      hipX: this.lastHipX,
      refScale: Math.max(0.04, this.lastRefScale),
      headPitch: this.lastHeadEuler.x,
      headYaw: this.lastHeadEuler.y,
      headRoll: this.lastHeadEuler.z,
    };
  }

  clearCalibration(): void {
    this.calibration = null;
  }

  private smoothBone(
    name: HumanoidBoneName,
    q: THREE.Quaternion,
    t: number,
    smoothing: number,
    stability = 0.6,
    confidence = 1,
  ): THREE.Quaternion {
    let s = this.boneSmoothers.get(name);
    if (!s) {
      s = new QuatSmoother();
      this.boneSmoothers.set(name, s);
    }
    return s.filter(q, t, { smoothing, stability, confidence });
  }

  /**
   * Reconstruct true forward/back Z-depth for an arm (shoulder -> elbow -> wrist) by fusing:
   * 1) MediaPipe world Z + 2D relative Z (pose2d.z is negative when reaching toward camera!)
   * 2) 2D Foreshortening Law: when an arm reaches forward/back, its 2D projected length shrinks
   *    relative to apparent shoulder width, revealing exact |dZ| = sqrt(L^2 - len2D^2)!
   */
  private enhanceArmDepth(
    vS: THREE.Vector3,
    vE: THREE.Vector3,
    vW: THREE.Vector3,
    s2: Landmark3D | undefined,
    e2: Landmark3D | undefined,
    w2: Landmark3D | undefined,
    shoulderW2d: number,
    depthGain: number,
  ): void {
    if (depthGain <= 0.05) return;
    const ref2d = Math.max(0.06, shoulderW2d);

    // Upper arm: expected 2D length ~ 0.88 * shoulderWidth
    const uVec = vE.clone().sub(vS);
    const uLen3 = Math.max(0.18, uVec.length());
    let uZ = uVec.z * depthGain;
    if (s2 && e2) {
      const len2d = Math.hypot(e2.x - s2.x, e2.y - s2.y);
      const ratio = clamp(len2d / (ref2d * 0.88), 0, 1);
      const foreshortZ = Math.sqrt(Math.max(0, 1 - ratio * ratio)) * uLen3;
      // pose2d.z is negative when closer to camera -> forward (+Z in avatar space)
      const z2dCue = -(e2.z - s2.z);
      const signHint = z2dCue * 2.2 + uVec.z;
      // Default to forward reach when strongly foreshortened in front of torso
      const dirSign = signHint >= -0.04 ? 1 : -1;
      const blendedMag = Math.max(Math.abs(uZ), foreshortZ * 0.85 * Math.min(1.35, depthGain * 0.72));
      uZ = dirSign * clamp(blendedMag, 0, uLen3 * 0.98);
    }
    vE.z = vS.z + uZ;

    // Forearm: expected 2D length ~ 0.80 * shoulderWidth
    const fVec = vW.clone().sub(vE);
    const fLen3 = Math.max(0.16, fVec.length());
    let fZ = fVec.z * depthGain;
    if (e2 && w2) {
      const len2d = Math.hypot(w2.x - e2.x, w2.y - e2.y);
      const ratio = clamp(len2d / (ref2d * 0.8), 0, 1);
      const foreshortZ = Math.sqrt(Math.max(0, 1 - ratio * ratio)) * fLen3;
      const z2dCue = -(w2.z - e2.z);
      const signHint = z2dCue * 2.5 + fVec.z;
      const dirSign = signHint >= -0.03 ? 1 : -1;
      const blendedMag = Math.max(Math.abs(fZ), foreshortZ * 0.92 * Math.min(1.4, depthGain * 0.78));
      fZ = dirSign * clamp(blendedMag, 0, fLen3 * 0.99);
    }
    vW.z = vE.z + fZ;
  }

  /**
   * Calibrate MediaPipe's compressed [0.15..0.55] ARKit blendshape scores into expressive [0..1] weights
   * with a small resting noise floor and smooth concave gain so smiles, brows, jaw, and blinks read clearly.
   */
  private calibrateBlendshape(name: string, rawVal: number): number {
    const v = clamp(rawVal, 0, 1);
    const floor = 0.02;
    if (v <= floor) return 0;
    const norm = (v - floor) / (1 - floor);
    const power = name.startsWith('eyeBlink') ? 1.45 : name === 'jawOpen' ? 1.5 : name.startsWith('eyeLook') ? 1.35 : 1.6;
    return clamp(1 - Math.pow(1 - norm, power), 0, 1);
  }

  private smoothBlendshape(name: string, val: number, t: number, smoothing: number): number {
    const calibrated = this.calibrateBlendshape(name, val);
    if (smoothing <= 0.01) return calibrated;
    const isFast = name.startsWith('eyeBlink') || name === 'jawOpen' || name.startsWith('eyeWide');
    const minCutoff = (isFast ? 3.2 : 1.8) + (1 - smoothing) * (isFast ? 7.5 : 5.5);
    const beta = isFast ? 0.65 : 0.35;
    let f = this.bsFilters.get(name);
    if (!f) {
      f = new OneEuroFilter(minCutoff, beta);
      this.bsFilters.set(name, f);
    } else {
      f.minCutoff = minCutoff;
      f.beta = beta;
    }
    return clamp(f.filter(calibrated, t), 0, 1);
  }

  /**
   * Solve true 3-DOF hand orientation (palm up/down/camera/sideways + forearm pronation twist)
   * AND all 15 individual finger bones from MediaPipe's 21-point HandLandmarker landmarks.
   */
  private solveHandAndFingers(
    side: 'left' | 'right',
    handWorld: Landmark3D[] | undefined,
    hand2d: Landmark3D[] | undefined,
    mirror: boolean,
    t: number,
    smoothing: number,
    stability: number,
    worldQuats: Map<HumanoidBoneName, THREE.Quaternion>,
    bones: Partial<Record<HumanoidBoneName, QuatTuple>>,
  ): void {
    const lms = handWorld && handWorld.length >= 21 ? handWorld : hand2d && hand2d.length >= 21 ? hand2d : null;
    if (!lms) return;
    const isWorld = Boolean(handWorld && handWorld.length >= 21);
    const pt = (idx: number): THREE.Vector3 => {
      const lm = lms[idx]!;
      return isWorld
        ? this.lmToVec(lm, mirror)
        : new THREE.Vector3(mirror ? -(lm.x - 0.5) : lm.x - 0.5, -(lm.y - 0.5), -lm.z);
    };

    const vWrist = pt(0);
    const vIndexMcp = pt(5);
    const vMidMcp = pt(9);
    const vPinkyMcp = pt(17);

    // Canonical hand basis: Y = wrist-up (opposite of hand->middle), Z = pinky->index (thumb-side forward), X = Y x Z.
    const up = vWrist.clone().sub(vMidMcp);
    const across = vIndexMcp.clone().sub(vPinkyMcp);
    if (up.lengthSq() < 1e-8 || across.lengthSq() < 1e-8) return;
    up.normalize();
    const xAxis = new THREE.Vector3().crossVectors(up, across);
    if (xAxis.lengthSq() < 1e-8) return;
    xAxis.normalize();
    const zAxis = new THREE.Vector3().crossVectors(xAxis, up).normalize();
    const handTargetWorldQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, up, zAxis));

    const lowerArmName: HumanoidBoneName = side === 'left' ? 'leftLowerArm' : 'rightLowerArm';
    const handName: HumanoidBoneName = side === 'left' ? 'leftHand' : 'rightHand';
    let forearmWorldQ = worldQuats.get(lowerArmName)?.clone() ?? new THREE.Quaternion();

    // Smooth 3-DOF hand orientation first (full spike-rejection & smoothing), then share 40% of the smoothed Y-twist onto lowerArm.
    const handLocalRaw = forearmWorldQ.clone().invert().multiply(handTargetWorldQ).normalize();
    const handSmoothed = this.smoothBone(handName, handLocalRaw, t, smoothing * 0.55, stability * 0.45, 0.95);
    let finalHandLocal = handSmoothed.clone();

    if (bones[lowerArmName]) {
      const twistSq = handSmoothed.y * handSmoothed.y + handSmoothed.w * handSmoothed.w;
      if (twistSq > 1e-6) {
        const twistQ = new THREE.Quaternion(0, handSmoothed.y, 0, handSmoothed.w).normalize();
        if (twistQ.w < 0) twistQ.set(-twistQ.x, -twistQ.y, -twistQ.z, -twistQ.w);
        const partialTwist = new THREE.Quaternion().slerp(twistQ, 0.4);
        const prevForearmLocal = new THREE.Quaternion(...bones[lowerArmName]!);
        const twistedForearmLocal = prevForearmLocal.multiply(partialTwist).normalize();
        bones[lowerArmName] = toQuatTuple(twistedForearmLocal);
        forearmWorldQ = forearmWorldQ.multiply(partialTwist).normalize();
        worldQuats.set(lowerArmName, forearmWorldQ);
        finalHandLocal = partialTwist.clone().invert().multiply(handSmoothed).normalize();
      }
    }

    bones[handName] = toQuatTuple(finalHandLocal);
    const handWorldQ = forearmWorldQ.clone().multiply(finalHandLocal).normalize();
    worldQuats.set(handName, handWorldQ);

    // Solve all 5 fingers (3 phalanges each = 15 bones per hand) in parent-bone space.
    const S = side === 'left' ? 'left' : 'right';
    const chains: [HumanoidBoneName, number, number][][] = [
      [
        [`${S}ThumbMetacarpal` as HumanoidBoneName, 1, 2],
        [`${S}ThumbProximal` as HumanoidBoneName, 2, 3],
        [`${S}ThumbDistal` as HumanoidBoneName, 3, 4],
      ],
      [
        [`${S}IndexProximal` as HumanoidBoneName, 5, 6],
        [`${S}IndexIntermediate` as HumanoidBoneName, 6, 7],
        [`${S}IndexDistal` as HumanoidBoneName, 7, 8],
      ],
      [
        [`${S}MiddleProximal` as HumanoidBoneName, 9, 10],
        [`${S}MiddleIntermediate` as HumanoidBoneName, 10, 11],
        [`${S}MiddleDistal` as HumanoidBoneName, 11, 12],
      ],
      [
        [`${S}RingProximal` as HumanoidBoneName, 13, 14],
        [`${S}RingIntermediate` as HumanoidBoneName, 14, 15],
        [`${S}RingDistal` as HumanoidBoneName, 15, 16],
      ],
      [
        [`${S}LittleProximal` as HumanoidBoneName, 17, 18],
        [`${S}LittleIntermediate` as HumanoidBoneName, 18, 19],
        [`${S}LittleDistal` as HumanoidBoneName, 19, 20],
      ],
    ];

    for (const chain of chains) {
      let parentW = handWorldQ;
      for (const [boneName, a, b] of chain) {
        const dirW = pt(b).sub(pt(a));
        if (dirW.lengthSq() < 1e-8) continue;
        dirW.normalize();
        const dirInParent = dirW.applyQuaternion(parentW.clone().invert()).normalize();
        const localQ = new THREE.Quaternion().setFromUnitVectors(DOWN, dirInParent);
        const smoothed = this.smoothBone(boneName, localQ, t, smoothing * 0.4, stability * 0.35, 0.95);
        bones[boneName] = toQuatTuple(smoothed);
        parentW = parentW.clone().multiply(smoothed).normalize();
      }
    }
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
    let hipCenter2dY: number;
    let hipCenter2dX: number;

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
      const stability = input.stability ?? 0.6;
      const armDepthGain = input.armDepthGain ?? 1.65;
      const hipsVis = Math.min(pw[iLH]?.visibility ?? 0.8, pw[iRH]?.visibility ?? 0.8);
      const hipsWorldQ = this.smoothBone('hips', new THREE.Quaternion().setFromRotationMatrix(hipsMat), t, smoothing, stability, Math.max(0.5, hipsVis));
      worldQuats.set('hips', hipsWorldQ);
      bones.hips = toQuatTuple(hipsWorldQ);

      // Spine & Chest: split upper torso twist/lean cleanly
      const shLeft = vLS.clone().sub(vRS).normalize();
      const chestFwd = new THREE.Vector3().crossVectors(shLeft, spineDir).normalize();
      const chestLeftOrtho = new THREE.Vector3().crossVectors(spineDir, chestFwd).normalize();
      const chestMat = new THREE.Matrix4().makeBasis(chestLeftOrtho, spineDir, chestFwd);
      const chestTargetWorldQ = new THREE.Quaternion().setFromRotationMatrix(chestMat);
      const torsoDelta = hipsWorldQ.clone().invert().multiply(chestTargetWorldQ);
      const spineLocal = this.smoothBone('spine', new THREE.Quaternion().slerp(torsoDelta, 0.45), t, smoothing, stability, 0.9);
      const chestLocal = this.smoothBone('chest', new THREE.Quaternion().slerp(torsoDelta, 0.55), t, smoothing, stability, 0.9);
      bones.spine = toQuatTuple(spineLocal);
      bones.chest = toQuatTuple(chestLocal);
      const chestWorldQ = hipsWorldQ.clone().multiply(spineLocal).multiply(chestLocal);
      worldQuats.set('chest', chestWorldQ);

      // Enhance forward/back arm depth perception using 2D foreshortening + pose2d.z!
      const p2 = input.pose2d;
      const shW2d = p2 && p2[iLS] && p2[iRS] ? Math.hypot(p2[iLS]!.x - p2[iRS]!.x, p2[iLS]!.y - p2[iRS]!.y) : 0.24;
      this.enhanceArmDepth(vLS, vLE, vLW, p2?.[iLS], p2?.[iLE], p2?.[iLW], shW2d, armDepthGain);
      this.enhanceArmDepth(vRS, vRE, vRW, p2?.[iRS], p2?.[iRE], p2?.[iRW], shW2d, armDepthGain);
      lWristRel = vLW.clone().sub(vLS);
      rWristRel = vRW.clone().sub(vRS);

      // Continuity-preserving limb swing solver: eliminates the 180° overhead singularity flip & gates by visibility!
      const solveLimb = (
        name: HumanoidBoneName,
        parentWorldQ: THREE.Quaternion,
        fromV: THREE.Vector3,
        toV: THREE.Vector3,
        jointConf: number,
        restAxis = DOWN,
      ): THREE.Quaternion => {
        const dirWorld = toV.clone().sub(fromV);
        if (dirWorld.lengthSq() < 1e-6) {
          const prevSmoothed = this.boneSmoothers.get(name)?.current ?? new THREE.Quaternion();
          bones[name] = toQuatTuple(prevSmoothed);
          return parentWorldQ.clone().multiply(prevSmoothed);
        }
        dirWorld.normalize();
        const dirInParent = dirWorld.clone().applyQuaternion(parentWorldQ.clone().invert()).normalize();

        // Compute minimal swing from previous bone direction so overhead arms NEVER flip 180°!
        let localQ: THREE.Quaternion;
        const prevRaw = this.rawLimbQuats.get(name);
        if (prevRaw) {
          const prevDir = restAxis.clone().applyQuaternion(prevRaw).normalize();
          const dot = prevDir.dot(dirInParent);
          if (dot > -0.985) {
            const delta = new THREE.Quaternion().setFromUnitVectors(prevDir, dirInParent);
            localQ = delta.multiply(prevRaw).normalize();
          } else {
            localQ = new THREE.Quaternion().setFromUnitVectors(restAxis, dirInParent);
          }
        } else {
          localQ = new THREE.Quaternion().setFromUnitVectors(restAxis, dirInParent);
        }
        // Gently anchor toward minimal twist when well away from the 180° antipode so limbs don't wind up
        if (restAxis.dot(dirInParent) > -0.82) {
          const directQ = new THREE.Quaternion().setFromUnitVectors(restAxis, dirInParent);
          if (localQ.dot(directQ) < 0) directQ.set(-directQ.x, -directQ.y, -directQ.z, -directQ.w);
          localQ.slerp(directQ, 0.22).normalize();
        }
        this.rawLimbQuats.set(name, localQ.clone());

        const smoothed = this.smoothBone(name, localQ, t, smoothing, stability, jointConf);
        bones[name] = toQuatTuple(smoothed);
        const wq = parentWorldQ.clone().multiply(smoothed);
        worldQuats.set(name, wq);
        return wq;
      };

      const confOf = (a: number, b: number): number => Math.min(pw[a]?.visibility ?? 0.9, pw[b]?.visibility ?? 0.9);

      // Arms (with visibility gating + enhanced forward/back depth!).
      // Skip 2-DOF pose wrist->index hand solve when 21-point HandLandmarker data is present so it never collides on the same QuatSmoother.
      const hasLeftHand3D = Boolean((input.leftHandWorld && input.leftHandWorld.length >= 21) || (input.leftHand2d && input.leftHand2d.length >= 21));
      const hasRightHand3D = Boolean((input.rightHandWorld && input.rightHandWorld.length >= 21) || (input.rightHand2d && input.rightHand2d.length >= 21));
      const lUpperW = solveLimb('leftUpperArm', chestWorldQ, vLS, vLE, confOf(iLS, iLE));
      const lLowerW = solveLimb('leftLowerArm', lUpperW, vLE, vLW, confOf(iLE, iLW));
      if (!hasLeftHand3D) solveLimb('leftHand', lLowerW, vLW, vLI, confOf(iLW, iLI));

      const rUpperW = solveLimb('rightUpperArm', chestWorldQ, vRS, vRE, confOf(iRS, iRE));
      const rLowerW = solveLimb('rightLowerArm', rUpperW, vRE, vRW, confOf(iRE, iRW));
      if (!hasRightHand3D) solveLimb('rightHand', rLowerW, vRW, vRI, confOf(iRW, iRI));

      // Legs (skip or keep neutral when upperBodyOnly is enabled)
      if (!upperBodyOnly) {
        const legVisL = Math.min(pw[iLK]?.visibility ?? 0, pw[iLA]?.visibility ?? 0);
        const legVisR = Math.min(pw[iRK]?.visibility ?? 0, pw[iRA]?.visibility ?? 0);
        if (legVisL > 0.35) {
          const lThighW = solveLimb('leftUpperLeg', hipsWorldQ, vLH, vLK, confOf(iLH, iLK));
          const lShinW = solveLimb('leftLowerLeg', lThighW, vLK, vLA, confOf(iLK, iLA));
          solveLimb('leftFoot', lShinW, vLA, vLF, confOf(iLA, iLF), FORWARD);
        }
        if (legVisR > 0.35) {
          const rThighW = solveLimb('rightUpperLeg', hipsWorldQ, vRH, vRK, confOf(iRH, iRK));
          const rShinW = solveLimb('rightLowerLeg', rThighW, vRK, vRA, confOf(iRK, iRA));
          solveLimb('rightFoot', rShinW, vRA, vRF, confOf(iRA, iRF), FORWARD);
        }
      }

      // Root hip / body side-to-side (X), vertical (Y), and forward/back depth (Z) from 2D scale-normalized landmarks!
      // Works reliably whether sitting close (shoulders/head) OR standing far back across the room!
      if (input.pose2d && input.pose2d.length >= 25) {
        const p2 = input.pose2d;
        const hipsVis = Math.min(p2[MP.LEFT_HIP]?.visibility ?? 0, p2[MP.RIGHT_HIP]?.visibility ?? 0);
        const lSh2 = p2[MP.LEFT_SHOULDER]!;
        const rSh2 = p2[MP.RIGHT_SHOULDER]!;
        const shoulderWidth2d = Math.hypot(lSh2.x - rSh2.x, lSh2.y - rSh2.y);

        // Use hips if clearly visible; otherwise fall back to shoulder midpoint (great for seated/close-up tracking)
        if (hipsVis > 0.35 && !upperBodyOnly) {
          hipCenter2dY = ((p2[MP.LEFT_HIP]?.y ?? 0.55) + (p2[MP.RIGHT_HIP]?.y ?? 0.55)) * 0.5;
          hipCenter2dX = ((p2[MP.LEFT_HIP]?.x ?? 0.5) + (p2[MP.RIGHT_HIP]?.x ?? 0.5)) * 0.5;
        } else {
          hipCenter2dY = (lSh2.y + rSh2.y) * 0.5;
          hipCenter2dX = (lSh2.x + rSh2.x) * 0.5;
        }

        const curScale = Math.max(0.05, shoulderWidth2d);
        this.lastHipY = hipCenter2dY;
        this.lastHipX = hipCenter2dX;
        this.lastRefScale = curScale;

        // Auto-capture baseline distance & center on the first confident frame so it works immediately from ANY distance!
        if (!this.calibration && curScale > 0.06) {
          this.calibration = {
            hipY: hipCenter2dY,
            hipX: hipCenter2dX,
            refScale: curScale,
            headPitch: 0,
            headYaw: 0,
            headRoll: 0,
          };
        }

        const baseY = this.calibration?.hipY ?? hipCenter2dY;
        const baseX = this.calibration?.hipX ?? 0.5;
        const baseScale = Math.max(0.05, this.calibration?.refScale ?? curScale);
        // Normalize X & Y movement by apparent shoulder width so moving 0.3m side-to-side feels identical whether close OR far!
        const scaleNorm = 0.28 / baseScale;
        const rawDx = clamp((mirror ? baseX - hipCenter2dX : hipCenter2dX - baseX) * 1.45 * scaleNorm, -1.2, 1.2);
        const rawDy = clamp((baseY - hipCenter2dY) * 1.25 * scaleNorm, -0.5, 0.65);
        // Apparent shoulder width ratio -> smooth forward/back depth translation!
        const depthRatio = (curScale - baseScale) / baseScale;
        const rawDz = input.depthTracking !== false ? clamp(depthRatio * 1.35, -1.0, 1.1) : 0;

        hipsOffset = [
          this.hipFilterX.filter(rawDx, t),
          this.hipFilterY.filter(rawDy, t),
          this.hipFilterZ.filter(rawDz, t),
        ];
      }

      // Distance-independent 3-DOF Head Tracking fallback (works from 1ft to 15ft away even when FaceLandmarker drops out!)
      if (!input.faceMatrix && input.pose2d && input.pose2d.length >= 11) {
        const p2 = input.pose2d;
        const nose = p2[MP.NOSE];
        const lEye = p2[MP.LEFT_EYE];
        const rEye = p2[MP.RIGHT_EYE];
        const lEar = p2[MP.LEFT_EAR];
        const rEar = p2[MP.RIGHT_EAR];
        const mL = p2[MP.MOUTH_LEFT];
        const mR = p2[MP.MOUTH_RIGHT];

        if (nose && lEye && rEye && lEar && rEar) {
          const earMidX = (lEar.x + rEar.x) * 0.5;
          const earMidY = (lEar.y + rEar.y) * 0.5;
          const eyeMidY = (lEye.y + rEye.y) * 0.5;
          const mouthMidY = mL && mR ? (mL.y + mR.y) * 0.5 : nose.y + Math.abs(nose.y - eyeMidY) * 0.8;
          const earSpan = Math.max(0.015, Math.hypot(lEar.x - rEar.x, lEar.y - rEar.y));
          const eyeSpan = Math.max(0.01, Math.hypot(lEye.x - rEye.x, lEye.y - rEye.y));

          // Side-to-side Yaw: nose displacement between left and right ears works accurately at ANY distance!
          const rawYawNorm = (nose.x - earMidX) / (earSpan * 0.5);
          const sens = input.headSensitivity ?? 1.35;
          const yaw = clamp((mirror ? -rawYawNorm : rawYawNorm) * 0.95 * sens, -1.25, 1.25);

          // Forward/Back Pitch (nodding up/down): nose vertical ratio between eye-line, ear-line & mouth + 3D world nose depth
          const faceHeight = Math.max(0.015, Math.abs(mouthMidY - eyeMidY));
          const verticalRatio = (nose.y - earMidY) / Math.max(eyeSpan, faceHeight);
          let pitch = clamp((verticalRatio - 0.12) * 1.15 * sens, -0.85, 0.85);
          // Blend in 3D world nose-to-ear vertical tilt when poseWorld is present
          if (pw[MP.NOSE] && pw[MP.LEFT_EAR] && pw[MP.RIGHT_EAR]) {
            const vNose = this.lmToVec(pw[MP.NOSE]!, mirror);
            const earW = this.lmToVec(pw[MP.LEFT_EAR]!, mirror).add(this.lmToVec(pw[MP.RIGHT_EAR]!, mirror)).multiplyScalar(0.5);
            const dV = vNose.sub(earW);
            const worldPitch = Math.atan2(-dV.y, Math.max(0.04, dV.z));
            pitch = clamp(pitch * 0.65 + worldPitch * 0.35 * sens, -0.9, 0.9);
          }

          // Head Roll (ear-to-shoulder side tilt)
          const rawRoll = Math.atan2(lEye.y - rEye.y, lEye.x - rEye.x);
          // Wrap near 0 since in 2D image lEye.x > rEye.x for facing camera
          const rollAdj = Math.atan2(Math.sin(rawRoll), Math.cos(rawRoll));
          const roll = clamp((mirror ? rollAdj : -rollAdj) * 0.9 * sens, -0.75, 0.75);

          this.lastHeadEuler.set(pitch, yaw, roll, 'YXZ');
          const cal = this.calibration;
          const adjEuler = new THREE.Euler(
            pitch - (cal?.headPitch ?? 0),
            yaw - (cal?.headYaw ?? 0),
            roll - (cal?.headRoll ?? 0),
            'YXZ',
          );
          const fullHeadQ = new THREE.Quaternion().setFromEuler(adjEuler);
          const neckQ = this.smoothBone('neck', new THREE.Quaternion().slerp(fullHeadQ, 0.35), t, smoothing * 0.7);
          const headQ = this.smoothBone('head', new THREE.Quaternion().slerp(fullHeadQ, 0.65), t, smoothing * 0.65);
          bones.neck = toQuatTuple(neckQ);
          bones.head = toQuatTuple(headQ);
        }
      }
    }

    // 3. Precision 3-DOF Head Rotation from MediaPipe FaceLandmarker 4x4 matrix (with distance auto-gain!)
    if (input.faceMatrix && input.faceMatrix.length >= 16) {
      const m = new THREE.Matrix4().fromArray(input.faceMatrix);
      const rawQ = new THREE.Quaternion().setFromRotationMatrix(m);
      const e = new THREE.Euler().setFromQuaternion(rawQ, 'YXZ');
      const sens = input.headSensitivity ?? 1.35;

      // Also track close-up head translation when body pose isn't visible (seated webcam only!)
      if (!input.poseWorld && input.face2d && input.face2d.length > 263) {
        const lEye = input.face2d[33]!;
        const rEye = input.face2d[263]!;
        const nose = input.face2d[1]!;
        const faceScale = Math.max(0.03, Math.hypot(lEye.x - rEye.x, lEye.y - rEye.y));
        this.lastHipX = nose.x;
        this.lastHipY = nose.y;
        this.lastRefScale = faceScale;
        if (!this.calibration) {
          this.calibration = { hipY: nose.y, hipX: nose.x, refScale: faceScale, headPitch: 0, headYaw: 0, headRoll: 0 };
        }
        const baseScale = Math.max(0.03, this.calibration.refScale);
        const dx = clamp((mirror ? this.calibration.hipX - nose.x : nose.x - this.calibration.hipX) * 1.4, -0.9, 0.9);
        const dy = clamp((this.calibration.hipY - nose.y) * 1.1, -0.45, 0.45);
        const dz = input.depthTracking !== false ? clamp(((faceScale - baseScale) / baseScale) * 1.15, -0.85, 0.95) : 0;
        hipsOffset = [this.hipFilterX.filter(dx, t), this.hipFilterY.filter(dy, t), this.hipFilterZ.filter(dz, t)];
      }

      // Convert MediaPipe camera face euler to avatar head local euler with responsive gain.
      // Both MediaPipe facialTransformationMatrixes and avatar head bones are right-handed (+Y up, +Z forward):
      // looking up tilts +Z toward +Y (negative X), looking down tilts +Z toward -Y (positive X);
      // tilting head toward viewer-left (-X) rotates +Y toward -X (+Z rotation), which mirrors to -e.z when mirror=true.
      const pitch = clamp(e.x * sens, -0.95, 0.95);
      const yaw = clamp((mirror ? -e.y : e.y) * sens, -1.25, 1.25);
      const roll = clamp((mirror ? -e.z : e.z) * sens, -0.85, 0.85);
      this.lastHeadEuler.set(pitch, yaw, roll, 'YXZ');

      const cal = this.calibration;
      const adjEuler = new THREE.Euler(
        pitch - (cal?.headPitch ?? 0),
        yaw - (cal?.headYaw ?? 0),
        roll - (cal?.headRoll ?? 0),
        'YXZ',
      );
      const fullHeadQ = new THREE.Quaternion().setFromEuler(adjEuler);
      const neckQ = this.smoothBone('neck', new THREE.Quaternion().slerp(fullHeadQ, 0.38), t, smoothing * 0.7);
      const headQ = this.smoothBone('head', new THREE.Quaternion().slerp(fullHeadQ, 0.68), t, smoothing * 0.65);
      bones.neck = toQuatTuple(neckQ);
      bones.head = toQuatTuple(headQ);
      confidence = Math.max(confidence, 0.9);
    }

    // 3b. Full 3-DOF hand orientation & 30 individual finger bones from MediaPipe HandLandmarker
    const handStability = input.stability ?? 0.6;
    if (input.leftHandWorld || input.leftHand2d) {
      this.solveHandAndFingers('left', input.leftHandWorld, input.leftHand2d, mirror, t, smoothing, handStability, worldQuats, bones);
    }
    if (input.rightHandWorld || input.rightHand2d) {
      this.solveHandAndFingers('right', input.rightHandWorld, input.rightHand2d, mirror, t, smoothing, handStability, worldQuats, bones);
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
      const lSpan = maxLX - minLX;
      const rSpan = maxRX - minRX;
      const pitchSpan = maxPitch - minPitch;
      const yawSpan = maxYaw - minYaw;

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
