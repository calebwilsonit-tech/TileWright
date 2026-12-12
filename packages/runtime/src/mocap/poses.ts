import * as THREE from 'three';
import type { HumanoidBoneName, HumanoidPoseData, QuatTuple } from '../render3d/humanoid-rig';
import type { MocapClip, MocapClipFrame } from './types';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export type Vec3Deg = [number, number, number]; // [rx, ry, rz] in degrees (YXZ)

export interface EulerPose {
  bones: Partial<Record<HumanoidBoneName, Vec3Deg>>;
  hipsOffset: [number, number, number];
  blendshapes: Record<string, number>;
}

export interface Keyframe3D {
  id: string;
  /** Time in seconds on the animation timeline. */
  t: number;
  label: string;
  pose: EulerPose;
}

export const ALL_HUMANOID_BONES: HumanoidBoneName[] = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
];

export function emptyEulerPose(): EulerPose {
  return {
    bones: {},
    hipsOffset: [0, 0, 0],
    blendshapes: {},
  };
}

export function cloneEulerPose(p: EulerPose): EulerPose {
  return {
    bones: Object.fromEntries(Object.entries(p.bones).map(([k, v]) => [k, v ? ([...v] as Vec3Deg) : [0, 0, 0]])),
    hipsOffset: [...p.hipsOffset],
    blendshapes: { ...p.blendshapes },
  };
}

/** Convert human-friendly Euler-degree bone rotations into quaternion HumanoidPoseData. */
export function eulerPoseToHumanoidPose(ep: EulerPose): HumanoidPoseData {
  const bones: Partial<Record<HumanoidBoneName, QuatTuple>> = {};
  for (const name of ALL_HUMANOID_BONES) {
    const deg = ep.bones[name];
    if (!deg || (deg[0] === 0 && deg[1] === 0 && deg[2] === 0)) {
      bones[name] = [0, 0, 0, 1];
      continue;
    }
    const q = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(deg[0] * DEG2RAD, deg[1] * DEG2RAD, deg[2] * DEG2RAD, 'YXZ'),
    );
    bones[name] = [
      Math.round(q.x * 10000) / 10000,
      Math.round(q.y * 10000) / 10000,
      Math.round(q.z * 10000) / 10000,
      Math.round(q.w * 10000) / 10000,
    ];
  }
  return {
    bones,
    hipsOffset: [...ep.hipsOffset],
    blendshapes: { ...ep.blendshapes },
  };
}

/** Convert a live AI Mocap quaternion pose into editable Euler-degree sliders ("Stamp Webcam Pose"!). */
export function humanoidPoseToEulerPose(hp: HumanoidPoseData): EulerPose {
  const bones: Partial<Record<HumanoidBoneName, Vec3Deg>> = {};
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (const name of ALL_HUMANOID_BONES) {
    const qt = hp.bones[name];
    if (!qt) continue;
    q.set(qt[0], qt[1], qt[2], qt[3]).normalize();
    e.setFromQuaternion(q, 'YXZ');
    bones[name] = [
      Math.round(e.x * RAD2DEG),
      Math.round(e.y * RAD2DEG),
      Math.round(e.z * RAD2DEG),
    ];
  }
  return {
    bones,
    hipsOffset: hp.hipsOffset ? [...hp.hipsOffset] : [0, 0, 0],
    blendshapes: hp.blendshapes ? { ...hp.blendshapes } : {},
  };
}

/** Mirror left <-> right limbs on an EulerPose for instant symmetric animations! */
export function mirrorEulerPose(ep: EulerPose): EulerPose {
  const src = cloneEulerPose(ep);
  const out = emptyEulerPose();
  const pairs: [HumanoidBoneName, HumanoidBoneName][] = [
    ['leftUpperArm', 'rightUpperArm'],
    ['leftLowerArm', 'rightLowerArm'],
    ['leftHand', 'rightHand'],
    ['leftUpperLeg', 'rightUpperLeg'],
    ['leftLowerLeg', 'rightLowerLeg'],
    ['leftFoot', 'rightFoot'],
  ];
  const mirrorVec = (v?: Vec3Deg): Vec3Deg => (v ? [v[0], -v[1], -v[2]] : [0, 0, 0]);
  for (const center of ['hips', 'spine', 'chest', 'neck', 'head'] as const) {
    if (src.bones[center]) out.bones[center] = mirrorVec(src.bones[center]);
  }
  for (const [l, r] of pairs) {
    if (src.bones[r]) out.bones[l] = mirrorVec(src.bones[r]);
    if (src.bones[l]) out.bones[r] = mirrorVec(src.bones[l]);
  }
  out.hipsOffset = [-src.hipsOffset[0], src.hipsOffset[1], src.hipsOffset[2]];
  out.blendshapes = { ...src.blendshapes };
  return out;
}

