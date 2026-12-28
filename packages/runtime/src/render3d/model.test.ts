import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GltfHumanoidAdapter } from './humanoid-rig';
import { ModelAnimator } from './model-animator';
import { ModelFace, blinkAt, setMorphs } from './model-face';
import { applyModelLook } from './model-look';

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
    applyModelLook(root);
    expect(plain.material).toBe(before);
    expect(plain.children).toHaveLength(0);
    expect(inked.material).toBeInstanceOf(THREE.MeshToonMaterial);
    const line = inked.children[0] as THREE.Mesh;
    expect((line.material as THREE.MeshBasicMaterial).side).toBe(THREE.BackSide);
    expect((line.material as THREE.MeshBasicMaterial).color.getHexString()).toBe('102030');
    setMorphs(root, { jawOpen: 0.7 });
    expect(line.morphTargetInfluences![0]).toBe(0.7);
  });

  it('tints the shade of toon light and draws flat colour without light', () => {
    const banded = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    banded.material.userData = { tw_shading: 'toon', tw_bands: 2, tw_shade: '#8000ff' };
    const flat = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0x00ff00 }));
    flat.material.userData = { tw_shading: 'unlit', tilewrightShading: 'hair' };
    applyModelLook(new THREE.Group().add(banded, flat));
    const steps = ((banded.material as unknown as THREE.MeshToonMaterial).gradientMap!.image as { data: Uint8Array }).data;
    // the dark band carries the tint, in linear light; the lit one is white
    expect([...steps.slice(0, 3)]).toEqual([55, 0, 255]);
    expect([...steps.slice(4, 7)]).toEqual([255, 255, 255]);
    expect(flat.material).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect((flat.material as THREE.Material).alphaToCoverage).toBe(true);
  });
});
