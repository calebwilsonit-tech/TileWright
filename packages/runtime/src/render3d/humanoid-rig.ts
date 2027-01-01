import * as THREE from 'three';
import { retargets, type Retarget } from './model-retarget';
import { makeHumanoidAppearance, type HairStyle3D, type HumanoidAppearance } from './types';

/**
 * Canonical humanoid skeleton bones driven by AI Body/Face/Hand motion capture.
 * Both the built-in stylized 3D Humanoid Avatar and imported GLTF/GLB/VRM models
 * implement `HumanoidPoseTarget` so mocap clips and live webcam tracking work identically on both!
 */
/** Core 17 humanoid body/head bones shared by ProceduralHumanoidAvatar and imported GLB/VRM models. */
export type HumanoidBodyBoneName =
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

/** Individual 30 finger phalanx bones (3 joints × 5 fingers × 2 hands) for full hand & finger mocap. */
export type HumanoidFingerBoneName =
  | 'leftThumbMetacarpal'
  | 'leftThumbProximal'
  | 'leftThumbDistal'
  | 'leftIndexProximal'
  | 'leftIndexIntermediate'
  | 'leftIndexDistal'
  | 'leftMiddleProximal'
  | 'leftMiddleIntermediate'
  | 'leftMiddleDistal'
  | 'leftRingProximal'
  | 'leftRingIntermediate'
  | 'leftRingDistal'
  | 'leftLittleProximal'
  | 'leftLittleIntermediate'
  | 'leftLittleDistal'
  | 'rightThumbMetacarpal'
  | 'rightThumbProximal'
  | 'rightThumbDistal'
  | 'rightIndexProximal'
  | 'rightIndexIntermediate'
  | 'rightIndexDistal'
  | 'rightMiddleProximal'
  | 'rightMiddleIntermediate'
  | 'rightMiddleDistal'
  | 'rightRingProximal'
  | 'rightRingIntermediate'
  | 'rightRingDistal'
  | 'rightLittleProximal'
  | 'rightLittleIntermediate'
  | 'rightLittleDistal';

export type HumanoidBoneName = HumanoidBodyBoneName | HumanoidFingerBoneName;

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
  getBoneObject(name: HumanoidBoneName): THREE.Object3D | null;
  resetPose(): void;
  dispose(): void;
}

const _q = new THREE.Quaternion();

/**
 * Sculpted Stylized 3D Humanoid Avatar with clean indie-game anatomy, layered jacket/hoodie silhouette,
 * expressive multi-part eyes (sclera + iris + pupil + glossy catchlight + eyelids), styled hair presets,
 * animated 52-blendshape face rig, AND optional real-face webcam photo projection ("Put Myself in Game")!
 * Stands ~1.76m tall with feet grounded cleanly at y = 0.
 */
export class ProceduralHumanoidAvatar implements HumanoidPoseTarget {
  readonly root = new THREE.Group();
  private readonly bones = new Map<HumanoidBoneName, THREE.Group>();
  private readonly restPos = new Map<HumanoidBoneName, THREE.Vector3>();
  private readonly materials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly textures: THREE.Texture[] = [];

  // Expressive face sub-nodes
  private leftEyelidTop!: THREE.Mesh;
  private rightEyelidTop!: THREE.Mesh;
  private leftEyeAim!: THREE.Group;
  private rightEyeAim!: THREE.Group;
  private leftBrow!: THREE.Group;
  private rightBrow!: THREE.Group;
  private jawGroup!: THREE.Group;
  private mouthInnerMesh!: THREE.Mesh;
  private upperLipMesh!: THREE.Mesh;
  private lowerLipMesh!: THREE.Mesh;
  private leftMouthCorner!: THREE.Mesh;
  private rightMouthCorner!: THREE.Mesh;
  private leftCheek!: THREE.Mesh;
  private rightCheek!: THREE.Mesh;
  private facePhotoMesh: THREE.Mesh | null = null;
  private stylizedFaceGroup!: THREE.Group;

  constructor(appearance?: Partial<HumanoidAppearance>) {
    const a = makeHumanoidAppearance(appearance);
    this.root.name = 'StylizedHumanoid';
    this.build(a);
    if (a.faceTexture) {
      this.setFacePhotoTexture(a.faceTexture);
    }
  }

