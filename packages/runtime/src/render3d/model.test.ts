import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GltfHumanoidAdapter } from './humanoid-rig';
import { ModelAnimator } from './model-animator';
import { ModelFace, blinkAt, setMorphs } from './model-face';
import { applyLooks3D } from './looks3d';
import { Renderer3D } from './renderer3d';

const bone = (name: string, parent: THREE.Object3D, at: [number, number, number], turn?: THREE.Euler): THREE.Bone => {
  const b = new THREE.Bone();
  b.name = name;
  parent.updateMatrixWorld(true);
  // `at` and `turn` are in model space; the bone keeps them in its parent's
  const world = new THREE.Matrix4().compose(new THREE.Vector3(...at), new THREE.Quaternion().setFromEuler(turn ?? new THREE.Euler()), new THREE.Vector3(1, 1, 1));
  new THREE.Matrix4().copy(parent.matrixWorld).invert().multiply(world).decompose(b.position, b.quaternion, b.scale);
  parent.add(b);
  b.updateMatrixWorld(true);
  return b;
};

/** A skeleton as a modelling tool exports it: arms out in an A pose and every bone with axes of its own. */
function aPosed(axes: THREE.Euler): { root: THREE.Group; bones: Record<string, THREE.Bone> } {
  const root = new THREE.Group();
  const hips = bone('hips', root, [0, 1, 0], axes);
  const chest = bone('chest', hips, [0, 1.3, 0], axes);
  const shoulder = bone('leftShoulder', chest, [0.08, 1.45, 0], new THREE.Euler(0.3, 0.1, -1.2));
  const upper = bone('leftUpperArm', shoulder, [0.2, 1.45, 0], axes);
  const lower = bone('leftLowerArm', upper, [0.4, 1.25, 0], new THREE.Euler(0.7, -0.4, 0.2));
  const hand = bone('leftHand', lower, [0.6, 1.05, 0], axes);
  const neck = bone('neck', chest, [0, 1.5, 0], axes);
  return { root, bones: { hips, chest, upper, lower, hand, neck } };
}

const way = (from: THREE.Object3D, to: THREE.Object3D): THREE.Vector3 => {
  from.updateWorldMatrix(true, true);
  to.updateWorldMatrix(true, false);
  return to.getWorldPosition(new THREE.Vector3()).sub(from.getWorldPosition(new THREE.Vector3())).normalize();
};
const none: [number, number, number, number] = [0, 0, 0, 1];
const turn = (x: number, y: number, z: number): [number, number, number, number] => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)).toArray();

