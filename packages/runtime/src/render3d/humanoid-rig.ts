import * as THREE from 'three';
import { makeHumanoidAppearance, type HumanoidAppearance } from './types';

/**
 * Canonical humanoid skeleton bones driven by AI Body/Face/Hand motion capture.
 * Both the built-in procedural 3D Humanoid Avatar and imported GLTF/GLB/VRM models
 * implement `HumanoidPoseTarget` so mocap clips and live webcam tracking work identically on both!
 */
export type HumanoidBoneName =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'neck'
  | 'head'
  | 'leftUpperArm'
  | 'leftLowerArm'
  | 'leftHand'
  | 'rightUpperArm'
  | 'rightLowerArm'
  | 'rightHand'
  | 'leftUpperLeg'
  | 'leftLowerLeg'
  | 'leftFoot'
  | 'rightUpperLeg'
  | 'rightLowerLeg'
  | 'rightFoot';

export type QuatTuple = [number, number, number, number]; // [x, y, z, w]

export interface HumanoidPoseData {
  /** Local bone rotations relative to neutral standing/A-pose. */
  bones: Partial<Record<HumanoidBoneName, QuatTuple>>;
  /** Optional root/hip translation offset in meters (X = right, Y = up, Z = forward). */
  hipsOffset?: [number, number, number];
  /** 52 ARKit facial blendshapes (0..1). */
  blendshapes?: Record<string, number>;
}

export interface HumanoidPoseTarget {
  readonly root: THREE.Group;
  applyPose(pose: HumanoidPoseData, options?: { body?: boolean; face?: boolean; rootMotion?: boolean }): void;
  resetPose(): void;
  dispose(): void;
}

const _q = new THREE.Quaternion();
const _restQ = new THREE.Quaternion();

/**
 * Expressive procedural 3D Humanoid Avatar with full articulated limbs AND an animated 3D face
 * (blinking eyelids, moving pupils, raising/furrowing eyebrows, opening jaw, smiling/puckering mouth, puffing cheeks).
 * Stands ~1.75 units tall with feet at y = 0.
 */