  private mat(color: number, roughness = 0.55, metalness = 0.05, emissive = 0x000000, emissiveIntensity = 0): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, emissive, emissiveIntensity });
    this.materials.push(m);
    return m;
  }

  private geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private addMesh(
    parent: THREE.Object3D,
    g: THREE.BufferGeometry,
    m: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    sx = 1,
    sy = 1,
    sz = 1,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.geo(g), m);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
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

  /** Apply a webcam portrait photo (data URL or resolved image URL) onto the sculpted front face shield. */
  setFacePhotoTexture(imageUrl: string): void {
    const loader = new THREE.TextureLoader();
    loader.load(imageUrl, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      this.textures.push(tex);
      if (this.facePhotoMesh) {
        const mat = this.facePhotoMesh.material as THREE.MeshStandardMaterial;
        mat.map = tex;
        mat.transparent = true;
        mat.opacity = 1;
        mat.needsUpdate = true;
        this.facePhotoMesh.visible = true;
        // Softly blend stylized eye/nose overlays back so your real webcam face shines while jaw/blink still animate!
        this.stylizedFaceGroup.scale.set(0.95, 0.95, 0.95);
      }
    });
  }

  private build(a: HumanoidAppearance): void {
    const skin = this.mat(a.skinColor, 0.52, 0.02);
    const skinWarm = this.mat(new THREE.Color(a.skinColor).lerp(new THREE.Color(0xd9736b), 0.28).getHex(), 0.58, 0.01);
    const shirt = this.mat(a.shirtColor, 0.58, 0.08);
    const shirtDark = this.mat(new THREE.Color(a.shirtColor).multiplyScalar(0.68).getHex(), 0.65, 0.1);
    shirt.name = shirtDark.name = 'Shirt';
    const pants = this.mat(a.pantsColor, 0.68, 0.06);
    const hair = this.mat(a.hairColor, 0.42, 0.12);
    const accent = this.mat(a.accentColor, 0.3, 0.35, a.accentColor, 0.18);
    const trimLight = this.mat(0xf1f5f9, 0.35, 0.1);
    const shoeDark = this.mat(0x111827, 0.55, 0.12);
    const eyeWhite = this.mat(0xf8fafc, 0.15, 0.0);
    const irisMat = this.mat(a.eyeColor, 0.18, 0.15, a.eyeColor, 0.12);
    const pupilMat = this.mat(0x090d16, 0.1, 0.1);
    const lashMat = this.mat(0x111827, 0.5, 0.05);
    const mouthInner = this.mat(0x6b1620, 0.75, 0.0);
    const lipMat = this.mat(new THREE.Color(a.skinColor).lerp(new THREE.Color(0xc25560), 0.48).getHex(), 0.4, 0.02);

    // ---- Hips & Pelvis (rounded athletic waist at y = 0.92) ----
    const hips = this.registerBone('hips', this.root, 0, 0.92, 0);
    this.addMesh(hips, new THREE.CylinderGeometry(0.145, 0.155, 0.17, 16), pants, 0, 0, 0, 1.15, 1, 0.8);
    // Stylized belt + glowing buckle
    this.addMesh(hips, new THREE.CylinderGeometry(0.152, 0.156, 0.045, 16), shoeDark, 0, 0.065, 0, 1.18, 1, 0.84);
    this.addMesh(hips, new THREE.BoxGeometry(0.068, 0.048, 0.03), accent, 0, 0.065, 0.125);

    // ---- Sculpted Spine & Tapered Jacket Chest ----
    const spine = this.registerBone('spine', hips, 0, 0.09, 0);
    this.addMesh(spine, new THREE.CylinderGeometry(0.158, 0.14, 0.2, 16), shirtDark, 0, 0.1, 0, 1.12, 1, 0.78);

    const chest = this.registerBone('chest', spine, 0, 0.19, 0);
    // Broad sculpted athletic upper torso / jacket
    this.addMesh(chest, new THREE.CylinderGeometry(0.195, 0.158, 0.27, 18), shirt, 0, 0.135, 0, 1.16, 1, 0.76);
    // Layered jacket lapels / front V-panel
    this.addMesh(chest, new THREE.BoxGeometry(0.065, 0.24, 0.04), shirtDark, 0, 0.125, 0.125);
    // Glowing chest emblem / zipper stripe
    this.addMesh(chest, new THREE.BoxGeometry(0.022, 0.2, 0.045), accent, 0, 0.125, 0.13);
    // Collar ring around neck base
    const collar = this.addMesh(chest, new THREE.TorusGeometry(0.095, 0.028, 10, 18), shirtDark, 0, 0.265, 0);
    collar.rotation.x = Math.PI * 0.5;
    // Shoulder cap pauldrons
    this.addMesh(chest, new THREE.SphereGeometry(0.072, 14, 12), shirtDark, 0.22, 0.23, 0, 1.05, 0.88, 0.95);
    this.addMesh(chest, new THREE.SphereGeometry(0.072, 14, 12), shirtDark, -0.22, 0.23, 0, 1.05, 0.88, 0.95);

    // ---- Neck & Sculpted Stylized Head ----
    const neck = this.registerBone('neck', chest, 0, 0.27, 0);
    this.addMesh(neck, new THREE.CylinderGeometry(0.052, 0.062, 0.1, 14), skin, 0, 0.045, 0);

    const head = this.registerBone('head', neck, 0, 0.095, 0);
    // Sculpted oval cranium + tapered lower jaw/chin (much nicer than a plain sphere!)
    this.addMesh(head, new THREE.SphereGeometry(0.155, 24, 20), skin, 0, 0.165, -0.005, 0.94, 1.06, 0.96);
    this.addMesh(head, new THREE.SphereGeometry(0.112, 18, 14), skin, 0, 0.075, 0.025, 0.92, 0.86, 0.88);
    // Sculpted ears
    this.addMesh(head, new THREE.SphereGeometry(0.032, 12, 10), skin, -0.142, 0.145, -0.01, 0.55, 1.15, 0.8);
    this.addMesh(head, new THREE.SphereGeometry(0.032, 12, 10), skin, 0.142, 0.145, -0.01, 0.55, 1.15, 0.8);

    // Curved front-face photo patch for "Put Myself in the Game" webcam portrait texture!
    const photoGeo = new THREE.SphereGeometry(0.158, 24, 18, -Math.PI * 0.34 + Math.PI * 0.5, Math.PI * 0.68, Math.PI * 0.24, Math.PI * 0.56);
    const photoMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.02, transparent: true, opacity: 0 });
    this.materials.push(photoMat);
    this.facePhotoMesh = this.addMesh(head, photoGeo, photoMat, 0, 0.15, 0.005, 0.94, 1.06, 0.98);
    this.facePhotoMesh.visible = false;
    this.facePhotoMesh.castShadow = false;

    // Stylized Face Group
    this.stylizedFaceGroup = new THREE.Group();
    head.add(this.stylizedFaceGroup);

    // Sculpted nose bridge + tip
    const nose = this.addMesh(this.stylizedFaceGroup, new THREE.CapsuleGeometry(0.014, 0.026, 6, 8), skin, 0, 0.132, 0.146);
    nose.rotation.x = -0.25;

    // Expressive Multi-Part Eyes (sclera + colored iris + pupil + glossy catchlight + curved upper lash & eyelid!)
    const makeEye = (xSign: number): { aim: THREE.Group; lid: THREE.Mesh } => {
      const socket = new THREE.Group();
      socket.position.set(xSign * 0.054, 0.168, 0.125);
      this.stylizedFaceGroup.add(socket);

      this.addMesh(socket, new THREE.SphereGeometry(0.029, 14, 12), eyeWhite, 0, 0, 0, 1.08, 0.95, 0.72);
      const aim = new THREE.Group();
      socket.add(aim);
      this.addMesh(aim, new THREE.SphereGeometry(0.018, 12, 10), irisMat, 0, 0, 0.016, 1, 1.08, 0.45);
      this.addMesh(aim, new THREE.SphereGeometry(0.011, 10, 8), pupilMat, 0, 0, 0.021, 1, 1.05, 0.35);
      // Glossy anime catchlight dot
      this.addMesh(aim, new THREE.SphereGeometry(0.005, 8, 6), trimLight, xSign * 0.006, 0.007, 0.024);

      // Upper eyelash arc
      const lash = this.addMesh(socket, new THREE.TorusGeometry(0.027, 0.0045, 6, 12, Math.PI), lashMat, 0, 0.005, 0.016);
      lash.rotation.z = 0;

      // Blinking upper eyelid dome
      const lid = this.addMesh(socket, new THREE.SphereGeometry(0.032, 12, 10), skin, 0, 0.022, 0.004, 1.12, 0.14, 0.85);
      return { aim, lid };
    };
    const leftEye = makeEye(1);
    const rightEye = makeEye(-1);
    this.leftEyeAim = leftEye.aim;
    this.leftEyelidTop = leftEye.lid;
    this.rightEyeAim = rightEye.aim;
    this.rightEyelidTop = rightEye.lid;

    // Sculpted arched eyebrows
    const makeBrow = (xSign: number): THREE.Group => {
      const bg = new THREE.Group();
      bg.position.set(xSign * 0.055, 0.212, 0.132);
      this.stylizedFaceGroup.add(bg);
      const bar = this.addMesh(bg, new THREE.CapsuleGeometry(0.0085, 0.038, 6, 8), hair, 0, 0, 0);
      bar.rotation.z = Math.PI * 0.5 + xSign * -0.08;
      return bg;
    };
    this.leftBrow = makeBrow(1);
    this.rightBrow = makeBrow(-1);

    // Subtle warm blush cheeks (also scale with cheekPuff!)
    this.leftCheek = this.addMesh(this.stylizedFaceGroup, new THREE.SphereGeometry(0.03, 10, 8), skinWarm, 0.082, 0.118, 0.112, 1.1, 0.72, 0.55);
    this.rightCheek = this.addMesh(this.stylizedFaceGroup, new THREE.SphereGeometry(0.03, 10, 8), skinWarm, -0.082, 0.118, 0.112, 1.1, 0.72, 0.55);

    // Animated Jaw + Sculpted Lips & Mouth
    this.jawGroup = new THREE.Group();
    this.jawGroup.position.set(0, 0.088, 0.115);
    head.add(this.jawGroup);
    this.mouthInnerMesh = this.addMesh(this.jawGroup, new THREE.SphereGeometry(0.032, 12, 8), mouthInner, 0, 0, 0.015, 1.2, 0.25, 0.55);
    this.upperLipMesh = this.addMesh(this.jawGroup, new THREE.CapsuleGeometry(0.007, 0.044, 6, 8), lipMat, 0, 0.007, 0.025);
    this.upperLipMesh.rotation.z = Math.PI * 0.5;
    this.lowerLipMesh = this.addMesh(this.jawGroup, new THREE.CapsuleGeometry(0.007, 0.04, 6, 8), lipMat, 0, -0.007, 0.024);
    this.lowerLipMesh.rotation.z = Math.PI * 0.5;
    this.leftMouthCorner = this.addMesh(this.jawGroup, new THREE.SphereGeometry(0.009, 8, 6), lipMat, 0.034, 0, 0.022);
    this.rightMouthCorner = this.addMesh(this.jawGroup, new THREE.SphereGeometry(0.009, 8, 6), lipMat, -0.034, 0, 0.022);

    // Styled Hair / Headgear!
    // The brow bars use the same colour, but stay attached to the face.
    const locks = this.mat(a.hairColor, 0.42, 0.12);
    locks.name = 'Hair';
    const headgear = a.hairStyle === 'visor' ? this.mat(a.shirtColor, 0.58, 0.08) : shirt;
    this.buildHairStyle(head, a.hairStyle ?? 'swept', locks, headgear, accent);

    // ---- Sculpted Arms (Left = +X, Right = -X when facing +Z) ----
    const buildArm = (side: 'left' | 'right'): void => {
      const sign = side === 'left' ? 1 : -1;
      const upper = this.registerBone(side === 'left' ? 'leftUpperArm' : 'rightUpperArm', chest, sign * 0.235, 0.215, 0);
      this.addMesh(upper, new THREE.CylinderGeometry(0.052, 0.043, 0.25, 14), shirt, 0, -0.135, 0);
      // Sleeve cuff
      this.addMesh(upper, new THREE.CylinderGeometry(0.048, 0.048, 0.035, 14), accent, 0, -0.25, 0);

      const lower = this.registerBone(side === 'left' ? 'leftLowerArm' : 'rightLowerArm', upper, 0, -0.275, 0);
      this.addMesh(lower, new THREE.SphereGeometry(0.042, 10, 8), skin, 0, 0, 0);
      this.addMesh(lower, new THREE.CylinderGeometry(0.041, 0.033, 0.24, 14), skin, 0, -0.125, 0);
      // Wristband
      this.addMesh(lower, new THREE.CylinderGeometry(0.037, 0.037, 0.03, 12), shoeDark, 0, -0.225, 0);

      const hand = this.registerBone(side === 'left' ? 'leftHand' : 'rightHand', lower, 0, -0.255, 0);
      // Sculpted palm + thumb silhouette
      this.addMesh(hand, new THREE.SphereGeometry(0.042, 10, 8), skin, 0, -0.035, 0, 0.9, 1.15, 0.55);
      const thumb = this.addMesh(hand, new THREE.CapsuleGeometry(0.012, 0.026, 4, 6), skin, -sign * 0.032, -0.025, 0.018);
      thumb.rotation.z = sign * 0.55;
    };
    buildArm('left');
    buildArm('right');

    // ---- Sculpted Tapered Legs & Stylized Sneakers ----
    const buildLeg = (side: 'left' | 'right'): void => {
      const sign = side === 'left' ? 1 : -1;
      const upper = this.registerBone(side === 'left' ? 'leftUpperLeg' : 'rightUpperLeg', hips, sign * 0.1, -0.06, 0);
      this.addMesh(upper, new THREE.CylinderGeometry(0.072, 0.056, 0.39, 14), pants, 0, -0.2, 0);
      // Subtle knee pad accent
      this.addMesh(upper, new THREE.SphereGeometry(0.045, 10, 8), shirtDark, 0, -0.39, 0.022, 1, 0.95, 0.7);

      const lower = this.registerBone(side === 'left' ? 'leftLowerLeg' : 'rightLowerLeg', upper, 0, -0.415, 0);
      this.addMesh(lower, new THREE.CylinderGeometry(0.055, 0.042, 0.38, 14), pants, 0, -0.195, 0);
      // Sneaker ankle collar
      this.addMesh(lower, new THREE.CylinderGeometry(0.048, 0.05, 0.055, 12), trimLight, 0, -0.37, 0);

      const foot = this.registerBone(side === 'left' ? 'leftFoot' : 'rightFoot', lower, 0, -0.405, 0);
      // Stylized sneaker (upper + bright sole + toe cap)
      this.addMesh(foot, new THREE.CapsuleGeometry(0.046, 0.11, 6, 10), shoeDark, 0, -0.002, 0.04, 1.05, 0.72, 1.05).rotation.x = Math.PI * 0.5;
      this.addMesh(foot, new THREE.BoxGeometry(0.102, 0.024, 0.21), trimLight, 0, -0.032, 0.042);
      this.addMesh(foot, new THREE.BoxGeometry(0.106, 0.012, 0.06), accent, 0, -0.015, 0.075);
    };
    buildLeg('left');
    buildLeg('right');
  }

  private buildHairStyle(
    head: THREE.Group,
    style: HairStyle3D,
    hair: THREE.Material,
    shirt: THREE.Material,
    accent: THREE.Material,
  ): void {
    if (style === 'visor') {
      // Sleek sci-fi helmet + glowing visor across eyes
      const helmet = this.addMesh(head, new THREE.SphereGeometry(0.172, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.58), shirt, 0, 0.17, -0.01);
      helmet.rotation.x = -0.12;
      const visor = this.addMesh(head, new THREE.CylinderGeometry(0.155, 0.152, 0.058, 18, 1, true, -0.95, 1.9), accent, 0, 0.175, 0.015);
      visor.rotation.y = Math.PI;
      return;
    }

    if (style === 'hoodie') {
      const hood = this.addMesh(head, new THREE.SphereGeometry(0.184, 20, 16, 0, Math.PI * 2, 0, Math.PI * 0.68), shirt, 0, 0.165, -0.025);
      hood.rotation.x = -0.32;
      const rim = this.addMesh(head, new THREE.TorusGeometry(0.15, 0.022, 10, 20), accent, 0, 0.155, 0.055);
      rim.rotation.x = 0.25;
      // Front fringe peeking out
      const tuft = this.addMesh(head, new THREE.ConeGeometry(0.04, 0.09, 8), hair, 0.02, 0.255, 0.12);
      tuft.rotation.set(0.6, 0, -0.4);
      return;
    }

    // Base sculpted hair volume (top + back)
    const cap = this.addMesh(head, new THREE.SphereGeometry(0.168, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.56), hair, 0, 0.175, -0.015, 0.98, 1.02, 1.02);
    cap.rotation.x = -0.22;
    this.addMesh(head, new THREE.SphereGeometry(0.152, 18, 12), hair, 0, 0.145, -0.055, 0.96, 1.05, 0.88);

    if (style === 'spiky') {
      const spikes: [number, number, number, number, number, number][] = [
        [0, 0.34, 0.04, 0.45, 0, 0],
        [-0.08, 0.32, 0.05, 0.4, 0, 0.55],
        [0.08, 0.32, 0.05, 0.4, 0, -0.55],
        [-0.12, 0.26, 0.01, 0.2, 0, 0.95],
        [0.12, 0.26, 0.01, 0.2, 0, -0.95],
        [0, 0.32, -0.07, -0.45, 0, 0],
      ];
      for (const [x, y, z, rx, ry, rz] of spikes) {
        const s = this.addMesh(head, new THREE.ConeGeometry(0.046, 0.13, 8), hair, x, y, z);
        s.rotation.set(rx, ry, rz);
      }
    } else if (style === 'bob') {
      this.addMesh(head, new THREE.CapsuleGeometry(0.055, 0.16, 8, 12), hair, -0.132, 0.11, -0.015).rotation.z = 0.12;
      this.addMesh(head, new THREE.CapsuleGeometry(0.055, 0.16, 8, 12), hair, 0.132, 0.11, -0.015).rotation.z = -0.12;
      // Smooth side bangs
      const b1 = this.addMesh(head, new THREE.CapsuleGeometry(0.032, 0.08, 6, 8), hair, 0.04, 0.245, 0.115);
      b1.rotation.set(0.35, 0, -0.65);
      const b2 = this.addMesh(head, new THREE.CapsuleGeometry(0.028, 0.07, 6, 8), hair, -0.05, 0.24, 0.115);
      b2.rotation.set(0.35, 0, 0.55);
    } else if (style === 'short') {
      const f1 = this.addMesh(head, new THREE.SphereGeometry(0.055, 10, 8), hair, 0, 0.265, 0.095, 1.5, 0.7, 0.8);
      f1.rotation.x = 0.25;
    } else {
      // 'swept' — modern stylized swept swoop + side locks
      const swoop1 = this.addMesh(head, new THREE.CapsuleGeometry(0.042, 0.12, 8, 10), hair, 0.03, 0.275, 0.095);
      swoop1.rotation.set(0.42, 0.15, -0.78);
      const swoop2 = this.addMesh(head, new THREE.CapsuleGeometry(0.034, 0.09, 6, 8), hair, -0.055, 0.265, 0.1);
      swoop2.rotation.set(0.45, -0.1, -0.45);
      this.addMesh(head, new THREE.CapsuleGeometry(0.03, 0.07, 6, 8), hair, -0.135, 0.195, 0.03);
      this.addMesh(head, new THREE.CapsuleGeometry(0.03, 0.07, 6, 8), hair, 0.135, 0.195, 0.03);
    }
  }

  applyPose(pose: HumanoidPoseData, options?: { body?: boolean; face?: boolean; rootMotion?: boolean }): void {
    const applyBody = options?.body !== false;
    const applyFace = options?.face !== false;
    const applyRoot = options?.rootMotion !== false;

    if (applyBody) {
      for (const [name, bone] of this.bones) {
        if (!applyFace && (name === 'head' || name === 'neck')) continue;
        const q = pose.bones[name];
        if (q) bone.quaternion.set(q[0], q[1], q[2], q[3]);
      }
      if (applyRoot && pose.hipsOffset) {
        const rest = this.restPos.get('hips');
        const hips = this.bones.get('hips');
        if (rest && hips) {
          hips.position.set(
            rest.x + pose.hipsOffset[0],
            Math.max(0.35, rest.y + pose.hipsOffset[1]),
            rest.z + pose.hipsOffset[2],
          );
        }
      }
    } else if (applyFace) {
      for (const name of ['neck', 'head'] as const) {
        const q = pose.bones[name];
        const bone = this.bones.get(name);
        if (q && bone) bone.quaternion.set(q[0], q[1], q[2], q[3]);
      }
      // Even in face-only mode, apply subtle head/body lean translation!
      if (applyRoot && pose.hipsOffset) {
        const rest = this.restPos.get('hips');
        const hips = this.bones.get('hips');
        if (rest && hips) {
          hips.position.set(rest.x + pose.hipsOffset[0] * 0.45, rest.y + pose.hipsOffset[1] * 0.3, rest.z + pose.hipsOffset[2] * 0.45);
        }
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
    const wideL = g('eyeWideLeft');
    const wideR = g('eyeWideRight');
    this.leftEyelidTop.scale.y = Math.max(0.08, 0.14 + blinkL * 0.95 - wideL * 0.08);
    this.leftEyelidTop.position.y = 0.022 - blinkL * 0.022 + wideL * 0.005;
    this.rightEyelidTop.scale.y = Math.max(0.08, 0.14 + blinkR * 0.95 - wideR * 0.08);
    this.rightEyelidTop.position.y = 0.022 - blinkR * 0.022 + wideR * 0.005;

    // Eye gaze
    this.leftEyeAim.position.set((g('eyeLookOutLeft') - g('eyeLookInLeft')) * 0.009, (g('eyeLookUpLeft') - g('eyeLookDownLeft')) * 0.009, 0);
    this.rightEyeAim.position.set((g('eyeLookInRight') - g('eyeLookOutRight')) * 0.009, (g('eyeLookUpRight') - g('eyeLookDownRight')) * 0.009, 0);

    // Eyebrows
    const browInnerUp = g('browInnerUp');
    const browOuterUpL = g('browOuterUpLeft');
    const browOuterUpR = g('browOuterUpRight');
    const browDownL = g('browDownLeft');
    const browDownR = g('browDownRight');
    this.leftBrow.position.y = 0.212 + (browInnerUp * 0.65 + browOuterUpL * 0.65 - browDownL * 0.85) * 0.024;
    this.leftBrow.rotation.z = (browOuterUpL - browInnerUp * 0.6 + browDownL * 0.55) * 0.35;
    this.rightBrow.position.y = 0.212 + (browInnerUp * 0.65 + browOuterUpR * 0.65 - browDownR * 0.85) * 0.024;
    this.rightBrow.rotation.z = -(browOuterUpR - browInnerUp * 0.6 + browDownR * 0.55) * 0.35;

    // Jaw & Sculpted Lips
    const jawOpen = g('jawOpen');
    const smileL = g('mouthSmileLeft');
    const smileR = g('mouthSmileRight');
    const frownL = g('mouthFrownLeft');
    const frownR = g('mouthFrownRight');
    const pucker = g('mouthPucker');
    const funnel = g('mouthFunnel');
    const mouthLeft = g('mouthLeft');
    const mouthRight = g('mouthRight');

    const widthScale = Math.max(0.45, 1 + (smileL + smileR) * 0.25 - (pucker * 0.45 + funnel * 0.25));
    const openH = 0.18 + jawOpen * 1.15 + funnel * 0.45;
    this.mouthInnerMesh.scale.set(1.15 * widthScale, openH, 0.55 + pucker * 0.45);
    this.mouthInnerMesh.position.set((mouthLeft - mouthRight) * 0.015, -jawOpen * 0.015, 0.015);
    this.upperLipMesh.position.set((mouthLeft - mouthRight) * 0.012, 0.007 + (smileL + smileR) * 0.004, 0.025 + pucker * 0.01);
    this.upperLipMesh.scale.set(1, widthScale, 1);
    this.lowerLipMesh.position.set((mouthLeft - mouthRight) * 0.012, -0.007 - jawOpen * 0.032, 0.024 + pucker * 0.01);
    this.lowerLipMesh.scale.set(1, widthScale, 1);

    this.leftMouthCorner.position.set(0.034 * widthScale, (smileL - frownL) * 0.02 - jawOpen * 0.008, 0.022 + pucker * 0.01);
    this.rightMouthCorner.position.set(-0.034 * widthScale, (smileR - frownR) * 0.02 - jawOpen * 0.008, 0.022 + pucker * 0.01);

    // Cheek puff
    const puff = 1 + g('cheekPuff') * 0.55;
    this.leftCheek.scale.set(1.1 * puff, 0.72 * puff, 0.55 * puff);
    this.rightCheek.scale.set(1.1 * puff, 0.72 * puff, 0.55 * puff);
  }

  getBoneObject(name: HumanoidBoneName): THREE.Object3D | null {
    return this.bones.get(name) ?? null;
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
    for (const t of this.textures) t.dispose();
  }
}

/**
 * Bone name aliases for automatic retargeting onto imported GLTF / GLB / VRM / Mixamo / ReadyPlayerMe / Meshy / Tripo / Godot avatars.
 */
const BONE_PATTERNS: Record<HumanoidBodyBoneName, RegExp[]> = {
  hips: [/^mixamorig:?hips$/i, /^hips$/i, /^pelvis$/i, /j_bip_c_hips/i, /^root_hips$/i, /^cc_base_hip$/i, /hip/i],
  spine: [/^mixamorig:?spine$/i, /^spine$/i, /^spine_?0?1$/i, /j_bip_c_spine/i, /^cc_base_waist$/i],
  chest: [/^mixamorig:?spine2$/i, /^mixamorig:?spine1$/i, /^chest$/i, /^upperchest$/i, /^spine_?0?2$/i, /j_bip_c_chest/i, /^cc_base_spine02$/i],
  neck: [/^mixamorig:?neck$/i, /^neck$/i, /j_bip_c_neck/i, /^cc_base_neck/i],
  head: [/^mixamorig:?head$/i, /^head$/i, /j_bip_c_head/i, /^cc_base_head$/i],
  leftUpperArm: [/^mixamorig:?leftarm$/i, /^leftupperarm$/i, /^upperarm[_.]?l$/i, /^arm[_.]?l$/i, /j_bip_l_upperarm/i, /left_?upper_?arm/i, /l_upperarm/i],
  leftLowerArm: [/^mixamorig:?leftforearm$/i, /^leftlowerarm$/i, /^lowerarm[_.]?l$/i, /^forearm[_.]?l$/i, /j_bip_l_lowerarm/i, /left_?forearm/i, /l_forearm/i],
  leftHand: [/^mixamorig:?lefthand$/i, /^lefthand$/i, /^hand[_.]?l$/i, /j_bip_l_hand/i, /left_?hand/i, /l_hand/i],
  rightUpperArm: [/^mixamorig:?rightarm$/i, /^rightupperarm$/i, /^upperarm[_.]?r$/i, /^arm[_.]?r$/i, /j_bip_r_upperarm/i, /right_?upper_?arm/i, /r_upperarm/i],
  rightLowerArm: [/^mixamorig:?rightforearm$/i, /^rightlowerarm$/i, /^lowerarm[_.]?r$/i, /^forearm[_.]?r$/i, /j_bip_r_lowerarm/i, /right_?forearm/i, /r_forearm/i],
  rightHand: [/^mixamorig:?righthand$/i, /^righthand$/i, /^hand[_.]?r$/i, /j_bip_r_hand/i, /right_?hand/i, /r_hand/i],
  leftUpperLeg: [/^mixamorig:?leftupleg$/i, /^leftupperleg$/i, /^thigh[_.]?l$/i, /^upleg[_.]?l$/i, /j_bip_l_upperleg/i, /left_?thigh/i, /l_thigh/i],
  leftLowerLeg: [/^mixamorig:?leftleg$/i, /^leftlowerleg$/i, /^shin[_.]?l$/i, /^calf[_.]?l$/i, /j_bip_l_lowerleg/i, /left_?calf/i, /l_calf/i],
  leftFoot: [/^mixamorig:?leftfoot$/i, /^leftfoot$/i, /^foot[_.]?l$/i, /j_bip_l_foot/i, /left_?foot/i, /l_foot/i],
  rightUpperLeg: [/^mixamorig:?rightupleg$/i, /^rightupperleg$/i, /^thigh[_.]?r$/i, /^upleg[_.]?r$/i, /j_bip_r_upperleg/i, /right_?thigh/i, /r_thigh/i],
  rightLowerLeg: [/^mixamorig:?rightleg$/i, /^rightlowerleg$/i, /^shin[_.]?r$/i, /^calf[_.]?r$/i, /j_bip_r_lowerleg/i, /right_?calf/i, /r_calf/i],
  rightFoot: [/^mixamorig:?rightfoot$/i, /^rightfoot$/i, /^foot[_.]?r$/i, /j_bip_r_foot/i, /right_?foot/i, /r_foot/i],
};

function makeFingerPatterns(side: 'left' | 'right'): Partial<Record<HumanoidFingerBoneName, RegExp[]>> {
  const S = side === 'left' ? 'left' : 'right';
  const ch = side === 'left' ? 'l' : 'r';
  const p = (finger: string, alt: string | null, seg: string, num: 1 | 2 | 3): RegExp[] => {
    const fRe = alt ? `(?:${finger}|${alt})` : finger;
    return [
      new RegExp(`^${S}${finger}${seg}$`, 'i'),
      new RegExp(`^(?:mixamorig\\d*:?)?${S}hand${fRe}${num}$`, 'i'),
      new RegExp(`^cc_base_${ch}_${fRe}${num}$`, 'i'),
      new RegExp(`j_bip_${ch}_${fRe}${num}`, 'i'),
      new RegExp(`^${fRe}[_.]?0?${num}[_.]?${ch}$`, 'i'),
      new RegExp(`^${S}[_.]?${fRe}[_.]?(?:${seg}|0?${num})$`, 'i'),
    ];
  };
  return {
    [`${S}ThumbMetacarpal`]: p('Thumb', null, 'Metacarpal', 1),
    [`${S}ThumbProximal`]: p('Thumb', null, 'Proximal', 2),
    [`${S}ThumbDistal`]: p('Thumb', null, 'Distal', 3),
    [`${S}IndexProximal`]: p('Index', null, 'Proximal', 1),
    [`${S}IndexIntermediate`]: p('Index', null, 'Intermediate', 2),
    [`${S}IndexDistal`]: p('Index', null, 'Distal', 3),
    [`${S}MiddleProximal`]: p('Middle', null, 'Proximal', 1),
    [`${S}MiddleIntermediate`]: p('Middle', null, 'Intermediate', 2),
    [`${S}MiddleDistal`]: p('Middle', null, 'Distal', 3),
    [`${S}RingProximal`]: p('Ring', null, 'Proximal', 1),
    [`${S}RingIntermediate`]: p('Ring', null, 'Intermediate', 2),
    [`${S}RingDistal`]: p('Ring', null, 'Distal', 3),
    [`${S}LittleProximal`]: p('Little', 'Pinky', 'Proximal', 1),
    [`${S}LittleIntermediate`]: p('Little', 'Pinky', 'Intermediate', 2),
    [`${S}LittleDistal`]: p('Little', 'Pinky', 'Distal', 3),
  } as Partial<Record<HumanoidFingerBoneName, RegExp[]>>;
}

const FINGER_BONE_PATTERNS: Record<HumanoidFingerBoneName, RegExp[]> = {
  ...makeFingerPatterns('left'),
  ...makeFingerPatterns('right'),
} as Record<HumanoidFingerBoneName, RegExp[]>;

/**
 * Wraps any imported GLB / GLTF / VRM scene root, auto-normalizes its scale & grounding
 * (so models from ReadyPlayerMe, Meshy, Tripo3D, Sketchfab, Poly Pizza, or Mixamo stand ~1.76m tall at y = 0!),
 * and automatically binds SkinnedMesh bones + 52 ARKit / VRM facial morph targets!
 */
export class GltfHumanoidAdapter implements HumanoidPoseTarget {
  readonly root = new THREE.Group();
  private readonly boneMap = new Map<HumanoidBoneName, THREE.Object3D>();
  private readonly allBonesByName = new Map<string, THREE.Object3D>();
  private readonly restQuats = new Map<HumanoidBoneName, THREE.Quaternion>();
  private readonly allBoneRest = new Map<THREE.Object3D, { position: THREE.Vector3; quaternion: THREE.Quaternion }>();
  private readonly restHipsPos = new THREE.Vector3();
  private turns = new Map<HumanoidBoneName, Retarget>();
  /** Metres of the pose's hip movement to this skeleton's hips parent's own units. */
  private readonly hipsFrame = new THREE.Matrix3();
  private readonly morphMeshes: THREE.Mesh[] = [];
  private readonly morphLookup = new Map<THREE.Mesh, Map<string, number>>();
  private readonly drivenMorphs = new Map<THREE.Mesh, Set<number>>();
  readonly foundBones: HumanoidBoneName[] = [];
  readonly foundMorphCount: number;
  readonly foundMorphNames: string[];
  readonly totalBoneCount: number;
  readonly fingerBoneCount: number;

  constructor(model: THREE.Object3D, normalizeHeight = 1.76, ownSize = false) {
    // Auto-normalize scale & ground-align models imported from online AI generators or asset stores
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    if (!ownSize && !box.isEmpty()) {
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const h = size.y;
      if (h > 0.001 && (h < 0.4 || h > 4.0)) {
        const s = normalizeHeight / h;
        model.scale.multiplyScalar(s);
        model.updateMatrixWorld(true);
        box.setFromObject(model);
        box.getCenter(center);
      }
      // Ground feet cleanly at y = 0 and center horizontally on X/Z
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y -= box.min.y;
    }

    this.root.add(model);
    let morphCount = 0;
    const uniqueMorphs = new Set<string>();
    const allBones: THREE.Object3D[] = [];
    let fingerCount = 0;

    model.traverse((obj) => {
      if ((obj as THREE.Bone).isBone || obj.type === 'Bone') {
        allBones.push(obj);
        if (obj.name) {
          const lower = obj.name.toLowerCase();
          if (!this.allBonesByName.has(lower)) this.allBonesByName.set(lower, obj);
        }
        this.allBoneRest.set(obj, { position: obj.position.clone(), quaternion: obj.quaternion.clone() });
        if (/(thumb|index|middle|ring|little|pinky)/i.test(obj.name)) fingerCount++;
      }
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
        this.morphMeshes.push(mesh);
        const lowerMap = new Map<string, number>();
        for (const [k, idx] of Object.entries(mesh.morphTargetDictionary)) {
          uniqueMorphs.add(k);
          lowerMap.set(k.toLowerCase(), idx);
        }
        this.morphLookup.set(mesh, lowerMap);
        this.drivenMorphs.set(mesh, new Set());
        morphCount += Object.keys(mesh.morphTargetDictionary).length;
      }
    });

    // Priority-ordered bone matching: exact canonical names always beat loose fallback regexes.
    const usedBones = new Set<THREE.Object3D>();
    const matchTable = (entries: [HumanoidBoneName, RegExp[]][], recordCore: boolean): void => {
      for (const [canonical, regexes] of entries) {
        let bestBone: THREE.Object3D | null = null;
        let bestRank = Infinity;
        for (const boneObj of allBones) {
          if (usedBones.has(boneObj)) continue;
          const clean = boneObj.name.trim();
          const rank = regexes.findIndex((rx) => rx.test(clean));
          if (rank !== -1 && rank < bestRank) {
            bestRank = rank;
            bestBone = boneObj;
            if (rank === 0) break;
          }
        }
        if (bestBone) {
          usedBones.add(bestBone);
          this.boneMap.set(canonical, bestBone);
          this.restQuats.set(canonical, bestBone.quaternion.clone());
          if (recordCore) this.foundBones.push(canonical);
          if (canonical === 'hips') this.restHipsPos.copy(bestBone.position);
        }
      }
    };
    matchTable(Object.entries(BONE_PATTERNS) as [HumanoidBoneName, RegExp[]][], true);
    matchTable(Object.entries(FINGER_BONE_PATTERNS) as [HumanoidBoneName, RegExp[]][], false);

    this.foundMorphCount = morphCount;
    this.foundMorphNames = [...uniqueMorphs].sort();
    this.totalBoneCount = allBones.length;
    this.fingerBoneCount = fingerCount;

    this.turns = retargets(this.root, this.boneMap);
    const hips = this.boneMap.get('hips');
    if (hips?.parent) {
      // poses move the hips of a body whose hips are 0.92 up; shorter and taller ones move in proportion
      const height = hips.getWorldPosition(new THREE.Vector3()).y;
      const scale = height > 0.05 ? height / 0.92 : 1;
      this.hipsFrame.setFromMatrix4(hips.parent.matrixWorld).invert().multiplyScalar(scale);
    }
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
      const turn = this.turns.get(name);
      if (q && turn) {
        _q.set(q[0], q[1], q[2], q[3]);
        if (_q.lengthSq() > 1e-8) _q.normalize();
        else _q.identity();
        bone.quaternion.copy(turn.before).multiply(_q).multiply(turn.after);
      }
    }

    if (applyBody && applyRoot && pose.hipsOffset) {
      const hips = this.boneMap.get('hips');
      if (hips) {
        const clampedY = Math.max(-0.55, Math.min(0.85, Number.isFinite(pose.hipsOffset[1]) ? pose.hipsOffset[1] : 0));
        const ox = Number.isFinite(pose.hipsOffset[0]) ? pose.hipsOffset[0] : 0;
        const oz = Number.isFinite(pose.hipsOffset[2]) ? pose.hipsOffset[2] : 0;
        hips.position.set(ox, clampedY, oz).applyMatrix3(this.hipsFrame).add(this.restHipsPos);
      }
    }

    if (applyFace && pose.blendshapes && this.morphMeshes.length > 0) {
      const entries = Object.entries(pose.blendshapes);
      for (const mesh of this.morphMeshes) {
        const dict = mesh.morphTargetDictionary!;
        const infl = mesh.morphTargetInfluences!;
        const lower = this.morphLookup.get(mesh);
        const prevDriven = this.drivenMorphs.get(mesh)!;
        const nextDriven = new Set<number>();
        const setWeight = (idx: number, raw: number): void => {
          if (!Number.isFinite(raw)) return;
          infl[idx] = Math.max(0, Math.min(1, raw));
          nextDriven.add(idx);
        };
        for (const [key, val] of entries) {
          const idx = dict[key] ?? lower?.get(key.toLowerCase());
          if (idx !== undefined) setWeight(idx, val);
        }
        const jaw = pose.blendshapes['jawOpen'] ?? 0;
        if (dict['viseme_aa'] !== undefined && dict['jawOpen'] === undefined) setWeight(dict['viseme_aa'], jaw);
        if (dict['aa'] !== undefined && dict['jawOpen'] === undefined) setWeight(dict['aa'], jaw);
        const blink = ((pose.blendshapes['eyeBlinkLeft'] ?? 0) + (pose.blendshapes['eyeBlinkRight'] ?? 0)) * 0.5;
        if (dict['blink'] !== undefined && dict['eyeBlinkLeft'] === undefined && dict['eyeBlinkRight'] === undefined) setWeight(dict['blink'], blink);
        const smile = ((pose.blendshapes['mouthSmileLeft'] ?? 0) + (pose.blendshapes['mouthSmileRight'] ?? 0)) * 0.5;
        if (dict['happy'] !== undefined && dict['mouthSmileLeft'] === undefined && dict['mouthSmileRight'] === undefined) setWeight(dict['happy'], smile);

        for (const oldIdx of prevDriven) {
          if (!nextDriven.has(oldIdx)) infl[oldIdx] = 0;
        }
        this.drivenMorphs.set(mesh, nextDriven);
      }
    }
  }

  getBoneObject(name: HumanoidBoneName | string): THREE.Object3D | null {
    return this.boneMap.get(name as HumanoidBoneName) ?? this.allBonesByName.get(name.toLowerCase()) ?? null;
  }

  resetPose(): void {
    for (const [bone, rest] of this.allBoneRest) {
      bone.quaternion.copy(rest.quaternion);
      bone.position.copy(rest.position);
    }
    for (const [name, bone] of this.boneMap) {
      const rest = this.restQuats.get(name);
      if (rest) bone.quaternion.copy(rest);
    }
    const hips = this.boneMap.get('hips');
    if (hips) hips.position.copy(this.restHipsPos);
    for (const mesh of this.morphMeshes) {
      mesh.morphTargetInfluences?.fill(0);
      this.drivenMorphs.get(mesh)?.clear();
    }
  }

  dispose(): void {
    disposeObject3D(this.root);
  }
}

