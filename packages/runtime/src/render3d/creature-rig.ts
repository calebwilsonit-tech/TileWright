import * as THREE from 'three';
import { disposeObject3D } from './humanoid-rig';
import type { CreatureAppearance, CreatureArchetype } from './types';

export type CreatureClipName = 'idle' | 'walk' | 'run' | 'fly';

export const CREATURE_BONES: Record<CreatureArchetype, readonly string[]> = {
  quadruped: [
    'pelvis', 'spine', 'chest', 'neck', 'head', 'jaw',
    'tail1', 'tail2', 'tailTip',
    'frontLeftUpper', 'frontLeftLower', 'frontLeftPaw',
    'frontRightUpper', 'frontRightLower', 'frontRightPaw',
    'backLeftUpper', 'backLeftLower', 'backLeftPaw',
    'backRightUpper', 'backRightLower', 'backRightPaw',
  ],
  avian: [
    'pelvis', 'spine', 'chest', 'neck', 'head', 'beak', 'tail',
    'leftWingShoulder', 'leftWingElbow', 'leftWingTip',
    'rightWingShoulder', 'rightWingElbow', 'rightWingTip',
    'leftLegUpper', 'leftLegLower', 'leftFoot',
    'rightLegUpper', 'rightLegLower', 'rightFoot',
  ],
  arachnid: [
    'cephalothorax', 'abdomen', 'mandibleLeft', 'mandibleRight',
    'leg1LCoxa', 'leg1LFemur', 'leg1LTibia',
    'leg2LCoxa', 'leg2LFemur', 'leg2LTibia',
    'leg3LCoxa', 'leg3LFemur', 'leg3LTibia',
    'leg4LCoxa', 'leg4LFemur', 'leg4LTibia',
    'leg1RCoxa', 'leg1RFemur', 'leg1RTibia',
    'leg2RCoxa', 'leg2RFemur', 'leg2RTibia',
    'leg3RCoxa', 'leg3RFemur', 'leg3RTibia',
    'leg4RCoxa', 'leg4RFemur', 'leg4RTibia',
  ],
};

function makeMat(color: number, roughness = 0.65, metalness = 0.05): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function addPart(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos: [number, number, number] = [0, 0, 0],
  rot: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1],
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(pos[0], pos[1], pos[2]);
  m.rotation.set(rot[0], rot[1], rot[2]);
  m.scale.set(scale[0], scale[1], scale[2]);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/**
 * Articulated procedural non-humanoid 3D creature rig (quadruped, avian, arachnid).
 * Grounded at y = 0, facing +Z, with named bone nodes compatible with ModelAnimator & BoneSocket3D.
 */
export class ProceduralCreatureRig {
  readonly root = new THREE.Group();
  readonly archetype: CreatureArchetype;
  readonly bones = new Map<string, THREE.Object3D>();
  private readonly lowerBones = new Map<string, THREE.Object3D>();
  private readonly restLocal = new Map<THREE.Object3D, { pos: THREE.Vector3; quat: THREE.Quaternion }>();

  constructor(appearance: CreatureAppearance) {
    this.archetype = appearance.archetype;
    this.root.name = `Creature_${appearance.archetype}`;

    const bodyMat = makeMat(appearance.bodyColor, 0.68, 0.05);
    const accentMat = makeMat(appearance.accentColor, 0.6, 0.08);
    const eyeMat = makeMat(appearance.eyeColor, 0.15, 0.1);
    const darkMat = makeMat(0x1f2329, 0.72, 0.08);

    const clamp = (v: number, lo: number, hi: number, fb: number): number =>
      Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
    const scale = clamp(appearance.scale, 0.25, 4, 1);
    const legScale = clamp(appearance.legLength, 0.5, 2, 1);
    const tailScale = clamp(appearance.tailLength, 0.25, 2.5, 1);
    const wingScale = clamp(appearance.wingSpan, 0.5, 2.5, 1);

    if (this.archetype === 'quadruped') {
      this.buildQuadruped(bodyMat, accentMat, eyeMat, darkMat, legScale, tailScale);
    } else if (this.archetype === 'avian') {
      this.buildAvian(bodyMat, accentMat, eyeMat, darkMat, legScale, wingScale);
    } else {
      this.buildArachnid(bodyMat, accentMat, eyeMat, darkMat, legScale);
    }

    if (scale !== 1) {
      this.root.scale.setScalar(scale);
    }

    // Ground the rig cleanly at y = 0
    this.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.root);
    if (!box.isEmpty() && Math.abs(box.min.y) > 1e-4) {
      for (const child of this.root.children) {
        child.position.y -= box.min.y / scale;
      }
    }

