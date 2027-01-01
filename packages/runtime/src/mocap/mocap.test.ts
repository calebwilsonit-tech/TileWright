import { afterEach, describe, expect, it, vi } from 'vitest';
import { FaceLandmarker, FilesetResolver, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import * as THREE from 'three';
import { OneEuroFilter, QuatSmoother } from './filters';
import { MocapRetargeter } from './retarget';
import { MocapClipPlayer, mergeMocapClips, sampleMocapClip } from './player';
import { clipLoopSeam, detectBestLoopWindow, makeSeamlessLoopClip, poseDistance, trimAndLoopMocapClip, trimMocapClip } from './postprocess';
import { ANIMATION_TEMPLATES, POSE_PRESETS, eulerPoseToHumanoidPose, humanoidPoseToEulerPose, keyframesToMocapClip, mirrorEulerPose } from './poses';
import { MocapClipSchema, type Landmark3D } from './types';
import { MocapTracker, buildDemoMocapFrame, type VideoTrackStats } from './tracker';
import { MocapHub } from './hub';
import { AVATAR_PRESETS, GltfHumanoidAdapter, ProceduralHumanoidAvatar, defaultEnvironment3D, makeMesh3D, makeTransform3D } from '../render3d';

function makeStandingLandmarks(): Landmark3D[] {
  const lms: Landmark3D[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.99 }));
  // MediaPipe world coordinates: +Y is DOWN, +X is viewer-right, -Z is toward camera
  lms[0] = { x: 0, y: -0.68, z: -0.1, visibility: 0.99 }; // nose
  lms[7] = { x: 0.08, y: -0.68, z: 0.02, visibility: 0.99 }; // left ear
  lms[8] = { x: -0.08, y: -0.68, z: 0.02, visibility: 0.99 }; // right ear
  lms[11] = { x: 0.2, y: -0.45, z: 0, visibility: 0.99 }; // left shoulder
  lms[12] = { x: -0.2, y: -0.45, z: 0, visibility: 0.99 }; // right shoulder
  lms[13] = { x: 0.24, y: -0.18, z: 0, visibility: 0.99 }; // left elbow
  lms[14] = { x: -0.24, y: -0.18, z: 0, visibility: 0.99 }; // right elbow
  lms[15] = { x: 0.26, y: 0.08, z: -0.05, visibility: 0.99 }; // left wrist
  lms[16] = { x: -0.26, y: 0.08, z: -0.05, visibility: 0.99 }; // right wrist
  lms[19] = { x: 0.27, y: 0.16, z: -0.06, visibility: 0.99 }; // left index
  lms[20] = { x: -0.27, y: 0.16, z: -0.06, visibility: 0.99 }; // right index
  lms[23] = { x: 0.11, y: 0, z: 0, visibility: 0.99 }; // left hip
  lms[24] = { x: -0.11, y: 0, z: 0, visibility: 0.99 }; // right hip
  lms[25] = { x: 0.11, y: 0.42, z: 0, visibility: 0.99 }; // left knee
  lms[26] = { x: -0.11, y: 0.42, z: 0, visibility: 0.99 }; // right knee
  lms[27] = { x: 0.11, y: 0.84, z: 0, visibility: 0.99 }; // left ankle
  lms[28] = { x: -0.11, y: 0.84, z: 0, visibility: 0.99 }; // right ankle
  lms[31] = { x: 0.11, y: 0.86, z: -0.15, visibility: 0.99 }; // left foot
  lms[32] = { x: -0.11, y: 0.86, z: -0.15, visibility: 0.99 }; // right foot
  return lms;
}

describe('OneEuroFilter', () => {
  it('smooths noisy signal while tracking rapid steps', () => {
    const f = new OneEuroFilter(1.2, 0.2);
    const out1 = f.filter(0, 0);
    const out2 = f.filter(0.05, 1 / 30);
    const out3 = f.filter(-0.04, 2 / 30);
    expect(out1).toBe(0);
    expect(Math.abs(out2)).toBeLessThan(0.05);
    expect(Math.abs(out3)).toBeLessThan(0.04);

    // Big step responds quickly
    const jump = f.filter(1.0, 3 / 30);
    expect(jump).toBeGreaterThan(0.25);
  });

  it('rejects 1-frame AI glitch spikes and holds pose steady when joint confidence drops', () => {
    const qs = new QuatSmoother();
    const neutral = new THREE.Quaternion();
    const glitch = new THREE.Quaternion().setFromEuler(new THREE.Euler(2.1, 0, 0)); // sudden 120° glitch!

    qs.filter(neutral, 0, { smoothing: 0.4, stability: 0.7, confidence: 0.95 });
    // Single-frame glitch spike should be rejected!
    const afterGlitch = qs.filter(glitch, 1 / 30, { smoothing: 0.4, stability: 0.7, confidence: 0.95 });
    expect(afterGlitch.angleTo(neutral)).toBeLessThan(0.05);

    // Low-confidence occluded joint should hold steady!
    const lowConf = qs.filter(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.8, 0, 0)), 2 / 30, {
      smoothing: 0.4,
      stability: 0.7,
      confidence: 0.2,
    });
    expect(lowConf.angleTo(neutral)).toBeLessThan(0.05);
  });
});