describe('posing an imported skeleton', () => {
  for (const [label, axes] of [['model axes', new THREE.Euler()], ['Blender-like bone axes', new THREE.Euler(1.2, -0.6, 0.9)]] as const) {
    it(`means the same as on the built-in avatar (${label})`, () => {
      const { root, bones } = aPosed(axes);
      const adapter = new GltfHumanoidAdapter(root, undefined, true);
      const arms = { leftUpperArm: none, leftLowerArm: none, chest: none };
      adapter.applyPose({ bones: arms });
      // no turn at all is the neutral stance: arms hanging, though the model was made in an A pose
      expect(way(bones.upper!, bones.lower!).y).toBeCloseTo(-1, 4);
      expect(way(bones.lower!, bones.hand!).y).toBeCloseTo(-1, 4);
      // a turn about the model's left-right axis swings the hanging arm forwards or back, never sideways
      adapter.applyPose({ bones: { ...arms, leftUpperArm: turn(-Math.PI / 2, 0, 0) } });
      expect(way(bones.upper!, bones.lower!).z).toBeCloseTo(1, 4);
      // and a turn of the chest carries the arm with it
      adapter.applyPose({ bones: { ...arms, chest: turn(0, Math.PI / 2, 0), leftUpperArm: turn(-Math.PI / 2, 0, 0) } });
      expect(way(bones.upper!, bones.lower!).x).toBeCloseTo(1, 4);
    });
  }

  it('moves the hips in the model\'s directions and in proportion to the body', () => {
    const { root, bones } = aPosed(new THREE.Euler(1.2, -0.6, 0.9));
    const adapter = new GltfHumanoidAdapter(root, undefined, true);
    adapter.applyPose({ bones: {}, hipsOffset: [0, 0.092, 0] });
    expect(bones.hips!.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(1 + 0.1, 4);
    adapter.resetPose();
    expect(bones.hips!.position.y).toBeCloseTo(1, 4);
  });

  it('retargets a full generated 55-bone skeleton + 52 ARKit blendshapes cleanly across every joint chain', () => {
    const ARKIT_52 = [
      'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
      'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
      'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight',
      'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight',
      'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight',
      'jawForward', 'jawLeft', 'jawOpen', 'jawRight',
      'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight',
      'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight',
      'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
      'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
      'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
      'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut',
    ];

    const root = new THREE.Group();
    const axes = new THREE.Euler(0.9, -0.4, 0.6);
    const hips = bone('hips', root, [0, 0.89, 0], axes);
    const spine = bone('spine', hips, [0, 1.01, 0], axes);
    const chest = bone('chest', spine, [0, 1.16, 0], axes);
    const upperChest = bone('upperChest', chest, [0, 1.31, 0], axes);
    const neck = bone('neck', upperChest, [0, 1.48, 0], axes);
    const head = bone('head', neck, [0, 1.59, 0], axes);
    bone('jaw', head, [0, 1.54, 0.06], axes);
    bone('leftEye', head, [0.035, 1.63, 0.09], axes);
    bone('rightEye', head, [-0.035, 1.63, 0.09], axes);

    const buildArm = (side: 'left' | 'right', sign: number) => {
      const sh = bone(`${side}Shoulder`, upperChest, [sign * 0.02, 1.41, -0.04], new THREE.Euler(0.2, 0.1 * sign, -1.1 * sign));
      const ua = bone(`${side}UpperArm`, sh, [sign * 0.2, 1.41, -0.06], axes);
      const la = bone(`${side}LowerArm`, ua, [sign * 0.3, 1.14, -0.06], axes);
      const hand = bone(`${side}Hand`, la, [sign * 0.39, 0.87, 0.0], axes);
      const fingers: THREE.Bone[] = [];
      for (const f of ['Index', 'Middle', 'Ring', 'Little']) {
        const p = bone(`${side}${f}Proximal`, hand, [sign * 0.39, 0.81, 0.05], axes);
        const m = bone(`${side}${f}Intermediate`, p, [sign * 0.39, 0.76, 0.06], axes);
        const d = bone(`${side}${f}Distal`, m, [sign * 0.39, 0.73, 0.07], axes);
        fingers.push(p, m, d);
      }
      const tm = bone(`${side}ThumbMetacarpal`, hand, [sign * 0.36, 0.84, 0.04], axes);
      const tp = bone(`${side}ThumbProximal`, tm, [sign * 0.34, 0.81, 0.06], axes);
      const td = bone(`${side}ThumbDistal`, tp, [sign * 0.33, 0.79, 0.07], axes);
      fingers.push(tm, tp, td);
      return { sh, ua, la, hand, fingers };
    };
    const leftArm = buildArm('left', 1);
    const rightArm = buildArm('right', -1);

    const buildLeg = (side: 'left' | 'right', sign: number) => {
      const ul = bone(`${side}UpperLeg`, hips, [sign * 0.1, 0.86, -0.03], axes);
      const ll = bone(`${side}LowerLeg`, ul, [sign * 0.13, 0.47, -0.08], axes);
      const ft = bone(`${side}Foot`, ll, [sign * 0.13, 0.13, -0.13], axes);
      const toes = bone(`${side}Toes`, ft, [sign * 0.17, 0.03, 0.07], axes);
      return { ul, ll, ft, toes };
    };
    const leftLeg = buildLeg('left', 1);
    const rightLeg = buildLeg('right', -1);

    const faceMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial());
    faceMesh.morphTargetDictionary = Object.fromEntries(ARKIT_52.map((k, i) => [k, i]));
    faceMesh.morphTargetInfluences = new Array(ARKIT_52.length).fill(0);
    const mouthMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshStandardMaterial());
    mouthMesh.morphTargetDictionary = { jawOpen: 0, mouthSmileLeft: 1, mouthSmileRight: 2 };
    mouthMesh.morphTargetInfluences = [0, 0, 0];
    root.add(faceMesh, mouthMesh);

    const adapter = new GltfHumanoidAdapter(root, undefined, true);
    expect(adapter.totalBoneCount).toBe(55);
    expect(adapter.fingerBoneCount).toBe(30);
    expect(adapter.foundBones).toHaveLength(17);
    expect(adapter.foundMorphNames).toHaveLength(52);

    // 1. Neutral stance: limbs hang down cleanly, feet keep flat floor stance, fingers follow hands rigidly
    const restFingerDist = leftArm.hand.getWorldPosition(new THREE.Vector3()).distanceTo(leftArm.fingers[3]!.getWorldPosition(new THREE.Vector3()));
    const neutralBones = Object.fromEntries(adapter.foundBones.map((b) => [b, none])) as Record<string, [number, number, number, number]>;
    adapter.applyPose({ bones: neutralBones });
    expect(way(leftArm.ua, leftArm.la).y).toBeCloseTo(-1, 4);
    expect(way(rightArm.ua, rightArm.la).y).toBeCloseTo(-1, 4);
    expect(way(leftLeg.ul, leftLeg.ll).y).toBeCloseTo(-1, 4);
    expect(way(rightLeg.ul, rightLeg.ll).y).toBeCloseTo(-1, 4);
    // Foot remains flat (toes stay below ankle y, pointing forward +Z)
    const footDir = way(leftLeg.ft, leftLeg.toes);
    expect(footDir.z).toBeGreaterThan(0.8);
    expect(footDir.y).toBeLessThan(0);

    // 2. Stride pose: left thigh swings forward (+Z), right thigh swings back (-Z), right arm swings forward (+Z), fingers stay rigidly attached
    adapter.applyPose({
      bones: {
        ...neutralBones,
        leftUpperLeg: turn(-0.6, 0, 0),
        rightUpperLeg: turn(0.5, 0, 0),
        rightLowerLeg: turn(0.7, 0, 0),
        rightUpperArm: turn(-0.7, 0, 0),
        leftUpperArm: turn(0.5, 0, 0),
        head: turn(0, 0.4, 0),
      },
      hipsOffset: [0, -2.0, 0], // extreme downward offset must be clamped so feet never bury underground
      blendshapes: Object.fromEntries(ARKIT_52.map((k, i) => [k, i === 24 ? 1.5 : 0.35])),
    });
    expect(way(leftLeg.ul, leftLeg.ll).z).toBeGreaterThan(0.45);
    expect(way(rightLeg.ul, rightLeg.ll).z).toBeLessThan(-0.35);
    expect(way(rightArm.ua, rightArm.la).z).toBeGreaterThan(0.55);
    const posedFingerDist = leftArm.hand.getWorldPosition(new THREE.Vector3()).distanceTo(leftArm.fingers[3]!.getWorldPosition(new THREE.Vector3()));
    expect(posedFingerDist).toBeCloseTo(restFingerDist, 4);
    // Hips Y clamped safely above floor
    expect(hips.getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(0.3);
    // All 52 ARKit blendshapes applied & clamped to [0, 1] across both faceMesh and mouthMesh
    expect(faceMesh.morphTargetInfluences![24]).toBe(1);
    expect(mouthMesh.morphTargetInfluences![0]).toBe(1);
    expect(faceMesh.morphTargetInfluences![0]).toBeCloseTo(0.35, 4);

    // 3. Subsequent frame omitting jawOpen resets it cleanly back to 0 (no stuck expressions!)
    adapter.applyPose({ bones: neutralBones, blendshapes: { eyeBlinkLeft: 0.9 } });
    expect(faceMesh.morphTargetInfluences![24]).toBe(0);
    expect(mouthMesh.morphTargetInfluences![0]).toBe(0);
    expect(faceMesh.morphTargetInfluences![8]).toBeCloseTo(0.9, 4);

    // 4. resetPose restores all 55 bones and zeros all 52 morphs
    upperChest.quaternion.setFromEuler(new THREE.Euler(0.5, 0.2, 0.1));
    adapter.resetPose();
    expect(faceMesh.morphTargetInfluences!.every((v) => v === 0)).toBe(true);
    expect(mouthMesh.morphTargetInfluences!.every((v) => v === 0)).toBe(true);
    expect(hips.position.y).toBeCloseTo(0.89, 4);
  });
});