/** Compile a list of 3D Keyframes into a standard Tilewright `.mocap.json` MocapClip! */
export function keyframesToMocapClip(
  name: string,
  keyframes: Keyframe3D[],
  opts: { fps?: number; loop?: boolean } = {},
): MocapClip {
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  const fps = opts.fps ?? 30;
  const loop = opts.loop ?? true;
  const duration = sorted.length > 0 ? Math.max(0.05, sorted[sorted.length - 1]!.t) : 0.5;

  const frames: MocapClipFrame[] = sorted.map((kf) => {
    const hp = eulerPoseToHumanoidPose(kf.pose);
    return {
      t: Math.round(kf.t * 1000) / 1000,
      bones: hp.bones as Record<string, QuatTuple>,
      hipsOffset: hp.hipsOffset,
      blendshapes: hp.blendshapes,
    };
  });

  return {
    schemaVersion: 1,
    name: name.trim() || 'custom-3d-anim',
    captureMode: 'full',
    fps,
    duration: Math.round(duration * 1000) / 1000,
    hasBody: true,
    hasFace: true,
    hasHands: false,
    loop,
    trimStart: 0,
    trimEnd: Math.round(duration * 1000) / 1000,
    audioOffset: 0,
    createdAt: new Date().toISOString(),
    frames,
  };
}