    // Snapshot rest transforms for every bone
    for (const bone of this.bones.values()) {
      this.restLocal.set(bone, { pos: bone.position.clone(), quat: bone.quaternion.clone() });
    }
  }

  private bone(name: string, parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Group {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    this.bones.set(name, g);
    this.lowerBones.set(name.toLowerCase(), g);
    return g;
  }

  private buildQuadruped(
    bodyMat: THREE.Material,
    accentMat: THREE.Material,
    eyeMat: THREE.Material,
    darkMat: THREE.Material,
    legScale: number,
    tailScale: number,
  ): void {
    const upperLen = 0.34 * legScale;
    const lowerLen = 0.32 * legScale;
    const hipY = upperLen + lowerLen + 0.08;

    const pelvis = this.bone('pelvis', this.root, 0, hipY, -0.32);
    addPart(pelvis, new THREE.SphereGeometry(0.22, 12, 10), bodyMat, [0, 0, 0], [0, 0, 0], [0.95, 0.9, 1.1]);

    const spine = this.bone('spine', pelvis, 0, 0.03, 0.32);
    addPart(spine, new THREE.CapsuleGeometry(0.19, 0.38, 6, 12), bodyMat, [0, 0, 0], [Math.PI / 2, 0, 0]);
    addPart(spine, new THREE.CapsuleGeometry(0.15, 0.34, 4, 10), accentMat, [0, -0.07, 0.02], [Math.PI / 2, 0, 0]);

    const chest = this.bone('chest', spine, 0, 0.03, 0.32);
    addPart(chest, new THREE.SphereGeometry(0.24, 12, 10), bodyMat, [0, 0, 0], [0, 0, 0], [1.0, 1.0, 1.15]);

    const neck = this.bone('neck', chest, 0, 0.14, 0.18);
    addPart(neck, new THREE.CapsuleGeometry(0.11, 0.22, 5, 10), bodyMat, [0, 0.11, 0.08], [0.45, 0, 0]);

    const head = this.bone('head', neck, 0, 0.22, 0.16);
    addPart(head, new THREE.SphereGeometry(0.16, 12, 10), bodyMat, [0, 0.02, 0.06], [0, 0, 0], [0.9, 0.85, 1.15]);
    addPart(head, new THREE.CapsuleGeometry(0.075, 0.14, 4, 10), accentMat, [0, -0.01, 0.22], [Math.PI / 2, 0, 0]);
    addPart(head, new THREE.SphereGeometry(0.035, 8, 6), darkMat, [0, 0.01, 0.32]);
    // Ears & eyes
    addPart(head, new THREE.ConeGeometry(0.055, 0.14, 6), bodyMat, [-0.1, 0.14, 0.0], [0, 0, 0.25]);
    addPart(head, new THREE.ConeGeometry(0.055, 0.14, 6), bodyMat, [0.1, 0.14, 0.0], [0, 0, -0.25]);
    addPart(head, new THREE.SphereGeometry(0.026, 8, 6), eyeMat, [-0.085, 0.05, 0.17]);
    addPart(head, new THREE.SphereGeometry(0.026, 8, 6), eyeMat, [0.085, 0.05, 0.17]);

    const jaw = this.bone('jaw', head, 0, -0.06, 0.14);
    addPart(jaw, new THREE.BoxGeometry(0.1, 0.04, 0.15), accentMat, [0, 0, 0.07]);

    // 3-segment tail
    const seg = 0.2 * tailScale;
    const tail1 = this.bone('tail1', pelvis, 0, 0.08, -0.2);
    addPart(tail1, new THREE.CapsuleGeometry(0.055, seg, 4, 8), bodyMat, [0, 0.02, -seg * 0.5], [Math.PI / 2 - 0.25, 0, 0]);
    const tail2 = this.bone('tail2', tail1, 0, 0.05, -seg);
    addPart(tail2, new THREE.CapsuleGeometry(0.045, seg, 4, 8), accentMat, [0, 0.02, -seg * 0.5], [Math.PI / 2 - 0.15, 0, 0]);
    const tailTip = this.bone('tailTip', tail2, 0, 0.03, -seg);
    addPart(tailTip, new THREE.ConeGeometry(0.045, seg * 0.9, 6), accentMat, [0, 0, -seg * 0.45], [-Math.PI / 2, 0, 0]);

    // Four 3-segment legs
    const makeLeg = (prefix: string, parent: THREE.Object3D, sideX: number, zOff: number): void => {
      const upper = this.bone(`${prefix}Upper`, parent, sideX, -0.08, zOff);
      addPart(upper, new THREE.CapsuleGeometry(0.068, upperLen * 0.72, 4, 8), bodyMat, [0, -upperLen * 0.5, 0]);
      const lower = this.bone(`${prefix}Lower`, upper, 0, -upperLen, 0);
      addPart(lower, new THREE.CapsuleGeometry(0.05, lowerLen * 0.75, 4, 8), accentMat, [0, -lowerLen * 0.5, 0]);
      const paw = this.bone(`${prefix}Paw`, lower, 0, -lowerLen, 0);
      addPart(paw, new THREE.SphereGeometry(0.065, 8, 6), darkMat, [0, -0.03, 0.03], [0, 0, 0], [0.9, 0.55, 1.3]);
    };
    makeLeg('frontLeft', chest, -0.17, 0.05);
    makeLeg('frontRight', chest, 0.17, 0.05);
    makeLeg('backLeft', pelvis, -0.17, -0.04);
    makeLeg('backRight', pelvis, 0.17, -0.04);
  }

  private buildAvian(
    bodyMat: THREE.Material,
    accentMat: THREE.Material,
    eyeMat: THREE.Material,
    darkMat: THREE.Material,
    legScale: number,
    wingScale: number,
  ): void {
    const legUpper = 0.24 * legScale;
    const legLower = 0.24 * legScale;
    const hipY = legUpper + legLower + 0.06;

    const pelvis = this.bone('pelvis', this.root, 0, hipY, -0.06);
    const spine = this.bone('spine', pelvis, 0, 0.06, 0.08);
    addPart(spine, new THREE.SphereGeometry(0.22, 12, 10), bodyMat, [0, 0.02, 0], [0.35, 0, 0], [0.85, 0.9, 1.3]);

    const chest = this.bone('chest', spine, 0, 0.08, 0.14);
    addPart(chest, new THREE.SphereGeometry(0.18, 12, 10), accentMat, [0, 0, 0.04], [0, 0, 0], [0.9, 0.95, 1.0]);

    const neck = this.bone('neck', chest, 0, 0.16, 0.12);
    addPart(neck, new THREE.CapsuleGeometry(0.075, 0.16, 4, 8), bodyMat, [0, 0.09, 0.03], [0.2, 0, 0]);

    const head = this.bone('head', neck, 0, 0.2, 0.06);
    addPart(head, new THREE.SphereGeometry(0.125, 12, 10), bodyMat, [0, 0.02, 0.02]);
    addPart(head, new THREE.SphereGeometry(0.024, 8, 6), eyeMat, [-0.085, 0.04, 0.08]);
    addPart(head, new THREE.SphereGeometry(0.024, 8, 6), eyeMat, [0.085, 0.04, 0.08]);

    const beak = this.bone('beak', head, 0, 0, 0.12);
    addPart(beak, new THREE.ConeGeometry(0.048, 0.18, 6), accentMat, [0, -0.01, 0.08], [Math.PI / 2 + 0.18, 0, 0]);

    const tail = this.bone('tail', pelvis, 0, 0.02, -0.22);
    addPart(tail, new THREE.BoxGeometry(0.28, 0.03, 0.34), accentMat, [0, 0, -0.17], [-0.15, 0, 0]);

    // Wings (3 segments each)
    const span = 0.42 * wingScale;
    for (const [prefix, side] of [['leftWing', -1], ['rightWing', 1]] as const) {
      const shoulder = this.bone(`${prefix}Shoulder`, chest, side * 0.16, 0.06, 0.0);
      addPart(shoulder, new THREE.BoxGeometry(span, 0.04, 0.24), bodyMat, [side * span * 0.5, 0, -0.04]);
      const elbow = this.bone(`${prefix}Elbow`, shoulder, side * span, 0, 0);
      addPart(elbow, new THREE.BoxGeometry(span * 0.9, 0.032, 0.2), accentMat, [side * span * 0.45, 0, -0.05]);
      const tip = this.bone(`${prefix}Tip`, elbow, side * span * 0.9, 0, 0);
      addPart(tip, new THREE.BoxGeometry(span * 0.65, 0.024, 0.14), accentMat, [side * span * 0.32, 0, -0.05]);
    }

    // Two digitigrade legs
    for (const [prefix, side] of [['left', -1], ['right', 1]] as const) {
      const upper = this.bone(`${prefix}LegUpper`, pelvis, side * 0.11, -0.06, 0.02);
      addPart(upper, new THREE.CapsuleGeometry(0.042, legUpper * 0.72, 4, 8), bodyMat, [0, -legUpper * 0.5, 0]);
      const lower = this.bone(`${prefix}LegLower`, upper, 0, -legUpper, 0);
      addPart(lower, new THREE.CapsuleGeometry(0.03, legLower * 0.78, 4, 8), darkMat, [0, -legLower * 0.5, 0]);
      const foot = this.bone(`${prefix}Foot`, lower, 0, -legLower, 0);
      addPart(foot, new THREE.BoxGeometry(0.11, 0.03, 0.16), darkMat, [0, -0.015, 0.04]);
    }
  }

  private buildArachnid(
    bodyMat: THREE.Material,
    accentMat: THREE.Material,
    eyeMat: THREE.Material,
    darkMat: THREE.Material,
    legScale: number,
  ): void {
    const bodyY = 0.32 * legScale;
    const cephalo = this.bone('cephalothorax', this.root, 0, bodyY, 0.14);
    addPart(cephalo, new THREE.SphereGeometry(0.22, 12, 10), bodyMat, [0, 0, 0], [0, 0, 0], [1.0, 0.72, 1.15]);
    // Cluster of arachnid eyes
    for (const [ex, ey, ez, r] of [[-0.06, 0.04, 0.22, 0.028], [0.06, 0.04, 0.22, 0.028], [-0.11, 0.03, 0.19, 0.02], [0.11, 0.03, 0.19, 0.02]] as const) {
      addPart(cephalo, new THREE.SphereGeometry(r, 8, 6), eyeMat, [ex, ey, ez]);
    }

    const abdomen = this.bone('abdomen', cephalo, 0, 0.06, -0.34);
    addPart(abdomen, new THREE.SphereGeometry(0.32, 14, 10), bodyMat, [0, 0.02, -0.14], [0, 0, 0], [1.05, 0.85, 1.3]);
    addPart(abdomen, new THREE.SphereGeometry(0.14, 8, 6), accentMat, [0, 0.19, -0.12], [0, 0, 0], [0.9, 0.3, 1.4]);

    const mandL = this.bone('mandibleLeft', cephalo, -0.07, -0.04, 0.22);
    addPart(mandL, new THREE.ConeGeometry(0.035, 0.14, 6), darkMat, [0, -0.04, 0.06], [Math.PI * 0.7, 0, 0.2]);
    const mandR = this.bone('mandibleRight', cephalo, 0.07, -0.04, 0.22);
    addPart(mandR, new THREE.ConeGeometry(0.035, 0.14, 6), darkMat, [0, -0.04, 0.06], [Math.PI * 0.7, 0, -0.2]);

    // Eight 3-segment legs (4 pairs)
    const femurLen = 0.38 * legScale;
    const tibiaLen = 0.44 * legScale;
    const zOffsets = [0.14, 0.05, -0.05, -0.15];
    const yawAngles = [0.55, 0.18, -0.18, -0.55];
    for (let idx = 0; idx < 4; idx++) {
      for (const [sideTag, side] of [['L', -1], ['R', 1]] as const) {
        const prefix = `leg${idx + 1}${sideTag}`;
        const coxa = this.bone(`${prefix}Coxa`, cephalo, side * 0.18, -0.02, zOffsets[idx]!);
        coxa.rotation.y = -side * yawAngles[idx]!;
        const femur = this.bone(`${prefix}Femur`, coxa, 0, 0, 0);
        addPart(femur, new THREE.CapsuleGeometry(0.032, femurLen * 0.75, 4, 6), bodyMat, [side * femurLen * 0.5, femurLen * 0.25, 0], [0, 0, side * -1.1]);
        const tibia = this.bone(`${prefix}Tibia`, femur, side * femurLen * 0.88, femurLen * 0.44, 0);
        addPart(tibia, new THREE.CapsuleGeometry(0.024, tibiaLen * 0.8, 4, 6), darkMat, [side * tibiaLen * 0.25, -tibiaLen * 0.55, 0], [0, 0, side * 0.38]);
      }
    }
  }

  getBoneObject(name: string): THREE.Object3D | null {
    return this.bones.get(name) ?? this.lowerBones.get(name.toLowerCase()) ?? null;
  }

  resetPose(): void {
    for (const [bone, rest] of this.restLocal) {
      bone.position.copy(rest.pos);
      bone.quaternion.copy(rest.quat);
    }
  }

  getRestTransform(bone: THREE.Object3D): { pos: THREE.Vector3; quat: THREE.Quaternion } | undefined {
    return this.restLocal.get(bone);
  }

  dispose(): void {
    disposeObject3D(this.root);
  }
}