describe('Arm Forward/Back Foreshortening Depth & 3D Keyframe Animator', () => {
  it('reconstructs forward arm reach (Z-depth) when pointing toward the webcam', () => {
    const retargeter = new MocapRetargeter();
    const pw = makeStandingLandmarks();
    // Simulate pointing right arm straight forward toward camera: small 2D shoulder-to-elbow-to-wrist length + negative pose2d.z!
    pw[14] = { x: -0.2, y: -0.44, z: -0.1, visibility: 0.95 }; // right elbow slightly forward
    pw[16] = { x: -0.2, y: -0.44, z: -0.22, visibility: 0.95 }; // right wrist forward

    const p2: Landmark3D[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.95 }));
    p2[11] = { x: 0.62, y: 0.4, z: 0, visibility: 0.95 }; // shoulder width = 0.24
    p2[12] = { x: 0.38, y: 0.4, z: 0, visibility: 0.95 };
    // Right elbow & wrist heavily foreshortened right over shoulder in 2D with negative z (closer to camera!)
    p2[14] = { x: 0.38, y: 0.42, z: -0.18, visibility: 0.95 };
    p2[16] = { x: 0.38, y: 0.43, z: -0.35, visibility: 0.95 };
    p2[23] = { x: 0.58, y: 0.7, z: 0, visibility: 0.95 };
    p2[24] = { x: 0.42, y: 0.7, z: 0, visibility: 0.95 };

    const frame = retargeter.retarget({
      t: 0.1,
      poseWorld: pw,
      pose2d: p2,
      mirror: false,
      upperBodyOnly: true,
      smoothing: 0,
      stability: 0,
      armDepthGain: 1.7,
    });

    // Right upper arm should rotate strongly forward (+Z direction from rest DOWN (0,-1,0))!
    const qArm = new THREE.Quaternion(...frame.pose.bones.rightUpperArm!);
    const armDir = new THREE.Vector3(0, -1, 0).applyQuaternion(qArm);
    expect(armDir.z).toBeGreaterThan(0.65);
  });

  it('compiles 3D keyframe animations (Aim Rifle, Walk) into valid MocapClips and round-trips poses', () => {
    const clip = keyframesToMocapClip('rifle-fire', ANIMATION_TEMPLATES.aimFireRifle!.keyframes, { loop: true });
    expect(clip.frames.length).toBe(4);
    expect(clip.duration).toBeGreaterThan(0.5);

    const sampled = sampleMocapClip(clip, 0.14);
    expect(sampled.bones.rightUpperArm).toBeDefined();

    // Round-trip Euler -> Quaternion -> Euler for Webcam Pose Stamping
    const rifleQ = eulerPoseToHumanoidPose(POSE_PRESETS.aimRifle!.pose);
    const backEuler = humanoidPoseToEulerPose(rifleQ);
    expect(Math.abs(backEuler.bones.rightUpperArm![0] - POSE_PRESETS.aimRifle!.pose.bones.rightUpperArm![0])).toBeLessThan(4);

    // Mirror pose swaps left and right arm rotations cleanly
    const mirrored = mirrorEulerPose(POSE_PRESETS.aimPistol!.pose);
    expect(mirrored.bones.leftUpperArm![0]).toBe(POSE_PRESETS.aimPistol!.pose.bones.rightUpperArm![0]);
  });
});

