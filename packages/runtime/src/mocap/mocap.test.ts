import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { OneEuroFilter } from './filters';
import { MocapRetargeter } from './retarget';
import { MocapClipPlayer, sampleMocapClip } from './player';
import { MocapClipSchema, type Landmark3D } from './types';
import { buildDemoMocapFrame } from './tracker';
import { MocapHub } from './hub';
import { ProceduralHumanoidAvatar, defaultEnvironment3D, makeMesh3D, makeTransform3D } from '../render3d';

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
    // Mirror mode swaps Left/Right eyeBlink
    expect(frame.pose.blendshapes?.eyeBlinkRight).toBeCloseTo(0.9, 2);
    expect(frame.gestures.smile).toBe(true);
    expect(frame.gestures.jawOpen).toBe(true);
    expect(frame.gestures.handsUp).toBe(true);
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

  it('provides valid 3D component defaults', () => {
    const t3 = makeTransform3D({ x: 3, y: 1, z: 4 });
    const m3 = makeMesh3D({ shape: 'humanoid' });
    const env = defaultEnvironment3D();
    expect(t3.sx).toBe(1);
    expect(m3.humanoid).toBeDefined();
    expect(env.enabled).toBe(true);
  });
});