/** Dispose all geometries, materials, textures (including ShaderMaterial uniforms), and skeletons in a Three.js hierarchy once each. */
export function disposeObject3D(root: THREE.Object3D): void {
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedTextures = new Set<THREE.Texture>();
  const disposedSkeletons = new Set<THREE.Skeleton>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposeTex = (val: unknown): void => {
    if (val && typeof val === 'object' && (val as THREE.Texture).isTexture && !disposedTextures.has(val as THREE.Texture)) {
      disposedTextures.add(val as THREE.Texture);
      (val as THREE.Texture).dispose();
    }
  };
  root.traverse((obj) => {
    const skinned = obj as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton && !disposedSkeletons.has(skinned.skeleton)) {
      disposedSkeletons.add(skinned.skeleton);
      skinned.skeleton.dispose();
    }
    const renderable = obj as { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
    if (renderable.geometry && !disposedGeometries.has(renderable.geometry)) {
      disposedGeometries.add(renderable.geometry);
      renderable.geometry.dispose();
    }
    if (renderable.material) {
      const mats = Array.isArray(renderable.material) ? renderable.material : [renderable.material];
      for (const m of mats) {
        if (!m || disposedMaterials.has(m)) continue;
        disposedMaterials.add(m);
        for (const val of Object.values(m as unknown as Record<string, unknown>)) {
          disposeTex(val);
        }
        const uniforms = (m as THREE.ShaderMaterial).uniforms;
        if (uniforms && typeof uniforms === 'object') {
          for (const u of Object.values(uniforms)) {
            if (u && typeof u === 'object' && 'value' in u) disposeTex((u as { value: unknown }).value);
          }
        }
        m.dispose();
      }
    }
  });
}