describe('MocapRetargeter & Gestures', () => {
  it('retargets 33 3D body landmarks + 52 face blendshapes and detects smile & handsUp', () => {
    const retargeter = new MocapRetargeter();
    const lms = makeStandingLandmarks();
    // Raise both wrists high above shoulders (-Y is up in MediaPipe!)
    lms[13] = { x: 0.35, y: -0.65, z: 0, visibility: 0.99 };
    lms[15] = { x: 0.35, y: -0.92, z: 0, visibility: 0.99 };
    lms[14] = { x: -0.35, y: -0.65, z: 0, visibility: 0.99 };
    lms[16] = { x: -0.35, y: -0.92, z: 0, visibility: 0.99 };

    const frame = retargeter.retarget({
      t: 0.1,
      poseWorld: lms,
      faceBlendshapes: {
        mouthSmileLeft: 0.85,
        mouthSmileRight: 0.8,
        jawOpen: 0.6,
        eyeBlinkLeft: 0.9,
      },
      mirror: true,
      upperBodyOnly: false,
      smoothing: 0,
    });

    expect(frame.pose.bones.hips).toBeDefined();
    expect(frame.pose.bones.leftUpperArm).toBeDefined();
    expect(frame.pose.bones.rightUpperArm).toBeDefined();
    expect(frame.pose.bones.leftUpperLeg).toBeDefined();
    // Mirror mode swaps Left/Right eyeBlink (calibrated curve boosts 0.9 -> ~0.96 while staying <= 1.0)
    expect(frame.pose.blendshapes?.eyeBlinkRight).toBeGreaterThan(0.88);
    expect(frame.pose.blendshapes?.eyeBlinkRight).toBeLessThanOrEqual(1);
    expect(frame.gestures.smile).toBe(true);
    expect(frame.gestures.jawOpen).toBe(true);
    expect(frame.gestures.handsUp).toBe(true);
  });

  it('tracks side-to-side yaw, forward/back pitch, and depth lean even from far away without FaceLandmarker', () => {
    const retargeter = new MocapRetargeter();
    const pw = makeStandingLandmarks();

    // Neutral far-away frame (apparent shoulder width = 0.14 = ~3m away from camera!)
    const makePose2d = (noseOffsetX: number, noseOffsetY: number, scale: number, centerX = 0.5): Landmark3D[] => {
      const p2: Landmark3D[] = Array.from({ length: 33 }, () => ({ x: centerX, y: 0.5, z: 0, visibility: 0.99 }));
      p2[0] = { x: centerX + noseOffsetX, y: 0.25 + noseOffsetY, z: 0, visibility: 0.99 }; // nose
      p2[2] = { x: centerX + scale * 0.1, y: 0.23, z: 0, visibility: 0.99 }; // left eye
      p2[5] = { x: centerX - scale * 0.1, y: 0.23, z: 0, visibility: 0.99 }; // right eye
      p2[7] = { x: centerX + scale * 0.22, y: 0.24, z: 0, visibility: 0.99 }; // left ear
      p2[8] = { x: centerX - scale * 0.22, y: 0.24, z: 0, visibility: 0.99 }; // right ear
      p2[9] = { x: centerX + scale * 0.08, y: 0.28, z: 0, visibility: 0.99 };
      p2[10] = { x: centerX - scale * 0.08, y: 0.28, z: 0, visibility: 0.99 };
      p2[11] = { x: centerX + scale * 0.5, y: 0.36, z: 0, visibility: 0.99 }; // left shoulder
      p2[12] = { x: centerX - scale * 0.5, y: 0.36, z: 0, visibility: 0.99 }; // right shoulder
      p2[23] = { x: centerX + scale * 0.3, y: 0.62, z: 0, visibility: 0.99 };
      p2[24] = { x: centerX - scale * 0.3, y: 0.62, z: 0, visibility: 0.99 };
      return p2;
    };

    // Frame 1: auto-calibrates neutral distance & center
    retargeter.retarget({
      t: 0.0,
      poseWorld: pw,
      pose2d: makePose2d(0, 0, 0.14, 0.5),
      mirror: true,
      upperBodyOnly: false,
      smoothing: 0,
      headSensitivity: 1.5,
      depthTracking: true,
    });

    // Frame 2: turn head strongly to the side, lean closer (+scale), and shift right
    const moved = retargeter.retarget({
      t: 0.1,
      poseWorld: pw,
      pose2d: makePose2d(0.028, 0.025, 0.2, 0.58),
      mirror: true,
      upperBodyOnly: false,
      smoothing: 0,
      headSensitivity: 1.5,
      depthTracking: true,
    });

    expect(moved.pose.bones.head).toBeDefined();
    const headEuler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(...moved.pose.bones.head!), 'YXZ');
    expect(Math.abs(headEuler.y)).toBeGreaterThan(0.25); // crisp side-to-side head yaw even at 3m!
    expect(moved.pose.hipsOffset![2]).toBeGreaterThan(0.15); // forward depth Z tracking!
    expect(Math.abs(moved.pose.hipsOffset![0])).toBeGreaterThan(0.1); // side-to-side X tracking!
  });

  it('tilts avatar head UP when looking up and DOWN when looking down via MediaPipe faceMatrix', () => {
    // In MediaPipe's right-handed camera frame (+Y up, +Z toward camera), looking UP tilts +Z toward +Y (negative X rotation)
    // and looking DOWN tilts +Z toward -Y (positive X rotation). The avatar head shares (+Y up, +Z forward).
    const gazeFromFrame = (frame: ReturnType<MocapRetargeter['retarget']>): THREE.Vector3 => {
      const qNeck = new THREE.Quaternion(...frame.pose.bones.neck!);
      const qHead = new THREE.Quaternion(...frame.pose.bones.head!);
      return new THREE.Vector3(0, 0, 1).applyQuaternion(qNeck.multiply(qHead));
    };

    for (const mirror of [true, false]) {
      const retargeter = new MocapRetargeter();
      const lookUpMat = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-0.35, 0, 0, 'YXZ')).elements;
      const upFrame = retargeter.retarget({
        t: 0.1,
        faceMatrix: lookUpMat,
        mirror,
        upperBodyOnly: true,
        smoothing: 0,
        headSensitivity: 1.0,
      });
      expect(gazeFromFrame(upFrame).y).toBeGreaterThan(0.25);

      const lookDownMat = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.35, 0, 0, 'YXZ')).elements;
      const downFrame = retargeter.retarget({
        t: 0.2,
        faceMatrix: lookDownMat,
        mirror,
        upperBodyOnly: true,
        smoothing: 0,
        headSensitivity: 1.0,
      });
      expect(gazeFromFrame(downFrame).y).toBeLessThan(-0.25);
    }

    // Verify pose2d/poseWorld fallback agrees in pitch sign when faceMatrix is absent.
    const fb = new MocapRetargeter();
    const pwUp = makeStandingLandmarks();
    pwUp[0] = { x: 0, y: -0.74, z: -0.1, visibility: 0.99 }; // nose higher than ears (-Y is up in MediaPipe)
    const p2Up: Landmark3D[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }));
    p2Up[0] = { x: 0.5, y: 0.19, z: 0, visibility: 0.99 };
    p2Up[2] = { x: 0.52, y: 0.22, z: 0, visibility: 0.99 };
    p2Up[5] = { x: 0.48, y: 0.22, z: 0, visibility: 0.99 };
    p2Up[7] = { x: 0.54, y: 0.24, z: 0, visibility: 0.99 };
    p2Up[8] = { x: 0.46, y: 0.24, z: 0, visibility: 0.99 };
    p2Up[9] = { x: 0.515, y: 0.27, z: 0, visibility: 0.99 };
    p2Up[10] = { x: 0.485, y: 0.27, z: 0, visibility: 0.99 };
    const fbUp = fb.retarget({ t: 0.1, poseWorld: pwUp, pose2d: p2Up, mirror: true, upperBodyOnly: true, smoothing: 0 });
    expect(gazeFromFrame(fbUp).y).toBeGreaterThan(0.15);
  });

  it('tilts avatar head roll in the matching direction for both mirror modes, boosts subtle face expressions, and solves 3-DOF hand orientation + individual fingers', () => {
    // 1. Head roll: tilting head toward viewer-left (-X) rotates +Y toward -X (+Z in MediaPipe).
    // With mirror=true, avatar head tilts toward viewer-left (+X in avatar space -> -Z rotation -> top vector x > 0).
    // With mirror=false, avatar head tilts toward avatar's right shoulder (-X in avatar space -> +Z rotation -> top vector x < 0).
    const topFromFrame = (frame: ReturnType<MocapRetargeter['retarget']>): THREE.Vector3 => {
      const qNeck = new THREE.Quaternion(...frame.pose.bones.neck!);
      const qHead = new THREE.Quaternion(...frame.pose.bones.head!);
      return new THREE.Vector3(0, 1, 0).applyQuaternion(qNeck.multiply(qHead));
    };
    const tiltViewerLeft = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0, 0, 0.35, 'YXZ')).elements;
    const mirrorRoll = new MocapRetargeter().retarget({ t: 0.1, faceMatrix: tiltViewerLeft, mirror: true, upperBodyOnly: true, smoothing: 0, headSensitivity: 1 });
    expect(topFromFrame(mirrorRoll).x).toBeGreaterThan(0.25);
    const unmirrorRoll = new MocapRetargeter().retarget({ t: 0.1, faceMatrix: tiltViewerLeft, mirror: false, upperBodyOnly: true, smoothing: 0, headSensitivity: 1 });
    expect(topFromFrame(unmirrorRoll).x).toBeLessThan(-0.25);

    // 2. Perceptual expression calibration wakes up subtle MediaPipe scores while keeping neutral at 0.
    const exprFrame = new MocapRetargeter().retarget({
      t: 0.1,
      faceBlendshapes: { mouthSmileLeft: 0.35, jawOpen: 0.3, browInnerUp: 0.01 },
      mirror: false,
      upperBodyOnly: true,
      smoothing: 0,
    });
    expect(exprFrame.pose.blendshapes?.mouthSmileLeft).toBeGreaterThan(0.45);
    expect(exprFrame.pose.blendshapes?.jawOpen).toBeGreaterThan(0.38);
    expect(exprFrame.pose.blendshapes?.browInnerUp).toBe(0);

    // 3. 3-DOF hand orientation + individual finger control (curled index finger vs straight middle finger).
    const makeHandWorld = (palmTowardCamera: boolean, curlIndex: boolean): Landmark3D[] => {
      const h: Landmark3D[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
      if (palmTowardCamera) {
        // Right hand raised with palm facing camera (mirror=true -> avatar left hand):
        // fingers point UP (-Y in MediaPipe), thumb/index toward viewer-right (+X in MediaPipe).
        h[0] = { x: 0, y: 0, z: 0 }; // wrist
        h[1] = { x: 0.03, y: -0.02, z: -0.01 };
        h[2] = { x: 0.05, y: -0.04, z: -0.01 };
        h[3] = { x: 0.06, y: -0.06, z: -0.01 };
        h[4] = { x: 0.07, y: -0.08, z: -0.01 };
        // Index
        h[5] = { x: 0.03, y: -0.08, z: 0 };
        h[6] = curlIndex ? { x: 0.03, y: -0.08, z: -0.04 } : { x: 0.03, y: -0.12, z: 0 };
        h[7] = curlIndex ? { x: 0.03, y: -0.05, z: -0.04 } : { x: 0.03, y: -0.15, z: 0 };
        h[8] = curlIndex ? { x: 0.03, y: -0.04, z: -0.01 } : { x: 0.03, y: -0.18, z: 0 };
        // Middle (straight)
        h[9] = { x: 0.0, y: -0.09, z: 0 };
        h[10] = { x: 0.0, y: -0.13, z: 0 };
        h[11] = { x: 0.0, y: -0.16, z: 0 };
        h[12] = { x: 0.0, y: -0.19, z: 0 };
        // Ring (straight)
        h[13] = { x: -0.02, y: -0.085, z: 0 };
        h[14] = { x: -0.02, y: -0.125, z: 0 };
        h[15] = { x: -0.02, y: -0.155, z: 0 };
        h[16] = { x: -0.02, y: -0.18, z: 0 };
        // Little (straight)
        h[17] = { x: -0.04, y: -0.075, z: 0 };
        h[18] = { x: -0.04, y: -0.11, z: 0 };
        h[19] = { x: -0.04, y: -0.135, z: 0 };
        h[20] = { x: -0.04, y: -0.155, z: 0 };
      } else {
        // Hand pointing straight down, palm facing inward (canonical rest).
        h[0] = { x: 0, y: 0, z: 0 };
        h[5] = { x: 0, y: 0.08, z: -0.03 };
        h[9] = { x: 0, y: 0.09, z: 0 };
        h[17] = { x: 0, y: 0.08, z: 0.03 };
      }
      return h;
    };

    const handRetarget = new MocapRetargeter();
    const openCam = handRetarget.retarget({
      t: 0.1,
      leftHandWorld: makeHandWorld(true, true),
      mirror: true,
      upperBodyOnly: true,
      smoothing: 0,
      stability: 0,
    });
    expect(openCam.pose.bones.leftHand).toBeDefined();
    expect(openCam.pose.bones.leftIndexProximal).toBeDefined();
    expect(openCam.pose.bones.leftMiddleProximal).toBeDefined();

    // Left hand canonical palm normal is (-1, 0, 0) -> when palm faces camera, rotated palm normal points toward +Z!
    const qHandCam = new THREE.Quaternion(...openCam.pose.bones.leftHand!);
    const palmNormal = new THREE.Vector3(-1, 0, 0).applyQuaternion(qHandCam);
    expect(palmNormal.z).toBeGreaterThan(0.85);

    // Index finger curled strongly while middle finger stays nearly straight!
    const qIdx = new THREE.Quaternion(...openCam.pose.bones.leftIndexProximal!);
    const qMid = new THREE.Quaternion(...openCam.pose.bones.leftMiddleProximal!);
    expect(qIdx.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.9);
    expect(qMid.angleTo(new THREE.Quaternion())).toBeLessThan(0.25);

    // 4. Live-tracking integration: poseWorld + leftHandWorld together with default smoothing/stability
    // must NOT collide on the same QuatSmoother or reject palm-facing-camera orientation!
    const liveRetarget = new MocapRetargeter();
    const pw = makeStandingLandmarks();
    const handCam = makeHandWorld(true, true);
    let lastLive = openCam;
    for (let i = 0; i < 12; i++) {
      lastLive = liveRetarget.retarget({
        t: (i + 1) / 30,
        poseWorld: pw,
        leftHandWorld: handCam,
        mirror: true,
        upperBodyOnly: true,
        smoothing: 0.45,
        stability: 0.6,
      });
    }
    const qHips = new THREE.Quaternion(...lastLive.pose.bones.hips!);
    const qSpine = new THREE.Quaternion(...lastLive.pose.bones.spine!);
    const qChest = new THREE.Quaternion(...lastLive.pose.bones.chest!);
    const qLUpper = new THREE.Quaternion(...lastLive.pose.bones.leftUpperArm!);
    const qLLower = new THREE.Quaternion(...lastLive.pose.bones.leftLowerArm!);
    const qLHand = new THREE.Quaternion(...lastLive.pose.bones.leftHand!);
    const liveHandWorldQ = qHips.multiply(qSpine).multiply(qChest).multiply(qLUpper).multiply(qLLower).multiply(qLHand);
    const livePalmNormal = new THREE.Vector3(-1, 0, 0).applyQuaternion(liveHandWorldQ);
    expect(livePalmNormal.z).toBeGreaterThan(0.75);
  });

  it('builds all 6 stylized avatar presets and auto-normalizes oversized imported GLTF models', () => {
    for (const preset of Object.values(AVATAR_PRESETS)) {
      const av = new ProceduralHumanoidAvatar(preset.appearance);
      const demo = buildDemoMocapFrame(0.5);
      av.applyPose(demo.pose);
      av.dispose();
    }

    // Oversized 180-unit centimeter-scale model floating at y = 50 -> auto-normalized to ~1.76m grounded at y = 0!
    const huge = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(60, 180, 40), new THREE.MeshStandardMaterial());
    mesh.position.set(25, 140, -10);
    huge.add(mesh);

    const adapter = new GltfHumanoidAdapter(huge);
    adapter.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(adapter.root);
    const size = new THREE.Vector3();
    box.getSize(size);
    expect(size.y).toBeCloseTo(1.76, 1);
    expect(Math.abs(box.min.y)).toBeLessThan(0.05);
    adapter.dispose();
  });

  it('applies pose cleanly to ProceduralHumanoidAvatar without NaN', () => {
    const avatar = new ProceduralHumanoidAvatar();
    const demo = buildDemoMocapFrame(1.25);
    avatar.applyPose(demo.pose);
    avatar.root.updateMatrixWorld(true);
    avatar.root.traverse((obj) => {
      expect(Number.isFinite(obj.position.x)).toBe(true);
      expect(Number.isFinite(obj.quaternion.w)).toBe(true);
    });
    avatar.dispose();
  });
});