export class ProceduralHumanoidAvatar implements HumanoidPoseTarget {
  readonly root = new THREE.Group();
  private readonly bones = new Map<HumanoidBoneName, THREE.Group>();
  private readonly restPos = new Map<HumanoidBoneName, THREE.Vector3>();
  private readonly materials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];

  // Expressive face sub-nodes
  private leftEyelidTop!: THREE.Mesh;
  private rightEyelidTop!: THREE.Mesh;
  private leftPupil!: THREE.Mesh;
  private rightPupil!: THREE.Mesh;
  private leftBrow!: THREE.Group;
  private rightBrow!: THREE.Group;
  private jawGroup!: THREE.Group;
  private mouthMesh!: THREE.Mesh;
  private leftMouthCorner!: THREE.Mesh;
  private rightMouthCorner!: THREE.Mesh;
  private leftCheek!: THREE.Mesh;
  private rightCheek!: THREE.Mesh;

  constructor(appearance?: Partial<HumanoidAppearance>) {
    const a = makeHumanoidAppearance(appearance);
    this.root.name = 'ProceduralHumanoid';
    this.build(a);
  }

  private mat(color: number, roughness = 0.6, metalness = 0.05): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
    this.materials.push(m);
    return m;
  }

  private geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private addMesh(parent: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
    const mesh = new THREE.Mesh(this.geo(g), m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private registerBone(name: HumanoidBoneName, parent: THREE.Object3D, x: number, y: number, z: number): THREE.Group {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    this.bones.set(name, g);
    this.restPos.set(name, g.position.clone());
    return g;
  }

  private build(a: HumanoidAppearance): void {
    const skin = this.mat(a.skinColor, 0.55, 0.02);
    const shirt = this.mat(a.shirtColor, 0.65, 0.05);
    const pants = this.mat(a.pantsColor, 0.72, 0.05);
    const hair = this.mat(a.hairColor, 0.5, 0.08);
    const accent = this.mat(a.accentColor, 0.4, 0.25);
    const eyeWhite = this.mat(0xf8fafc, 0.2, 0.0);
    const eyeDark = this.mat(a.eyeColor, 0.15, 0.1);
    const mouthInner = this.mat(0x7f1d1d, 0.7, 0.0);
    const lipMat = this.mat(0xc96b6b, 0.45, 0.02);
    const shoeMat = this.mat(0x1e293b, 0.6, 0.1);

    // Hips (pelvis center at y = 0.92)
    const hips = this.registerBone('hips', this.root, 0, 0.92, 0);
    this.addMesh(hips, new THREE.BoxGeometry(0.32, 0.16, 0.2), pants, 0, 0, 0);
    // Belt accent
    this.addMesh(hips, new THREE.BoxGeometry(0.34, 0.045, 0.22), accent, 0, 0.07, 0);

    // Spine & Chest
    const spine = this.registerBone('spine', hips, 0, 0.1, 0);
    this.addMesh(spine, new THREE.BoxGeometry(0.3, 0.18, 0.19), shirt, 0, 0.09, 0);

    const chest = this.registerBone('chest', spine, 0, 0.18, 0);
    this.addMesh(chest, new THREE.BoxGeometry(0.38, 0.24, 0.22), shirt, 0, 0.12, 0);
    // Chest badge so forward direction (+Z) is unmistakable
    this.addMesh(chest, new THREE.BoxGeometry(0.11, 0.08, 0.03), accent, 0.08, 0.14, 0.115);

    // Neck & Head
    const neck = this.registerBone('neck', chest, 0, 0.25, 0);
    this.addMesh(neck, new THREE.CylinderGeometry(0.055, 0.065, 0.09, 12), skin, 0, 0.04, 0);

    const head = this.registerBone('head', neck, 0, 0.09, 0);
    // Head cranium
    this.addMesh(head, new THREE.SphereGeometry(0.165, 20, 16), skin, 0, 0.15, 0);
    // Stylized hair cap
    const hairCap = this.addMesh(head, new THREE.SphereGeometry(0.174, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), hair, 0, 0.16, -0.015);
    hairCap.rotation.x = -0.18;
    // Nose
    this.addMesh(head, new THREE.ConeGeometry(0.024, 0.055, 8), skin, 0, 0.14, 0.165).rotation.x = Math.PI * 0.45;
    // Ears
    this.addMesh(head, new THREE.SphereGeometry(0.032, 10, 8), skin, -0.162, 0.145, 0);
    this.addMesh(head, new THREE.SphereGeometry(0.032, 10, 8), skin, 0.162, 0.145, 0);

    // Eyes (+Z is forward!)
    const makeEye = (xSign: number): { pupil: THREE.Mesh; lid: THREE.Mesh } => {
      const eyeGroup = new THREE.Group();
      eyeGroup.position.set(xSign * 0.058, 0.175, 0.138);
      head.add(eyeGroup);
      this.addMesh(eyeGroup, new THREE.SphereGeometry(0.028, 12, 10), eyeWhite, 0, 0, 0);
      const pupil = this.addMesh(eyeGroup, new THREE.SphereGeometry(0.015, 10, 8), eyeDark, 0, 0, 0.02);
      const lid = this.addMesh(eyeGroup, new THREE.BoxGeometry(0.064, 0.058, 0.042), skin, 0, 0.032, 0.008);
      lid.scale.y = 0.08; // open by default
      return { pupil, lid };
    };
    const leftEye = makeEye(1); // character's anatomical left is +X when facing +Z
    const rightEye = makeEye(-1);
    this.leftPupil = leftEye.pupil;
    this.leftEyelidTop = leftEye.lid;
    this.rightPupil = rightEye.pupil;
    this.rightEyelidTop = rightEye.lid;

    // Eyebrows
    const makeBrow = (xSign: number): THREE.Group => {
      const bg = new THREE.Group();
      bg.position.set(xSign * 0.058, 0.218, 0.145);
      head.add(bg);
      this.addMesh(bg, new THREE.BoxGeometry(0.058, 0.016, 0.02), hair, 0, 0, 0);
      return bg;
    };
    this.leftBrow = makeBrow(1);
    this.rightBrow = makeBrow(-1);

    // Cheeks (for cheekPuff blendshape)
    this.leftCheek = this.addMesh(head, new THREE.SphereGeometry(0.036, 10, 8), skin, 0.088, 0.115, 0.115);
    this.rightCheek = this.addMesh(head, new THREE.SphereGeometry(0.036, 10, 8), skin, -0.088, 0.115, 0.115);

    // Jaw + Mouth
    this.jawGroup = new THREE.Group();
    this.jawGroup.position.set(0, 0.092, 0.125);
    head.add(this.jawGroup);
    this.mouthMesh = this.addMesh(this.jawGroup, new THREE.BoxGeometry(0.075, 0.014, 0.028), mouthInner, 0, 0, 0.022);
    this.leftMouthCorner = this.addMesh(this.jawGroup, new THREE.SphereGeometry(0.014, 8, 6), lipMat, 0.042, 0.0, 0.025);
    this.rightMouthCorner = this.addMesh(this.jawGroup, new THREE.SphereGeometry(0.014, 8, 6), lipMat, -0.042, 0.0, 0.025);

    // Arms (Left = +X, Right = -X when facing +Z)
    const buildArm = (side: 'left' | 'right'): void => {
      const sign = side === 'left' ? 1 : -1;
      const upper = this.registerBone(side === 'left' ? 'leftUpperArm' : 'rightUpperArm', chest, sign * 0.23, 0.2, 0);
      // Shoulder joint sphere
      this.addMesh(upper, new THREE.SphereGeometry(0.058, 12, 10), shirt, 0, 0, 0);
      // Upper arm hangs along -Y in rest pose
      this.addMesh(upper, new THREE.CapsuleGeometry(0.046, 0.18, 6, 10), shirt, 0, -0.14, 0);

      const lower = this.registerBone(side === 'left' ? 'leftLowerArm' : 'rightLowerArm', upper, 0, -0.27, 0);
      this.addMesh(lower, new THREE.SphereGeometry(0.044, 10, 8), skin, 0, 0, 0);
      this.addMesh(lower, new THREE.CapsuleGeometry(0.038, 0.17, 6, 10), skin, 0, -0.13, 0);

      const hand = this.registerBone(side === 'left' ? 'leftHand' : 'rightHand', lower, 0, -0.26, 0);
      this.addMesh(hand, new THREE.BoxGeometry(0.065, 0.09, 0.035), skin, 0, -0.04, 0);
    };
    buildArm('left');
    buildArm('right');

    // Legs (Left = +X, Right = -X)
    const buildLeg = (side: 'left' | 'right'): void => {
      const sign = side === 'left' ? 1 : -1;
      const upper = this.registerBone(side === 'left' ? 'leftUpperLeg' : 'rightUpperLeg', hips, sign * 0.1, -0.06, 0);
      this.addMesh(upper, new THREE.CapsuleGeometry(0.062, 0.28, 6, 10), pants, 0, -0.2, 0);

      const lower = this.registerBone(side === 'left' ? 'leftLowerLeg' : 'rightLowerLeg', upper, 0, -0.42, 0);
      this.addMesh(lower, new THREE.SphereGeometry(0.054, 10, 8), pants, 0, 0, 0);
      this.addMesh(lower, new THREE.CapsuleGeometry(0.05, 0.27, 6, 10), pants, 0, -0.2, 0);

      const foot = this.registerBone(side === 'left' ? 'leftFoot' : 'rightFoot', lower, 0, -0.4, 0);
      this.addMesh(foot, new THREE.BoxGeometry(0.1, 0.07, 0.2), shoeMat, 0, -0.015, 0.045);
    };
    buildLeg('left');
    buildLeg('right');
  }

  applyPose(pose: HumanoidPoseData, options?: { body?: boolean; face?: boolean; rootMotion?: boolean }): void {
    const applyBody = options?.body !== false;
    const applyFace = options?.face !== false;
    const applyRoot = options?.rootMotion !== false;

    if (applyBody) {
      for (const [name, bone] of this.bones) {
        if (!applyFace && (name === 'head' || name === 'neck')) continue;
        const q = pose.bones[name];
        if (q) {
          bone.quaternion.set(q[0], q[1], q[2], q[3]);
        }
      }
      if (applyRoot && pose.hipsOffset) {
        const rest = this.restPos.get('hips');
        const hips = this.bones.get('hips');
        if (rest && hips) {
          hips.position.set(rest.x + pose.hipsOffset[0], Math.max(0.35, rest.y + pose.hipsOffset[1]), rest.z + pose.hipsOffset[2]);
        }
      }
    } else if (applyFace) {
      // Face-only mode still rotates neck/head!
      for (const name of ['neck', 'head'] as const) {
        const q = pose.bones[name];
        const bone = this.bones.get(name);
        if (q && bone) bone.quaternion.set(q[0], q[1], q[2], q[3]);
      }
    }

    if (applyFace && pose.blendshapes) {
      this.applyBlendshapes(pose.blendshapes);
    }
  }

  private applyBlendshapes(bs: Record<string, number>): void {
    const g = (k: string): number => Math.max(0, Math.min(1, bs[k] ?? 0));

    // Eyelids (blink & wide)
    const blinkL = g('eyeBlinkLeft');
    const blinkR = g('eyeBlinkRight');
    this.leftEyelidTop.scale.y = 0.08 + blinkL * 0.96;
    this.leftEyelidTop.position.y = 0.032 - blinkL * 0.03;
    this.rightEyelidTop.scale.y = 0.08 + blinkR * 0.96;
    this.rightEyelidTop.position.y = 0.032 - blinkR * 0.03;

    // Eye gaze
    const lookXL = (g('eyeLookOutLeft') - g('eyeLookInLeft')) * 0.011;
    const lookYL = (g('eyeLookUpLeft') - g('eyeLookDownLeft')) * 0.011;
    this.leftPupil.position.set(lookXL, lookYL, 0.02);

    const lookXR = (g('eyeLookInRight') - g('eyeLookOutRight')) * 0.011;
    const lookYR = (g('eyeLookUpRight') - g('eyeLookDownRight')) * 0.011;
    this.rightPupil.position.set(lookXR, lookYR, 0.02);

    // Eyebrows
    const browInnerUp = g('browInnerUp');
    const browOuterUpL = g('browOuterUpLeft');
    const browOuterUpR = g('browOuterUpRight');
    const browDownL = g('browDownLeft');
    const browDownR = g('browDownRight');
    this.leftBrow.position.y = 0.218 + (browInnerUp * 0.6 + browOuterUpL * 0.6 - browDownL * 0.8) * 0.026;
    this.leftBrow.rotation.z = (browOuterUpL - browInnerUp * 0.6 + browDownL * 0.5) * 0.35;
    this.rightBrow.position.y = 0.218 + (browInnerUp * 0.6 + browOuterUpR * 0.6 - browDownR * 0.8) * 0.026;
    this.rightBrow.rotation.z = -(browOuterUpR - browInnerUp * 0.6 + browDownR * 0.5) * 0.35;

    // Jaw & Mouth
    const jawOpen = g('jawOpen');
    const smileL = g('mouthSmileLeft');
    const smileR = g('mouthSmileRight');
    const frownL = g('mouthFrownLeft');
    const frownR = g('mouthFrownRight');
    const pucker = g('mouthPucker');
    const funnel = g('mouthFunnel');
    const mouthLeft = g('mouthLeft');
    const mouthRight = g('mouthRight');

    const widthScale = Math.max(0.45, 1 + (smileL + smileR) * 0.28 - (pucker * 0.5 + funnel * 0.25));
    const heightScale = 1 + jawOpen * 3.8 + funnel * 1.4;
    this.mouthMesh.scale.set(widthScale, heightScale, 1 + pucker * 0.8);
    this.mouthMesh.position.x = (mouthLeft - mouthRight) * 0.018;
    this.mouthMesh.position.y = -jawOpen * 0.016;

    this.leftMouthCorner.position.set(0.042 * widthScale, (smileL - frownL) * 0.022 - jawOpen * 0.008, 0.025 + pucker * 0.012);
    this.rightMouthCorner.position.set(-0.042 * widthScale, (smileR - frownR) * 0.022 - jawOpen * 0.008, 0.025 + pucker * 0.012);

    // Cheek puff
    const puff = 1 + g('cheekPuff') * 0.55;
    this.leftCheek.scale.set(puff, puff, puff);
    this.rightCheek.scale.set(puff, puff, puff);
  }

  resetPose(): void {
    for (const [name, bone] of this.bones) {
      bone.quaternion.identity();
      const rest = this.restPos.get(name);
      if (rest) bone.position.copy(rest);
    }
    this.applyBlendshapes({});
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}

/**
 * Bone name aliases for automatic retargeting onto imported GLTF / GLB / VRM / Mixamo / ReadyPlayerMe / Godot avatars.
 */
const BONE_PATTERNS: Record<HumanoidBoneName, RegExp[]> = {
  hips: [/^mixamorig:?hips$/i, /^hips$/i, /^pelvis$/i, /j_bip_c_hips/i, /^root_hips$/i],
  spine: [/^mixamorig:?spine$/i, /^spine$/i, /^spine_?0?1$/i, /j_bip_c_spine/i],
  chest: [/^mixamorig:?spine2$/i, /^mixamorig:?spine1$/i, /^chest$/i, /^upperchest$/i, /^spine_?0?2$/i, /j_bip_c_chest/i],
  neck: [/^mixamorig:?neck$/i, /^neck$/i, /j_bip_c_neck/i],
  head: [/^mixamorig:?head$/i, /^head$/i, /j_bip_c_head/i],
  leftUpperArm: [/^mixamorig:?leftarm$/i, /^leftupperarm$/i, /^upperarm[_.]?l$/i, /^arm[_.]?l$/i, /j_bip_l_upperarm/i],
  leftLowerArm: [/^mixamorig:?leftforearm$/i, /^leftlowerarm$/i, /^lowerarm[_.]?l$/i, /^forearm[_.]?l$/i, /j_bip_l_lowerarm/i],
  leftHand: [/^mixamorig:?lefthand$/i, /^lefthand$/i, /^hand[_.]?l$/i, /j_bip_l_hand/i],
  rightUpperArm: [/^mixamorig:?rightarm$/i, /^rightupperarm$/i, /^upperarm[_.]?r$/i, /^arm[_.]?r$/i, /j_bip_r_upperarm/i],
  rightLowerArm: [/^mixamorig:?rightforearm$/i, /^rightlowerarm$/i, /^lowerarm[_.]?r$/i, /^forearm[_.]?r$/i, /j_bip_r_lowerarm/i],
  rightHand: [/^mixamorig:?righthand$/i, /^righthand$/i, /^hand[_.]?r$/i, /j_bip_r_hand/i],
  leftUpperLeg: [/^mixamorig:?leftupleg$/i, /^leftupperleg$/i, /^thigh[_.]?l$/i, /^upleg[_.]?l$/i, /j_bip_l_upperleg/i],
  leftLowerLeg: [/^mixamorig:?leftleg$/i, /^leftlowerleg$/i, /^shin[_.]?l$/i, /^calf[_.]?l$/i, /j_bip_l_lowerleg/i],
  leftFoot: [/^mixamorig:?leftfoot$/i, /^leftfoot$/i, /^foot[_.]?l$/i, /j_bip_l_foot/i],
  rightUpperLeg: [/^mixamorig:?rightupleg$/i, /^rightupperleg$/i, /^thigh[_.]?r$/i, /^upleg[_.]?r$/i, /j_bip_r_upperleg/i],
  rightLowerLeg: [/^mixamorig:?rightleg$/i, /^rightlowerleg$/i, /^shin[_.]?r$/i, /^calf[_.]?r$/i, /j_bip_r_lowerleg/i],
  rightFoot: [/^mixamorig:?rightfoot$/i, /^rightfoot$/i, /^foot[_.]?r$/i, /j_bip_r_foot/i],
};

/**
 * Wraps any imported GLB / GLTF / VRM scene root and automatically binds its SkinnedMesh bones
 * and ARKit / ReadyPlayerMe / VRM facial morph targets so AI mocap drives custom 3D models out of the box.
 */
export class GltfHumanoidAdapter implements HumanoidPoseTarget {
  readonly root = new THREE.Group();
  private readonly boneMap = new Map<HumanoidBoneName, THREE.Object3D>();
  private readonly restQuats = new Map<HumanoidBoneName, THREE.Quaternion>();
  private readonly restHipsPos = new THREE.Vector3();
  private readonly morphMeshes: THREE.Mesh[] = [];
  readonly foundBones: HumanoidBoneName[] = [];
  readonly foundMorphCount: number;

  constructor(model: THREE.Object3D) {
    this.root.add(model);
    let morphCount = 0;

    model.traverse((obj) => {
      if ((obj as THREE.Bone).isBone || obj.type === 'Bone') {
        const clean = obj.name.trim();
        for (const [canonical, regexes] of Object.entries(BONE_PATTERNS) as [HumanoidBoneName, RegExp[]][]) {
          if (this.boneMap.has(canonical)) continue;
          if (regexes.some((rx) => rx.test(clean))) {
            this.boneMap.set(canonical, obj);
            this.restQuats.set(canonical, obj.quaternion.clone());
            this.foundBones.push(canonical);
            if (canonical === 'hips') this.restHipsPos.copy(obj.position);
            break;
          }
        }
      }
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
        this.morphMeshes.push(mesh);
        morphCount += Object.keys(mesh.morphTargetDictionary).length;
      }
    });
    this.foundMorphCount = morphCount;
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
          this.restHipsPos.y + pose.hipsOffset[1],
          this.restHipsPos.z + pose.hipsOffset[2],
        );
      }
    }

    if (applyFace && pose.blendshapes && this.morphMeshes.length > 0) {
      for (const mesh of this.morphMeshes) {
        const dict = mesh.morphTargetDictionary!;
        const infl = mesh.morphTargetInfluences!;
        for (const [key, val] of Object.entries(pose.blendshapes)) {
          const idx = dict[key] ?? dict[key.toLowerCase()];
          if (idx !== undefined) infl[idx] = val;
        }
        // Fallback aliases for common VRM / ReadyPlayerMe morph names
        const jaw = pose.blendshapes['jawOpen'] ?? 0;
        if (dict['viseme_aa'] !== undefined && dict['jawOpen'] === undefined) infl[dict['viseme_aa']] = jaw;
        if (dict['aa'] !== undefined && dict['jawOpen'] === undefined) infl[dict['aa']] = jaw;
        const blink = ((pose.blendshapes['eyeBlinkLeft'] ?? 0) + (pose.blendshapes['eyeBlinkRight'] ?? 0)) * 0.5;
        if (dict['blink'] !== undefined) infl[dict['blink']] = blink;
        const smile = ((pose.blendshapes['mouthSmileLeft'] ?? 0) + (pose.blendshapes['mouthSmileRight'] ?? 0)) * 0.5;
        if (dict['happy'] !== undefined) infl[dict['happy']] = smile;
      }
    }
  }

  resetPose(): void {
    for (const [name, bone] of this.boneMap) {
      const rest = this.restQuats.get(name);
      if (rest) bone.quaternion.copy(rest);
    }
    const hips = this.boneMap.get('hips');
    if (hips) hips.position.copy(this.restHipsPos);
    for (const mesh of this.morphMeshes) {
      mesh.morphTargetInfluences?.fill(0);
    }
  }

  dispose(): void {
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) m?.dispose();
      }
    });
  }
}
