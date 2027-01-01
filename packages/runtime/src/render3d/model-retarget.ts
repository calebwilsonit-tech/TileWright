import * as THREE from 'three';
import type { HumanoidBoneName } from './humanoid-rig';

/**
 * Carries a pose onto an imported skeleton. A pose's turns are written for the built-in avatar: every bone's axes line up
 * with the model's (up, forward, left) and the arms hang straight down. An imported skeleton has neither: its bones have
 * their own axes, and it is usually modelled in an A or T pose. So for each mapped bone two fixed turns are worked out
 * once, and the bone's own rotation is `before * q * after`.
 */
export interface Retarget {
  before: THREE.Quaternion;
  after: THREE.Quaternion;
}

const DOWN = new THREE.Vector3(0, -1, 0);
/** Which mapped bone each limb or finger bone points at. */
const TOWARDS: Partial<Record<HumanoidBoneName, HumanoidBoneName>> = {
  leftUpperArm: 'leftLowerArm',
  leftLowerArm: 'leftHand',
  rightUpperArm: 'rightLowerArm',
  rightLowerArm: 'rightHand',
  leftUpperLeg: 'leftLowerLeg',
  leftLowerLeg: 'leftFoot',
  rightUpperLeg: 'rightLowerLeg',
  rightLowerLeg: 'rightFoot',
  leftThumbMetacarpal: 'leftThumbProximal',
  leftThumbProximal: 'leftThumbDistal',
  leftIndexProximal: 'leftIndexIntermediate',
  leftIndexIntermediate: 'leftIndexDistal',
  leftMiddleProximal: 'leftMiddleIntermediate',
  leftMiddleIntermediate: 'leftMiddleDistal',
  leftRingProximal: 'leftRingIntermediate',
  leftRingIntermediate: 'leftRingDistal',
  leftLittleProximal: 'leftLittleIntermediate',
  leftLittleIntermediate: 'leftLittleDistal',
  rightThumbMetacarpal: 'rightThumbProximal',
  rightThumbProximal: 'rightThumbDistal',
  rightIndexProximal: 'rightIndexIntermediate',
  rightIndexIntermediate: 'rightIndexDistal',
  rightMiddleProximal: 'rightMiddleIntermediate',
  rightMiddleIntermediate: 'rightMiddleDistal',
  rightRingProximal: 'rightRingIntermediate',
  rightRingIntermediate: 'rightRingDistal',
  rightLittleProximal: 'rightLittleIntermediate',
  rightLittleIntermediate: 'rightLittleDistal',
};

/** `space` is the object the model hangs in; its axes are the ones a pose is written in. */
export function retargets(space: THREE.Object3D, bones: ReadonlyMap<HumanoidBoneName, THREE.Object3D>): Map<HumanoidBoneName, Retarget> {
  space.updateMatrixWorld(true);
  const inSpace = space.getWorldQuaternion(new THREE.Quaternion()).invert();
  const turn = (o: THREE.Object3D): THREE.Quaternion => inSpace.clone().multiply(o.getWorldQuaternion(new THREE.Quaternion()));
  const place = (o: THREE.Object3D): THREE.Vector3 => space.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
  const names = new Map([...bones].map(([name, object]) => [object, name]));

  /** The turn that brings a limb bone from the way it was modelled to hanging straight down. */
  const corrections = new Map<HumanoidBoneName, THREE.Quaternion>();
  const aim = (from: THREE.Object3D, to: THREE.Object3D): THREE.Quaternion | undefined => {
    const way = place(to).sub(place(from));
    return way.lengthSq() < 1e-8 ? undefined : new THREE.Quaternion().setFromUnitVectors(way.normalize(), DOWN);
  };
  /** Full 3-axis hand rest correction: aligns hand->middle to DOWN (0,-1,0) and little->index to FORWARD (0,0,1). */
  const aimHand = (hand: THREE.Object3D, side: 'left' | 'right'): THREE.Quaternion | undefined => {
    const mid = bones.get(`${side}MiddleProximal`);
    const idx = bones.get(`${side}IndexProximal`);
    const lit = bones.get(`${side}LittleProximal`);
    if (mid && idx && lit) {
      const up = place(hand).sub(place(mid));
      const across = place(idx).sub(place(lit));
      if (up.lengthSq() > 1e-8 && across.lengthSq() > 1e-8) {
        up.normalize();
        const xAxis = new THREE.Vector3().crossVectors(up, across);
        if (xAxis.lengthSq() > 1e-8) {
          xAxis.normalize();
          const zAxis = new THREE.Vector3().crossVectors(xAxis, up).normalize();
          // Model hand basis -> canonical identity basis: correction = R_model^-1.
          const m = new THREE.Matrix4().makeBasis(xAxis, up, zAxis);
          return new THREE.Quaternion().setFromRotationMatrix(m).invert();
        }
      }
    }
    const finger = mid ?? hand.children.find((c) => /middle/i.test(c.name)) ?? hand.children.find((c) => (c as THREE.Bone).isBone);
    return finger ? aim(hand, finger) : undefined;
  };
  const correction = (name: HumanoidBoneName): THREE.Quaternion => {
    let found = corrections.get(name);
    if (found) return found;
    const bone = bones.get(name)!;
    const next = TOWARDS[name] ? bones.get(TOWARDS[name]) : undefined;
    if (next) found = aim(bone, next);
    else if (name === 'leftHand' || name === 'rightHand') {
      found = aimHand(bone, name === 'leftHand' ? 'left' : 'right') ?? above(bone);
    } else if (name.endsWith('Distal')) {
      found = above(bone);
    }
    found ??= new THREE.Quaternion();
    corrections.set(name, found);
    return found;
  };
  /** The correction of the nearest mapped bone over `bone`, which `bone` is carried along by. */
  const above = (bone: THREE.Object3D): THREE.Quaternion => {
    for (let at = bone.parent; at && at !== space; at = at.parent) {
      const name = names.get(at);
      if (name) return correction(name);
    }
    return new THREE.Quaternion();
  };

  const out = new Map<HumanoidBoneName, Retarget>();
  for (const [name, bone] of bones) {
    const parent = bone.parent ? turn(bone.parent) : new THREE.Quaternion();
    out.set(name, { before: above(bone).clone().multiply(parent).invert(), after: correction(name).clone().multiply(turn(bone)) });
  }
  return out;
}