describe('imported clips', () => {
  const clip = (name: string, y: number): THREE.AnimationClip => new THREE.AnimationClip(name, 1, [new THREE.VectorKeyframeTrack('arm.position', [0, 1], [0, y, 0, 0, y, 0])]);

  it('play by name, fade across and stop', () => {
    const root = new THREE.Group();
    const arm = bone('arm', root, [0, 0, 0]);
    const player = new ModelAnimator(root, [clip('idle', 1), clip('walk', 3)]);
    expect(player.names).toEqual(['idle', 'walk']);
    player.update(0.1);
    expect(arm.position.y).toBe(0);
    player.play('idle');
    player.update(0.1);
    expect(arm.position.y).toBeCloseTo(1);
    player.play('walk');
    player.update(0.125);
    expect(arm.position.y).toBeGreaterThan(1.2);
    expect(arm.position.y).toBeLessThan(2.8);
    player.update(0.5);
    expect(arm.position.y).toBeCloseTo(3);
    player.play('');
    player.update(0.5);
    expect(player.playing).toBeUndefined();
    expect(arm.position.y).toBeCloseTo(0);
  });

  it('suspends baked ModelAnimator clips during active body mocap and cleanly resumes once body mocap stops', () => {
    const { root, bones } = aPosed(new THREE.Euler());
    const tail = bone('tail', bones.hips!, [0, 0.9, -0.2]);
    const restTailY = tail.position.y;
    const baked = new THREE.AnimationClip('idle', 1, [
      new THREE.VectorKeyframeTrack('tail.position', [0, 0.5, 1], [0, restTailY, -0.2, 0, restTailY + 0.8, -0.2, 0, restTailY, -0.2]),
    ]);
    const adapter = new GltfHumanoidAdapter(root, undefined, true);
    const animator = new ModelAnimator(root, [baked]);
    animator.play('idle');

    const entityId = 7;
    const node = {
      id: entityId,
      group: new THREE.Group().add(adapter.root),
      activeTier: 'high' as const,
      avatar: adapter,
      animator,
      face: new ModelFace(),
      mocapBodyActive: false,
    };
    const fakeRenderer = {
      elapsed: 0,
      nodes: new Map([[entityId, node]]),
      pendingPoses: new Map(),
    };
    const fakeEntity = { id: entityId, get: () => undefined };
    const step = (dt: number): void => {
      fakeRenderer.elapsed += dt;
      (Renderer3D.prototype as unknown as { syncEntityPoseAndAnimation(e: unknown, n: unknown, dt: number): void }).syncEntityPoseAndAnimation.call(
        fakeRenderer,
        fakeEntity,
        node,
        dt,
      );
    };

    // 1. Before mocap: baked clip advances tail.position.y cleanly
    step(0.25);
    expect(tail.position.y).toBeGreaterThan(restTailY + 0.3);

    // 2. Start body mocap -> ModelAnimator is suspended and unmapped tail resets to bind pose
    Renderer3D.prototype.applyMocapPose.call(
      fakeRenderer as unknown as Renderer3D,
      entityId,
      { bones: { leftUpperArm: turn(-Math.PI / 2, 0, 0) } },
      { body: true, face: false },
    );
    step(0.25);
    expect(node.mocapBodyActive).toBe(true);
    expect(tail.position.y).toBeCloseTo(restTailY, 4);
    expect(way(bones.upper!, bones.lower!).z).toBeGreaterThan(0.8);

    // Further steps while body mocap is active keep ModelAnimator suspended
    step(0.25);
    expect(tail.position.y).toBeCloseTo(restTailY, 4);

    // 3. Stop mocap via clearMocapPose -> body ownership releases and baked clip resumes cleanly!
    Renderer3D.prototype.clearMocapPose.call(fakeRenderer as unknown as Renderer3D, entityId);
    expect(node.mocapBodyActive).toBe(false);
    expect(fakeRenderer.pendingPoses.has(entityId)).toBe(false);

    step(0.2);
    expect(node.mocapBodyActive).toBe(false);
    expect(tail.position.y).toBeGreaterThan(restTailY + 0.2);

    // 4. Transitioning from body mocap to face-only mocap also releases body ownership and resumes baked clip
    Renderer3D.prototype.applyMocapPose.call(
      fakeRenderer as unknown as Renderer3D,
      entityId,
      { bones: { leftUpperArm: turn(-Math.PI / 2, 0, 0) } },
      { body: true, face: true },
    );
    step(0.1);
    expect(node.mocapBodyActive).toBe(true);
    expect(tail.position.y).toBeCloseTo(restTailY, 4);

    Renderer3D.prototype.applyMocapPose.call(
      fakeRenderer as unknown as Renderer3D,
      entityId,
      { bones: {}, blendshapes: { jawOpen: 0.7 } },
      { body: false, face: true },
    );
    step(0.15);
    expect(node.mocapBodyActive).toBe(false);
    expect(tail.position.y).toBeGreaterThan(restTailY + 0.2);
  });
});