describe('MocapClip sampling, Zod schema & MocapHub', () => {
  it('validates clip JSON and interpolates bones + blendshapes smoothly', () => {
    const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0));
    const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2, 0));
    const clip = MocapClipSchema.parse({
      name: 'wave-hello',
      fps: 30,
      duration: 1.0,
      loop: true,
      trimStart: 0,
      trimEnd: 1.0,
      frames: [
        { t: 0, bones: { head: [q0.x, q0.y, q0.z, q0.w] }, blendshapes: { jawOpen: 0 } },
        { t: 1, bones: { head: [q1.x, q1.y, q1.z, q1.w] }, blendshapes: { jawOpen: 1 } },
      ],
    });

    const mid = sampleMocapClip(clip, 0.5);
    expect(mid.blendshapes?.jawOpen).toBeCloseTo(0.5, 3);
    const qMid = new THREE.Quaternion(...mid.bones.head!);
    const euler = new THREE.Euler().setFromQuaternion(qMid);
    expect(euler.y).toBeCloseTo(Math.PI / 4, 2);

    const player = new MocapClipPlayer(clip, true);
    const stepped = player.step(0.25);
    expect(stepped.blendshapes?.jawOpen).toBeCloseTo(0.25, 2);

    const hub = new MocapHub();
    hub.registerClip(clip);
    expect(hub.listClipNames()).toEqual(['wave-hello']);
    expect(hub.playClipOnEntity(42, 'wave-hello')).toBe(true);
    expect(hub.stepEntityClip(42, 0.5)?.blendshapes?.jawOpen).toBeCloseTo(0.5, 2);
  });

  it('merges separate Body-Only and Face+Voice clips and supports layered one-off monologue playback', () => {
    const qArm = new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.2, 0, 0));
    const qHead = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.4, 0));

    const bodyClip = MocapClipSchema.parse({
      name: 'body-aim',
      captureMode: 'body',
      fps: 30,
      duration: 1.0,
      hasBody: true,
      hasFace: false,
      loop: true,
      frames: [
        { t: 0, bones: { rightUpperArm: [qArm.x, qArm.y, qArm.z, qArm.w] } },
        { t: 1, bones: { rightUpperArm: [qArm.x, qArm.y, qArm.z, qArm.w] } },
      ],
    });

    const faceClip = MocapClipSchema.parse({
      name: 'monologue-1',
      captureMode: 'face',
      fps: 30,
      duration: 2.0,
      hasBody: false,
      hasFace: true,
      loop: false,
      audioAsset: 'assets/audio/monologue-1.webm',
      frames: [
        { t: 0, bones: { head: [qHead.x, qHead.y, qHead.z, qHead.w] }, blendshapes: { jawOpen: 0.1 } },
        { t: 1, bones: { head: [qHead.x, qHead.y, qHead.z, qHead.w] }, blendshapes: { jawOpen: 0.85 } },
        { t: 2, bones: { head: [qHead.x, qHead.y, qHead.z, qHead.w] }, blendshapes: { jawOpen: 0.05 } },
      ],
    });

    // 1. Offline merge of Body + Face + Voice audio
    const merged = mergeMocapClips(bodyClip, faceClip, {
      name: 'aim-and-speak',
      faceOffset: 0.2,
      loopBodyToMatch: true,
      faceControlsHead: true,
    });
    expect(merged.captureMode).toBe('full');
    expect(merged.audioAsset).toBe('assets/audio/monologue-1.webm');
    expect(merged.duration).toBeCloseTo(2.2, 1);
    const midPose = sampleMocapClip(merged, 1.2, false);
    expect(midPose.bones.rightUpperArm).toBeDefined();
    expect(midPose.bones.head).toBeDefined();
    expect(midPose.blendshapes?.jawOpen).toBeGreaterThan(0.75);

    // 2. Runtime dual-layer playback: looping Body + one-off Face monologue overlay
    const hub = new MocapHub();
    hub.registerClip(bodyClip);
    hub.registerClip(faceClip);
    hub.playLayeredOnEntity(99, { bodyClip: 'body-aim', faceClip: 'monologue-1', bodyLoop: true, faceLoop: false, playAudio: false });
    expect(hub.isFaceVoicePlaying(99)).toBe(true);
    const speakingPose = hub.stepEntityClip(99, 1.0)!;
    expect(speakingPose.bones.rightUpperArm).toBeDefined();
    expect(speakingPose.blendshapes?.jawOpen).toBeCloseTo(0.85, 2);

    // Finish the one-off monologue -> face overlay ends automatically while body keeps running!
    hub.stepEntityClip(99, 1.2);
    expect(hub.isFaceVoicePlaying(99)).toBe(false);
    const afterDone = hub.stepEntityClip(99, 0.2)!;
    expect(afterDone.bones.rightUpperArm).toBeDefined();

    // Non-looping body clip releases registration & stops supplying poses once finished
    const oneshotBody = { ...bodyClip, name: 'body-oneshot', loop: false, duration: 0.5, trimEnd: 0.5 };
    hub.registerClip(oneshotBody);
    hub.playClipOnEntity(101, 'body-oneshot', { loop: false, playAudio: false });
    expect(hub.getEntityClipName(101)).toBe('body-oneshot');
    expect(hub.stepEntityClip(101, 0.2)?.bones.rightUpperArm).toBeDefined();
    // Advance past end of non-looping clip -> unregisters & returns null so baked animations resume
    expect(hub.stepEntityClip(101, 0.5)).toBeNull();
    expect(hub.getEntityClipName(101)).toBeNull();
    expect(hub.stepEntityClip(101, 0.1)).toBeNull();

    // 3. Verify 3 capture modes on MocapTracker
    const tr = new MocapTracker();
    tr.setCaptureMode('body');
    expect(tr.captureMode).toBe('body');
    expect(tr.options.trackBody).toBe(true);
    expect(tr.options.trackFace).toBe(false);
    tr.setCaptureMode('face');
    expect(tr.captureMode).toBe('face');
    expect(tr.options.trackBody).toBe(false);
    expect(tr.options.trackFace).toBe(true);
    tr.setCaptureMode('full');
    expect(tr.captureMode).toBe('full');
  });

  it('provides valid 3D component defaults', () => {
    const t3 = makeTransform3D({ x: 3, y: 1, z: 4 });
    const m3 = makeMesh3D({ shape: 'humanoid' });
    const env = defaultEnvironment3D();
    expect(t3.sx).toBe(1);
    expect(m3.humanoid).toBeDefined();
    expect(env.enabled).toBe(true);
  });
});