/** Ready-to-use 3D game pose library (Aim Gun, Rifle, Sword, Idle, Walk, Crouch, Jump, Wave, Sit...). */
export const POSE_PRESETS: Record<string, { label: string; icon: string; pose: EulerPose }> = {
  idle: {
    label: 'Relaxed Idle',
    icon: '🧍',
    pose: {
      bones: {
        chest: [2, 0, 0],
        rightUpperArm: [5, 0, -10],
        rightLowerArm: [-18, 0, 4],
        leftUpperArm: [5, 0, 10],
        leftLowerArm: [-18, 0, -4],
        rightUpperLeg: [0, -4, -3],
        leftUpperLeg: [0, 4, 3],
      },
      hipsOffset: [0, 0, 0],
      blendshapes: { mouthSmileLeft: 0.15, mouthSmileRight: 0.15 },
    },
  },
  aimPistol: {
    label: 'Aim Pistol',
    icon: '🔫',
    pose: {
      bones: {
        hips: [0, -18, 0],
        chest: [4, 18, 0],
        head: [-2, 0, 0],
        rightUpperArm: [-86, -8, -4],
        rightLowerArm: [-6, 0, 0],
        leftUpperArm: [-78, 28, 12],
        leftLowerArm: [-24, 16, 0],
        rightUpperLeg: [-14, -10, -5],
        rightLowerLeg: [16, 0, 0],
        leftUpperLeg: [14, 8, 5],
        leftLowerLeg: [14, 0, 0],
      },
      hipsOffset: [0, -0.05, 0],
      blendshapes: { browDownLeft: 0.45, browDownRight: 0.45 },
    },
  },
  aimRifle: {
    label: 'Aim Rifle (2-Handed)',
    icon: '🎯',
    pose: {
      bones: {
        hips: [4, -28, 0],
        spine: [4, 10, 0],
        chest: [6, 18, 0],
        head: [4, 6, -6],
        rightUpperArm: [-72, -16, -24],
        rightLowerArm: [-52, 22, 12],
        leftUpperArm: [-82, 34, 10],
        leftLowerArm: [-36, 18, -8],
        rightUpperLeg: [-16, -12, -8],
        rightLowerLeg: [22, 0, 0],
        leftUpperLeg: [18, 10, 6],
        leftLowerLeg: [18, 0, 0],
      },
      hipsOffset: [0, -0.08, 0],
      blendshapes: { browDownLeft: 0.6, browDownRight: 0.6 },
    },
  },
  swordGuard: {
    label: 'Sword Guard',
    icon: '⚔️',
    pose: {
      bones: {
        hips: [4, -22, 0],
        chest: [6, 16, 0],
        rightUpperArm: [-54, -22, -28],
        rightLowerArm: [-46, 18, 0],
        leftUpperArm: [-24, 18, 24],
        leftLowerArm: [-38, 0, 0],
        rightUpperLeg: [-18, -10, -8],
        rightLowerLeg: [24, 0, 0],
        leftUpperLeg: [16, 10, 6],
        leftLowerLeg: [16, 0, 0],
      },
      hipsOffset: [0, -0.08, 0],
      blendshapes: { browDownLeft: 0.4, browDownRight: 0.4 },
    },
  },
  swordSlash: {
    label: 'Sword Slash',
    icon: '💥',
    pose: {
      bones: {
        hips: [6, 26, 0],
        chest: [10, 22, 0],
        rightUpperArm: [-110, 42, -32],
        rightLowerArm: [-18, 0, 0],
        leftUpperArm: [24, -14, 28],
        leftLowerArm: [-36, 0, 0],
        rightUpperLeg: [22, 0, -6],
        rightLowerLeg: [20, 0, 0],
        leftUpperLeg: [-20, 0, 6],
        leftLowerLeg: [24, 0, 0],
      },
      hipsOffset: [0, -0.1, 0.08],
      blendshapes: { jawOpen: 0.45, browDownLeft: 0.65, browDownRight: 0.65 },
    },
  },
  crouch: {
    label: 'Crouch / Stealth',
    icon: '🥷',
    pose: {
      bones: {
        hips: [16, 0, 0],
        spine: [14, 0, 0],
        chest: [10, 0, 0],
        head: [-22, 0, 0],
        rightUpperArm: [-34, 0, -18],
        rightLowerArm: [-58, 0, 0],
        leftUpperArm: [-34, 0, 18],
        leftLowerArm: [-58, 0, 0],
        rightUpperLeg: [-76, 0, -8],
        rightLowerLeg: [96, 0, 0],
        leftUpperLeg: [-76, 0, 8],
        leftLowerLeg: [96, 0, 0],
      },
      hipsOffset: [0, -0.34, 0],
      blendshapes: { browDownLeft: 0.35, browDownRight: 0.35 },
    },
  },
  jump: {
    label: 'Jump',
    icon: '🦘',
    pose: {
      bones: {
        chest: [-6, 0, 0],
        rightUpperArm: [-135, 0, -24],
        rightLowerArm: [-24, 0, 0],
        leftUpperArm: [-135, 0, 24],
        leftLowerArm: [-24, 0, 0],
        rightUpperLeg: [-48, 0, -6],
        rightLowerLeg: [62, 0, 0],
        leftUpperLeg: [-22, 0, 6],
        leftLowerLeg: [36, 0, 0],
      },
      hipsOffset: [0, 0.28, 0],
      blendshapes: { mouthSmileLeft: 0.55, mouthSmileRight: 0.55, browInnerUp: 0.45 },
    },
  },
  walkA: {
    label: 'Walk Stride L',
    icon: '🚶',
    pose: {
      bones: {
        hips: [0, 8, 0],
        chest: [4, -10, 0],
        rightUpperArm: [-32, 0, -8],
        rightLowerArm: [-28, 0, 0],
        leftUpperArm: [28, 0, 8],
        leftLowerArm: [-18, 0, 0],
        leftUpperLeg: [-32, 0, 0],
        leftLowerLeg: [12, 0, 0],
        rightUpperLeg: [26, 0, 0],
        rightLowerLeg: [28, 0, 0],
      },
      hipsOffset: [0, -0.04, 0],
      blendshapes: {},
    },
  },
  wave: {
    label: 'Wave Hello',
    icon: '👋',
    pose: {
      bones: {
        head: [0, 6, 8],
        rightUpperArm: [-24, 0, -135],
        rightLowerArm: [-16, 0, -28],
        leftUpperArm: [6, 0, 12],
        leftLowerArm: [-20, 0, 0],
      },
      hipsOffset: [0, 0, 0],
      blendshapes: { mouthSmileLeft: 0.75, mouthSmileRight: 0.75, browInnerUp: 0.35 },
    },
  },
  sit: {
    label: 'Sit Down',
    icon: '🪑',
    pose: {
      bones: {
        chest: [4, 0, 0],
        rightUpperArm: [-28, 0, -10],
        rightLowerArm: [-42, 0, 0],
        leftUpperArm: [-28, 0, 10],
        leftLowerArm: [-42, 0, 0],
        rightUpperLeg: [-88, 0, -6],
        rightLowerLeg: [88, 0, 0],
        leftUpperLeg: [-88, 0, 6],
        leftLowerLeg: [88, 0, 0],
      },
      hipsOffset: [0, -0.36, 0],
      blendshapes: {},
    },
  },
};