describe('face shapes', () => {
  const faced = (): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    mesh.morphTargetDictionary = { jawOpen: 0, eyeBlinkLeft: 1, eyeBlinkRight: 2 };
    mesh.morphTargetInfluences = [0, 0, 0];
    return mesh;
  };

  it('follow the component, and go back to rest when a name is taken out', () => {
    const face = new ModelFace();
    const mesh = faced();
    expect(face.weights(undefined, 0, 1)).toBeUndefined();
    setMorphs(mesh, face.weights({ weights: { jawOpen: 2, nothing: 1 } }, 0, 1)!);
    expect(mesh.morphTargetInfluences).toEqual([1, 0, 0]);
    setMorphs(mesh, face.weights({ weights: { eyeBlinkLeft: 0.5 } }, 0, 1)!);
    expect(mesh.morphTargetInfluences).toEqual([0, 0.5, 0]);
    setMorphs(mesh, face.weights(undefined, 0, 1)!);
    expect(mesh.morphTargetInfluences).toEqual([0, 0, 0]);
  });

  it('blink by themselves when asked', () => {
    const times = Array.from({ length: 800 }, (_, i) => blinkAt(i * 0.01, 3));
    expect(Math.max(...times)).toBeGreaterThan(0.95);
    expect(times.filter((v) => v === 0).length).toBeGreaterThan(700);
    const face = new ModelFace();
    const at = times.findIndex((v) => v > 0.9) * 0.01;
    expect(face.weights({ weights: {}, autoBlink: true }, at, 3)!.eyeBlinkLeft).toBeGreaterThan(0.9);
  });
});