describe('Clip trimming, auto-cycle detection & quaternion SLERP seamless looping', () => {
  const qEuler = (x: number, y: number, z: number): [number, number, number, number] => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
    return [q.x, q.y, q.z, q.w];
  };

  function makeWalkClip(durationSec = 3.0, fps = 30, periodSec = 1.0): ReturnType<typeof MocapClipSchema.parse> {
    const frames = [];
    const total = Math.round(durationSec * fps);
    for (let i = 0; i <= total; i++) {
      const t = Math.round((i / fps) * 1000) / 1000;
      // Lead-in ramp 0..0.4s, clean periodic walk 0.4..2.4s (2 full cycles), cooldown 2.4..3.0s
      const env = t < 0.4 ? t / 0.4 : t > 2.4 ? Math.max(0.2, 1 - (t - 2.4) / 0.6) : 1;
      const phase = ((t - 0.4) / periodSec) * Math.PI * 2;
      const swing = Math.sin(phase) * 0.55 * env;
      const knee = Math.max(0, -Math.cos(phase)) * 0.6 * env;
      const oppKnee = Math.max(0, Math.cos(phase)) * 0.6 * env;
      frames.push({
        t,
        bones: {
          hips: qEuler(0, Math.sin(phase) * 0.1 * env, 0),
          leftUpperLeg: qEuler(swing, 0, 0),
          leftLowerLeg: qEuler(knee, 0, 0),
          rightUpperLeg: qEuler(-swing, 0, 0),
          rightLowerLeg: qEuler(oppKnee, 0, 0),
          leftUpperArm: qEuler(-swing * 0.7, 0, 0.1),
          rightUpperArm: qEuler(swing * 0.7, 0, -0.1),
        },
        hipsOffset: [0, Math.abs(Math.sin(phase)) * 0.04 * env, 0] as [number, number, number],
        blendshapes: { mouthSmileLeft: 0.2 + 0.3 * (0.5 + 0.5 * Math.sin(phase)) },
      });
    }
    return MocapClipSchema.parse({
      name: 'pad-walk',
      captureMode: 'body',
      fps,
      duration: durationSec,
      loop: false,
      trimStart: 0,
      trimEnd: durationSec,
      frames,
    });
  }

  it('trims deterministically to exact [startSec, endSec] bounds and round-trips through JSON + Zod', () => {
    const raw = makeWalkClip(3.0, 30, 1.0);
    const trimmed = trimMocapClip(raw, 0.5, 1.5);
    expect(trimmed.duration).toBeCloseTo(1.0, 3);
    expect(trimmed.trimStart).toBe(0);
    expect(trimmed.trimEnd).toBeCloseTo(1.0, 3);
    expect(trimmed.frames[0]!.t).toBe(0);
    expect(trimmed.frames[trimmed.frames.length - 1]!.t).toBeCloseTo(1.0, 3);
    for (let i = 1; i < trimmed.frames.length; i++) {
      expect(trimmed.frames[i]!.t).toBeGreaterThan(trimmed.frames[i - 1]!.t);
    }
    const roundTripped = MocapClipSchema.parse(JSON.parse(JSON.stringify(trimmed)));
    expect(roundTripped).toEqual(trimmed);
  });

  it('auto-detects a full repeating walk cycle (matching phase velocity, not a half-cycle mirror)', () => {
    const raw = makeWalkClip(3.0, 30, 1.0);
    const win = detectBestLoopWindow(raw, { minDurationSec: 0.4, maxDurationSec: 1.4 });
    const span = win.endSec - win.startSec;
    // Period is 1.0s (a half-cycle is 0.5s with opposite leg velocity — must pick ~1.0s full stride!)
    expect(span).toBeGreaterThan(0.85);
    expect(span).toBeLessThan(1.15);
    expect(win.score).toBeLessThan(0.08);
  });

  it('eliminates start-to-end pose & blendshape discontinuity via quaternion SLERP seamless loop blending', () => {
    // Construct a clip with a stark jump between t=0 and t=1.2
    const frames = [];
    for (let i = 0; i <= 36; i++) {
      const t = Math.round((i / 30) * 1000) / 1000;
      const frac = i / 36;
      frames.push({
        t,
        bones: {
          leftUpperArm: qEuler(-1.1 * frac, 0.3 * frac, 0.1),
          rightUpperLeg: qEuler(0.8 * frac, 0, 0),
          head: qEuler(0, 0.5 * frac, 0),
        },
        hipsOffset: [0, 0.12 * frac, 0] as [number, number, number],
        blendshapes: { jawOpen: 0.9 * frac, mouthSmileLeft: 0.1 + 0.7 * frac },
      });
    }
    const disjoint = MocapClipSchema.parse({ name: 'disjoint', fps: 30, duration: 1.2, loop: false, frames });
    const beforeSeam = clipLoopSeam(disjoint);
    expect(beforeSeam).toBeGreaterThan(0.6);

    const seamless = makeSeamlessLoopClip(disjoint, { crossfadeSec: 0.24 });
    expect(seamless.loop).toBe(true);
    const afterSeam = clipLoopSeam(seamless);
    expect(afterSeam).toBeLessThan(0.005);

    // Sampling right before wrap (t = 1.199) and right after wrap (t = 0.001) must be virtually identical!
    const nearEnd = sampleMocapClip(seamless, 1.195, true);
    const nearStart = sampleMocapClip(seamless, 0.005, true);
    expect(poseDistance(nearEnd, nearStart)).toBeLessThan(0.04);

    // All bone quaternions remain unit length
    for (const f of seamless.frames) {
      for (const q of Object.values(f.bones)) {
        const len = Math.hypot(q[0], q[1], q[2], q[3]);
        expect(len).toBeCloseTo(1, 3);
      }
    }

    // Pipeline with lead-in trim preserves smooth wrap
    const rawWalk = makeWalkClip(3.0, 30, 1.0);
    const res = trimAndLoopMocapClip(rawWalk, { startSec: 0.5, endSec: 1.35, loop: true, crossfadeSec: 0.2 });
    expect(res.loopBlended).toBe(true);
    expect(res.seamBeforeRad).toBeGreaterThan(0.2);
    expect(res.seamAfterRad).toBeLessThan(0.005);
  });

  it('clamps reversed/out-of-range trim bounds strictly within [0, duration] and handles empty or non-finite clips cleanly', () => {
    const clip = makeWalkClip(1.0, 20, 0.5);

    // Reversed [1.0, 0.5] on a 1.0s clip must NEVER extend endSec past 1.0!
    const reversed = trimMocapClip(clip, 1.0, 0.5);
    expect(reversed.duration).toBe(0);
    expect(reversed.trimEnd).toBe(0);
    expect(reversed.frames).toHaveLength(1);

    const reversedPipe = trimAndLoopMocapClip(clip, { startSec: 1.0, endSec: 0.5, loop: true });
    expect(reversedPipe.startSec).toBeLessThanOrEqual(1.0);
    expect(reversedPipe.endSec).toBeLessThanOrEqual(1.0);
    expect(reversedPipe.endSec).toBeGreaterThanOrEqual(reversedPipe.startSec);
    expect(reversedPipe.clip.duration).toBe(0);
    expect(reversedPipe.loopBlended).toBe(false);

    // Tight near-end window [0.98, 0.99] must clamp inside [0, 1.0] without extending to 1.03
    const nearEnd = trimAndLoopMocapClip(clip, { startSec: 0.98, endSec: 0.99, loop: false });
    expect(nearEnd.startSec).toBeCloseTo(0.98, 3);
    expect(nearEnd.endSec).toBeCloseTo(0.99, 3);
    expect(nearEnd.clip.duration).toBeCloseTo(0.01, 3);

    // Empty clip returns valid zero-duration empty clip
    const empty = MocapClipSchema.parse({ name: 'empty', fps: 24, duration: 0, frames: [] });
    const emptyTrim = trimAndLoopMocapClip(empty, { startSec: 0, endSec: 1, loop: true });
    expect(emptyTrim.startSec).toBe(0);
    expect(emptyTrim.endSec).toBe(0);
    expect(emptyTrim.clip.duration).toBe(0);
    expect(emptyTrim.clip.frames).toEqual([]);
    expect(emptyTrim.loopBlended).toBe(false);

    // Non-finite clip.duration (NaN / Infinity) falls back cleanly to frame timestamps
    const nanClip = { ...clip, duration: Number.NaN };
    const nanRes = trimAndLoopMocapClip(nanClip, { startSec: 0.2, endSec: 0.8, loop: false });
    expect(Number.isFinite(nanRes.clip.duration)).toBe(true);
    expect(nanRes.clip.duration).toBeCloseTo(0.6, 3);

    const infClip = { ...clip, duration: Number.POSITIVE_INFINITY };
    const infRes = trimAndLoopMocapClip(infClip, { startSec: 0.2, endSec: 2.5, loop: false });
    expect(Number.isFinite(infRes.endSec)).toBe(true);
    expect(infRes.endSec).toBeLessThanOrEqual(1.0);
  });
});