/** Build a smooth, seamlessly looping QuaternionKeyframeTrack relative to a bone's rest quaternion. */
function makeRotTrack(
  rig: ProceduralCreatureRig,
  boneName: string,
  times: number[],
  eulerFn: (phase01: number) => [number, number, number],
): THREE.QuaternionKeyframeTrack | null {
  const bone = rig.getBoneObject(boneName);
  const rest = bone ? rig.getRestTransform(bone) : undefined;
  if (!bone || !rest) return null;
  const values: number[] = [];
  const qDelta = new THREE.Quaternion();
  const qOut = new THREE.Quaternion();
  const e = new THREE.Euler();
  const duration = times[times.length - 1] || 1;
  for (let i = 0; i < times.length; i++) {
    // Ensure final sample matches t=0 exactly for seamless looping.
    const phase = i === times.length - 1 ? 0 : times[i]! / duration;
    const [rx, ry, rz] = eulerFn(phase);
    e.set(rx, ry, rz, 'XYZ');
    qDelta.setFromEuler(e);
    qOut.copy(rest.quat).multiply(qDelta);
    values.push(qOut.x, qOut.y, qOut.z, qOut.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values);
}

/** Build a smooth, seamlessly looping VectorKeyframeTrack relative to a bone's rest position. */
function makePosTrack(
  rig: ProceduralCreatureRig,
  boneName: string,
  times: number[],
  offsetFn: (phase01: number) => [number, number, number],
): THREE.VectorKeyframeTrack | null {
  const bone = rig.getBoneObject(boneName);
  const rest = bone ? rig.getRestTransform(bone) : undefined;
  if (!bone || !rest) return null;
  const values: number[] = [];
  const duration = times[times.length - 1] || 1;
  for (let i = 0; i < times.length; i++) {
    const phase = i === times.length - 1 ? 0 : times[i]! / duration;
    const [dx, dy, dz] = offsetFn(phase);
    values.push(rest.pos.x + dx, rest.pos.y + dy, rest.pos.z + dz);
  }
  return new THREE.VectorKeyframeTrack(`${boneName}.position`, times, values);
}

function sampleTimes(duration: number, steps = 12): number[] {
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) out.push((i / steps) * duration);
  return out;
}