/** Multi-keyframe starter animations creators can load, tweak, and drop straight into their game! */
export const ANIMATION_TEMPLATES: Record<string, { label: string; loop: boolean; keyframes: Keyframe3D[] }> = {
  aimFireRifle: {
    label: '🔫 Aim & Fire Rifle (Recoil)',
    loop: true,
    keyframes: [
      { id: 'k1', t: 0, label: 'Aim Ready', pose: cloneEulerPose(POSE_PRESETS.aimRifle!.pose) },
      {
        id: 'k2',
        t: 0.14,
        label: 'Recoil Kick',
        pose: {
          ...cloneEulerPose(POSE_PRESETS.aimRifle!.pose),
          bones: {
            ...cloneEulerPose(POSE_PRESETS.aimRifle!.pose).bones,
            chest: [-4, 18, 0],
            rightUpperArm: [-86, -16, -24],
            leftUpperArm: [-96, 34, 10],
          },
          hipsOffset: [0, -0.07, -0.06],
        },
      },
      { id: 'k3', t: 0.45, label: 'Recover Aim', pose: cloneEulerPose(POSE_PRESETS.aimRifle!.pose) },
      { id: 'k4', t: 0.9, label: 'Hold Aim', pose: cloneEulerPose(POSE_PRESETS.aimRifle!.pose) },
    ],
  },
  walkCycle: {
    label: '🚶 Walk Cycle',
    loop: true,
    keyframes: [
      { id: 'k1', t: 0, label: 'Left Stride', pose: cloneEulerPose(POSE_PRESETS.walkA!.pose) },
      { id: 'k2', t: 0.25, label: 'Passing', pose: { ...cloneEulerPose(POSE_PRESETS.idle!.pose), hipsOffset: [0, 0.03, 0] } },
      { id: 'k3', t: 0.5, label: 'Right Stride', pose: mirrorEulerPose(POSE_PRESETS.walkA!.pose) },
      { id: 'k4', t: 0.75, label: 'Passing', pose: { ...cloneEulerPose(POSE_PRESETS.idle!.pose), hipsOffset: [0, 0.03, 0] } },
      { id: 'k5', t: 1.0, label: 'Loop End', pose: cloneEulerPose(POSE_PRESETS.walkA!.pose) },
    ],
  },
  swordCombo: {
    label: '⚔️ Sword Slash Attack',
    loop: false,
    keyframes: [
      { id: 'k1', t: 0, label: 'Guard', pose: cloneEulerPose(POSE_PRESETS.swordGuard!.pose) },
      { id: 'k2', t: 0.28, label: 'Slash!', pose: cloneEulerPose(POSE_PRESETS.swordSlash!.pose) },
      { id: 'k3', t: 0.75, label: 'Return Guard', pose: cloneEulerPose(POSE_PRESETS.swordGuard!.pose) },
    ],
  },
  idleBreath: {
    label: '🧍 Idle Breathing',
    loop: true,
    keyframes: [
      { id: 'k1', t: 0, label: 'Exhale', pose: cloneEulerPose(POSE_PRESETS.idle!.pose) },
      {
        id: 'k2',
        t: 1.1,
        label: 'Inhale',
        pose: {
          ...cloneEulerPose(POSE_PRESETS.idle!.pose),
          bones: {
            ...cloneEulerPose(POSE_PRESETS.idle!.pose).bones,
            chest: [-3, 0, 0],
            rightUpperArm: [4, 0, -14],
            leftUpperArm: [4, 0, 14],
          },
          hipsOffset: [0, 0.025, 0],
        },
      },
      { id: 'k3', t: 2.2, label: 'Loop', pose: cloneEulerPose(POSE_PRESETS.idle!.pose) },
    ],
  },
};