describe('MocapTracker lazy landmarker loading, seek failure rejection & genuine in-window detections', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('lazily loads face and hand landmarkers on live capture mode changes, deduplicates concurrent loads, and cleans up partial failures', async () => {
    const poseClose = vi.fn();
    const faceClose = vi.fn();
    const handClose = vi.fn();

    vi.spyOn(FilesetResolver, 'forVisionTasks').mockResolvedValue({} as Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>);
    const poseSpy = vi.spyOn(PoseLandmarker, 'createFromOptions').mockResolvedValue({ close: poseClose, detectForVideo: vi.fn() } as unknown as PoseLandmarker);
    const faceSpy = vi.spyOn(FaceLandmarker, 'createFromOptions').mockResolvedValue({ close: faceClose, detectForVideo: vi.fn() } as unknown as FaceLandmarker);
    const handSpy = vi.spyOn(HandLandmarker, 'createFromOptions').mockResolvedValue({ close: handClose, detectForVideo: vi.fn() } as unknown as HandLandmarker);

    // 1. Start in body-only mode: only PoseLandmarker loads
    const tracker = new MocapTracker({ trackBody: true, trackFace: false, trackHands: false });
    await tracker.ensureModelsLoaded();
    expect(poseSpy).toHaveBeenCalledTimes(1);
    expect(faceSpy).toHaveBeenCalledTimes(0);
    expect(handSpy).toHaveBeenCalledTimes(0);

    // 2. Switch live from body-only to face+body -> automatically triggers FaceLandmarker load
    tracker.setCaptureMode('full');
    await vi.waitFor(() => expect(faceSpy).toHaveBeenCalledTimes(1));
    expect(poseSpy).toHaveBeenCalledTimes(1);

    // 3. Concurrent setConfig calls enabling hands deduplicate HandLandmarker creation
    await Promise.all([tracker.setConfig({ trackHands: true }), tracker.setConfig({ trackHands: true })]);
    expect(handSpy).toHaveBeenCalledTimes(1);

    tracker.dispose();
    expect(poseClose).toHaveBeenCalledTimes(1);
    expect(faceClose).toHaveBeenCalledTimes(1);
    expect(handClose).toHaveBeenCalledTimes(1);

    // 4. Parallel load failure closes partially initialized landmarkers so nothing leaks
    const partialPoseClose = vi.fn();
    poseSpy.mockResolvedValueOnce({ close: partialPoseClose, detectForVideo: vi.fn() } as unknown as PoseLandmarker);
    faceSpy.mockRejectedValue(new Error('face model corrupt'));

    const failingTracker = new MocapTracker({ trackBody: true, trackFace: true, trackHands: false });
    await expect(failingTracker.ensureModelsLoaded()).rejects.toThrow('face model corrupt');
    expect(partialPoseClose).toHaveBeenCalledTimes(1);
    failingTracker.dispose();
  });

  function installFakeVideo(behavior: {
    duration: number;
    onSeek: (targetSec: number, emit: (ev: 'seeked' | 'error') => void) => void;
  }) {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake-video');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    const listeners = new Map<string, Set<() => void>>();
    let currentTimeVal = 0;
    const videoEl = {
      muted: false,
      playsInline: false,
      preload: '',
      readyState: 2,
      duration: behavior.duration,
      onloadedmetadata: null as null | (() => void),
      onerror: null as null | (() => void),
      addEventListener(ev: string, fn: () => void) {
        let set = listeners.get(ev);
        if (!set) {
          set = new Set();
          listeners.set(ev, set);
        }
        set.add(fn);
      },
      removeEventListener(ev: string, fn: () => void) {
        listeners.get(ev)?.delete(fn);
      },
      emit(ev: 'seeked' | 'error') {
        for (const fn of [...(listeners.get(ev) ?? [])]) fn();
      },
      get src() {
        return 'blob:fake-video';
      },
      set src(val: string) {
        if (val) {
          queueMicrotask(() => videoEl.onloadedmetadata?.());
        }
      },
      get currentTime() {
        return currentTimeVal;
      },
      set currentTime(t: number) {
        currentTimeVal = t;
        behavior.onSeek(t, (ev) => videoEl.emit(ev));
      },
    };

    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'video') return videoEl;
        throw new Error(`Unexpected element: ${tag}`);
      },
    });
    return { videoEl, createObjectURL, revokeObjectURL };
  }

  it('rejects trackVideoFile on video seek error and seek timeout instead of silently resolving stale frames', async () => {
    vi.spyOn(FilesetResolver, 'forVisionTasks').mockResolvedValue({} as Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>);
    vi.spyOn(PoseLandmarker, 'createFromOptions').mockResolvedValue({
      close: vi.fn(),
      detectForVideo: vi.fn(() => ({ worldLandmarks: [], landmarks: [] })),
    } as unknown as PoseLandmarker);

    // 1. Seek error event rejects
    installFakeVideo({
      duration: 1.0,
      onSeek: (t, emit) => {
        queueMicrotask(() => emit(t > 0.05 ? 'error' : 'seeked'));
      },
    });
    const t1 = new MocapTracker({ trackBody: true, trackFace: false, trackHands: false });
    await expect(t1.trackVideoFile(new Blob([new Uint8Array([1, 2, 3])]), 'broken', undefined, 10)).rejects.toThrow(/decode error/i);
    t1.dispose();

    // 2. Seek timeout rejects
    installFakeVideo({
      duration: 1.0,
      onSeek: (t, emit) => {
        if (t <= 0.05) queueMicrotask(() => emit('seeked'));
        // never emit seeked for t > 0.05 -> timeout!
      },
    });
    const t2 = new MocapTracker({ trackBody: true, trackFace: false, trackHands: false });
    await expect(
      t2.trackVideoFile(new Blob([new Uint8Array([1, 2, 3])]), 'stalled', undefined, 10, { seekTimeoutMs: 30 }),
    ).rejects.toThrow(/Timed out seeking/i);
    t2.dispose();
  });

  it('counts only genuine non-carried-forward detections strictly inside the requested [startSec, endSec] window', async () => {
    const standing = makeStandingLandmarks();
    const detectForVideo = vi.fn((video: { currentTime: number }) => {
      // Detection ONLY during lead-in (t < 1.0s) and NOT inside the requested window [1.0, 1.5]!
      if (video.currentTime < 0.95) {
        return { worldLandmarks: [standing], landmarks: [standing] };
      }
      return { worldLandmarks: [], landmarks: [] };
    });

    vi.spyOn(FilesetResolver, 'forVisionTasks').mockResolvedValue({} as Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>);
    vi.spyOn(PoseLandmarker, 'createFromOptions').mockResolvedValue({
      close: vi.fn(),
      detectForVideo,
    } as unknown as PoseLandmarker);

    installFakeVideo({
      duration: 2.0,
      onSeek: (_t, emit) => queueMicrotask(() => emit('seeked')),
    });

    const tracker = new MocapTracker({ trackBody: true, trackFace: false, trackHands: false });
    let stats: VideoTrackStats | null = null;
    const clip = await tracker.trackVideoFile(new Blob([new Uint8Array([1, 2, 3])]), 'lead-in-only', undefined, 10, {
      startSec: 1.0,
      endSec: 1.5,
      onStats: (s) => {
        stats = s;
      },
    });

    // Even though frames in [1.0, 1.5] carry forward bones from lead-in, genuine in-window detections must be 0!
    expect(clip.frames.some((f) => f.t >= 1.0 && Object.keys(f.bones).length > 0)).toBe(true);
    expect(stats).not.toBeNull();
    expect(stats!.windowFrames).toBeGreaterThan(0);
    expect(stats!.bodyDetections).toBe(0);
    expect(stats!.detectedFrames).toBe(0);

    // Now test genuine detection strictly inside [1.0, 1.5] on exactly 2 timestamps
    detectForVideo.mockImplementation((video: { currentTime: number }) => {
      if (video.currentTime >= 1.15 && video.currentTime <= 1.35) {
        return { worldLandmarks: [standing], landmarks: [standing] };
      }
      return { worldLandmarks: [], landmarks: [] };
    });
    let stats2: VideoTrackStats | null = null;
    await tracker.trackVideoFile(new Blob([new Uint8Array([1, 2, 3])]), 'in-window', undefined, 10, {
      startSec: 1.0,
      endSec: 1.5,
      onStats: (s) => {
        stats2 = s;
      },
    });
    expect(stats2!.bodyDetections).toBe(2);
    expect(stats2!.detectedFrames).toBe(2);
    tracker.dispose();
  });
});