/** Generate seamless looping idle, walk, and run (plus fly for avian) clips for a ProceduralCreatureRig. */
export function generateCreatureClips(rig: ProceduralCreatureRig): THREE.AnimationClip[] {
  const TAU = Math.PI * 2;
  const push = (list: THREE.KeyframeTrack[], track: THREE.KeyframeTrack | null): void => {
    if (track) list.push(track);
  };

  if (rig.archetype === 'quadruped') {
    const buildClip = (name: CreatureClipName, duration: number, mode: 'idle' | 'walk' | 'run'): THREE.AnimationClip => {
      const t = sampleTimes(duration, 16);
      const tracks: THREE.KeyframeTrack[] = [];
      if (mode === 'idle') {
        push(tracks, makePosTrack(rig, 'pelvis', t, (p) => [0, Math.sin(p * TAU) * 0.012, 0]));
        push(tracks, makeRotTrack(rig, 'head', t, (p) => [Math.sin(p * TAU) * 0.05, Math.sin(p * TAU) * 0.08, 0]));
        push(tracks, makeRotTrack(rig, 'tail1', t, (p) => [0, Math.sin(p * TAU) * 0.22, 0]));
        push(tracks, makeRotTrack(rig, 'tail2', t, (p) => [0, Math.sin(p * TAU - 0.8) * 0.28, 0]));
      } else {
        const amp = mode === 'run' ? 0.62 : 0.38;
        const kneeAmp = mode === 'run' ? 0.55 : 0.32;
        const bob = mode === 'run' ? 0.055 : 0.025;
        const phases: Record<string, number> =
          mode === 'run'
            ? { frontLeft: 0, frontRight: 0.12, backLeft: 0.5, backRight: 0.62 }
            : { frontLeft: 0, backRight: 0, frontRight: 0.5, backLeft: 0.5 };
        push(tracks, makePosTrack(rig, 'pelvis', t, (p) => [0, Math.abs(Math.sin(p * TAU)) * bob, 0]));
        push(tracks, makeRotTrack(rig, 'spine', t, (p) => [mode === 'run' ? Math.sin(p * TAU) * 0.16 : 0, Math.sin(p * TAU) * 0.06, 0]));
        push(tracks, makeRotTrack(rig, 'head', t, (p) => [-Math.sin(p * TAU) * 0.08, 0, 0]));
        push(tracks, makeRotTrack(rig, 'tail1', t, (p) => [Math.sin(p * TAU) * 0.1, Math.sin(p * TAU) * 0.3, 0]));
        for (const [leg, off] of Object.entries(phases)) {
          push(tracks, makeRotTrack(rig, `${leg}Upper`, t, (p) => [Math.sin((p + off) * TAU) * amp, 0, 0]));
          push(tracks, makeRotTrack(rig, `${leg}Lower`, t, (p) => [Math.max(0, -Math.cos((p + off) * TAU)) * kneeAmp, 0, 0]));
        }
      }
      return new THREE.AnimationClip(name, duration, tracks);
    };
    return [buildClip('idle', 2.0, 'idle'), buildClip('walk', 0.9, 'walk'), buildClip('run', 0.55, 'run')];
  }

  if (rig.archetype === 'avian') {
    const buildClip = (name: CreatureClipName, duration: number, mode: 'idle' | 'walk' | 'run' | 'fly'): THREE.AnimationClip => {
      const t = sampleTimes(duration, 16);
      const tracks: THREE.KeyframeTrack[] = [];
      if (mode === 'idle') {
        push(tracks, makePosTrack(rig, 'pelvis', t, (p) => [0, Math.sin(p * TAU) * 0.015, 0]));
        push(tracks, makeRotTrack(rig, 'head', t, (p) => [Math.sin(p * TAU) * 0.06, Math.sin(p * TAU) * 0.12, 0]));
        push(tracks, makeRotTrack(rig, 'leftWingShoulder', t, () => [0, 0, 0.55]));
        push(tracks, makeRotTrack(rig, 'leftWingElbow', t, () => [0, 0, -1.65]));
        push(tracks, makeRotTrack(rig, 'rightWingShoulder', t, () => [0, 0, -0.55]));
        push(tracks, makeRotTrack(rig, 'rightWingElbow', t, () => [0, 0, 1.65]));
      } else if (mode === 'walk' || mode === 'run') {
        const stride = mode === 'run' ? 0.62 : 0.42;
        const bob = mode === 'run' ? 0.045 : 0.025;
        push(tracks, makePosTrack(rig, 'pelvis', t, (p) => [0, Math.abs(Math.sin(p * TAU)) * bob, 0]));
        push(tracks, makeRotTrack(rig, 'spine', t, (p) => [mode === 'run' ? 0.18 : 0.08, 0, Math.sin(p * TAU) * 0.08]));
        push(tracks, makeRotTrack(rig, 'leftWingShoulder', t, () => [0, 0, mode === 'run' ? 0.35 : 0.52]));
        push(tracks, makeRotTrack(rig, 'leftWingElbow', t, () => [0, 0, mode === 'run' ? -1.1 : -1.55]));
        push(tracks, makeRotTrack(rig, 'rightWingShoulder', t, () => [0, 0, mode === 'run' ? -0.35 : -0.52]));
        push(tracks, makeRotTrack(rig, 'rightWingElbow', t, () => [0, 0, mode === 'run' ? 1.1 : 1.55]));
        push(tracks, makeRotTrack(rig, 'leftLegUpper', t, (p) => [Math.sin(p * TAU) * stride, 0, 0]));
        push(tracks, makeRotTrack(rig, 'rightLegUpper', t, (p) => [Math.sin((p + 0.5) * TAU) * stride, 0, 0]));
      } else {
        // Winged flight cycle ('fly')
        push(tracks, makePosTrack(rig, 'pelvis', t, (p) => [0, 0.22 + Math.sin(p * TAU) * 0.08, 0]));
        push(tracks, makeRotTrack(rig, 'spine', t, (p) => [0.22 + Math.sin(p * TAU) * 0.06, 0, 0]));
        push(tracks, makeRotTrack(rig, 'leftWingShoulder', t, (p) => [0, 0, Math.sin(p * TAU) * 0.72]));
        push(tracks, makeRotTrack(rig, 'leftWingElbow', t, (p) => [0, 0, Math.sin(p * TAU - 0.7) * 0.45]));
        push(tracks, makeRotTrack(rig, 'rightWingShoulder', t, (p) => [0, 0, -Math.sin(p * TAU) * 0.72]));
        push(tracks, makeRotTrack(rig, 'rightWingElbow', t, (p) => [0, 0, -Math.sin(p * TAU - 0.7) * 0.45]));
        push(tracks, makeRotTrack(rig, 'leftLegUpper', t, () => [-0.55, 0, 0]));
        push(tracks, makeRotTrack(rig, 'rightLegUpper', t, () => [-0.55, 0, 0]));
      }
      return new THREE.AnimationClip(name, duration, tracks);
    };
    return [
      buildClip('idle', 1.8, 'idle'),
      buildClip('walk', 0.85, 'walk'),
      buildClip('run', 0.52, 'run'),
      buildClip('fly', 0.55, 'fly'),
    ];
  }

  // arachnid: alternating tetrapod gait
  const buildClip = (name: CreatureClipName, duration: number, mode: 'idle' | 'walk' | 'run'): THREE.AnimationClip => {
    const t = sampleTimes(duration, 16);
    const tracks: THREE.KeyframeTrack[] = [];
    if (mode === 'idle') {
      push(tracks, makePosTrack(rig, 'cephalothorax', t, (p) => [0, Math.sin(p * TAU) * 0.015, 0]));
      push(tracks, makeRotTrack(rig, 'abdomen', t, (p) => [Math.sin(p * TAU) * 0.05, 0, 0]));
      push(tracks, makeRotTrack(rig, 'mandibleLeft', t, (p) => [Math.sin(p * TAU) * 0.14, 0, 0]));
      push(tracks, makeRotTrack(rig, 'mandibleRight', t, (p) => [Math.sin(p * TAU + 0.5) * 0.14, 0, 0]));
    } else {
      const yawAmp = mode === 'run' ? 0.34 : 0.22;
      const liftAmp = mode === 'run' ? 0.38 : 0.24;
      push(tracks, makePosTrack(rig, 'cephalothorax', t, (p) => [0, Math.abs(Math.sin(p * TAU)) * 0.025, 0]));
      push(tracks, makeRotTrack(rig, 'abdomen', t, (p) => [Math.sin(p * TAU) * 0.06, Math.sin(p * TAU) * 0.08, 0]));
      for (let idx = 0; idx < 4; idx++) {
        for (const [sideTag, side] of [['L', -1], ['R', 1]] as const) {
          const groupB = (idx + (sideTag === 'R' ? 1 : 0)) % 2 === 1;
          const off = groupB ? 0.5 : 0;
          const prefix = `leg${idx + 1}${sideTag}`;
          push(tracks, makeRotTrack(rig, `${prefix}Coxa`, t, (p) => [0, Math.sin((p + off) * TAU) * yawAmp * side, 0]));
          push(tracks, makeRotTrack(rig, `${prefix}Femur`, t, (p) => [0, 0, Math.max(0, Math.cos((p + off) * TAU)) * liftAmp * side]));
        }
      }
    }
    return new THREE.AnimationClip(name, duration, tracks);
  };
  return [buildClip('idle', 1.8, 'idle'), buildClip('walk', 0.75, 'walk'), buildClip('run', 0.45, 'run')];
}