describe('the look a generated model asks for', () => {
  it('draws toon bands and an ink line that moves with the face, and leaves others alone', () => {
    const plain = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const inked = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
    inked.material.userData = { tw_shading: 'toon', tw_bands: 3, tw_outline: 0.004, tw_ink: '#102030' };
    inked.morphTargetDictionary = { jawOpen: 0 };
    inked.morphTargetInfluences = [0];
    const root = new THREE.Group().add(plain, inked);
    const before = plain.material;
    applyLooks3D(root);
    expect(plain.material).toBe(before);
    expect(plain.children).toHaveLength(0);
    expect(inked.material).toBeInstanceOf(THREE.MeshToonMaterial);
    const line = inked.children[0] as THREE.Mesh;
    expect((line.material as THREE.MeshBasicMaterial).side).toBe(THREE.BackSide);
    expect((line.material as THREE.MeshBasicMaterial).color.getHexString()).toBe('102030');
    setMorphs(root, { jawOpen: 0.7 });
    expect(line.morphTargetInfluences![0]).toBe(0.7);
  });

  it('softens the edges of hair cards', () => {
    const hair = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    hair.material.userData = { tilewrightShading: 'hair' };
    applyLooks3D(new THREE.Group().add(hair));
    expect(hair.material.alphaToCoverage).toBe(true);
  });
});
