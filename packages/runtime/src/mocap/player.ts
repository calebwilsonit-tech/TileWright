import * as THREE from 'three';
import type { HumanoidBoneName, HumanoidPoseData, QuatTuple } from '../render3d/humanoid-rig';
import type { MocapClip, MocapClipFrame } from './types';

const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qOut = new THREE.Quaternion();

/** Sample a saved MocapClip at time `timeSec` with smooth SLERP bone interpolation and linear blendshape interpolation. */
export function sampleMocapClip(clip: MocapClip, timeSec: number, loop = clip.loop): HumanoidPoseData {
  const frames = clip.frames;
  if (frames.length === 0) return { bones: {}, blendshapes: {} };
  if (frames.length === 1) {
    return frameToPose(frames[0]!);
  }

  const start = Math.max(0, clip.trimStart || 0);
  const rawEnd = clip.trimEnd && clip.trimEnd > start ? clip.trimEnd : (clip.duration || frames[frames.length - 1]!.t);
  const span = Math.max(0.001, rawEnd - start);

  let t: number;
  if (loop) {
    t = start + (((timeSec % span) + span) % span);
  } else {
    t = Math.max(start, Math.min(rawEnd, start + timeSec));
  }

  // Binary search for frame bracketing `t`
  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.t <= t) lo = mid;
    else hi = mid;
  }

  const a = frames[lo]!;
  const b = frames[hi]!;
  const denom = Math.max(1e-5, b.t - a.t);
  const alpha = Math.max(0, Math.min(1, (t - a.t) / denom));

  const bones: Partial<Record<HumanoidBoneName, QuatTuple>> = {};
  const boneKeys = new Set([...Object.keys(a.bones), ...Object.keys(b.bones)]) as Set<HumanoidBoneName>;
  for (const k of boneKeys) {
    const qa = a.bones[k];
    const qb = b.bones[k];
    if (qa && qb) {
      _qa.set(qa[0], qa[1], qa[2], qa[3]);
      _qb.set(qb[0], qb[1], qb[2], qb[3]);
      _qOut.slerpQuaternions(_qa, _qb, alpha);
      bones[k] = [_qOut.x, _qOut.y, _qOut.z, _qOut.w];
    } else if (qa) {
      bones[k] = [...qa];
    } else if (qb) {
      bones[k] = [...qb];
    }
  }

  let hipsOffset: [number, number, number] | undefined;
  if (a.hipsOffset && b.hipsOffset) {
    hipsOffset = [
      a.hipsOffset[0] + (b.hipsOffset[0] - a.hipsOffset[0]) * alpha,
      a.hipsOffset[1] + (b.hipsOffset[1] - a.hipsOffset[1]) * alpha,
      a.hipsOffset[2] + (b.hipsOffset[2] - a.hipsOffset[2]) * alpha,
    ];
  } else {
    hipsOffset = a.hipsOffset ?? b.hipsOffset;
  }

  const blendshapes: Record<string, number> = {};
  const bsKeys = new Set([
    ...Object.keys(a.blendshapes ?? {}),
    ...Object.keys(b.blendshapes ?? {}),
  ]);
  for (const k of bsKeys) {
    const va = a.blendshapes?.[k] ?? 0;
    const vb = b.blendshapes?.[k] ?? 0;
    blendshapes[k] = va + (vb - va) * alpha;
  }

  return { bones, hipsOffset, blendshapes };
}

function frameToPose(f: MocapClipFrame): HumanoidPoseData {
  return {
    bones: { ...(f.bones as Partial<Record<HumanoidBoneName, QuatTuple>>) },
    hipsOffset: f.hipsOffset ? [...f.hipsOffset] : undefined,
    blendshapes: f.blendshapes ? { ...f.blendshapes } : {},
  };
}

export class MocapClipPlayer {
  time = 0;
  playing = true;
  speed = 1;
  loop: boolean;

  constructor(public clip: MocapClip, loop?: boolean) {
    this.loop = loop ?? clip.loop;
  }

  get effectiveDuration(): number {
    const start = Math.max(0, this.clip.trimStart || 0);
    const end = this.clip.trimEnd && this.clip.trimEnd > start ? this.clip.trimEnd : this.clip.duration;
    return Math.max(0.01, end - start);
  }

  step(dt: number): HumanoidPoseData {
    if (this.playing) {
      this.time += dt * this.speed;
      if (this.loop) {
        const d = this.effectiveDuration;
        this.time = ((this.time % d) + d) % d;
      } else if (this.time >= this.effectiveDuration) {
        this.time = this.effectiveDuration;
        this.playing = false;
      }
    }
    return sampleMocapClip(this.clip, this.time, this.loop);
  }

  seek(timeSec: number): HumanoidPoseData {
    this.time = Math.max(0, Math.min(this.effectiveDuration, timeSec));
    return sampleMocapClip(this.clip, this.time, this.loop);
  }
}

/**
 * Smoothly crossfade/blend two HumanoidPoseData poses (alpha = 0 -> pose A, alpha = 1 -> pose B)
 * using shortest-arc quaternion SLERP for bones and linear interpolation for hipsOffset & 52 ARKit blendshapes.
 */
export function blendMocapPoses(
  poseA: HumanoidPoseData | null | undefined,
  poseB: HumanoidPoseData | null | undefined,
  alpha: number,
): HumanoidPoseData {
  const t = Math.max(0, Math.min(1, alpha));
  if (!poseA || t >= 1) {
    return {
      bones: { ...(poseB?.bones ?? {}) },
      hipsOffset: poseB?.hipsOffset ? [...poseB.hipsOffset] : undefined,
      blendshapes: { ...(poseB?.blendshapes ?? {}) },
    };
  }
  if (!poseB || t <= 0) {
    return {
      bones: { ...(poseA.bones ?? {}) },
      hipsOffset: poseA.hipsOffset ? [...poseA.hipsOffset] : undefined,
      blendshapes: { ...(poseA.blendshapes ?? {}) },
    };
  }

  const bones: Partial<Record<HumanoidBoneName, QuatTuple>> = {};
  const keys = new Set([...Object.keys(poseA.bones), ...Object.keys(poseB.bones)]) as Set<HumanoidBoneName>;
  for (const k of keys) {
    const qa = poseA.bones[k];
    const qb = poseB.bones[k];
    if (qa && qb) {
      _qa.set(qa[0], qa[1], qa[2], qa[3]);
      _qb.set(qb[0], qb[1], qb[2], qb[3]);
      _qOut.slerpQuaternions(_qa, _qb, t);
      bones[k] = [_qOut.x, _qOut.y, _qOut.z, _qOut.w];
    } else if (qa) {
      _qa.set(qa[0], qa[1], qa[2], qa[3]);
      _qb.set(0, 0, 0, 1);
      _qOut.slerpQuaternions(_qa, _qb, t);
      bones[k] = [_qOut.x, _qOut.y, _qOut.z, _qOut.w];
    } else if (qb) {
      _qa.set(0, 0, 0, 1);
      _qb.set(qb[0], qb[1], qb[2], qb[3]);
      _qOut.slerpQuaternions(_qa, _qb, t);
      bones[k] = [_qOut.x, _qOut.y, _qOut.z, _qOut.w];
    }
  }

  const ha = poseA.hipsOffset ?? [0, 0, 0];
  const hb = poseB.hipsOffset ?? [0, 0, 0];
  const hipsOffset: [number, number, number] | undefined =
    poseA.hipsOffset || poseB.hipsOffset
      ? [ha[0] + (hb[0] - ha[0]) * t, ha[1] + (hb[1] - ha[1]) * t, ha[2] + (hb[2] - ha[2]) * t]
      : undefined;

  const blendshapes: Record<string, number> = {};
  const bsKeys = new Set([...Object.keys(poseA.blendshapes ?? {}), ...Object.keys(poseB.blendshapes ?? {})]);
  for (const k of bsKeys) {
    const va = poseA.blendshapes?.[k] ?? 0;
    const vb = poseB.blendshapes?.[k] ?? 0;
    blendshapes[k] = va + (vb - va) * t;
  }

  return { bones, hipsOffset, blendshapes };
}

/**
 * Composite a Body pose (torso, arms, legs, hipsOffset) with a Face pose (head, neck, 52 ARKit blendshapes).
 * Lets a character walk, idle, or aim a weapon while simultaneously delivering a lip-synced monologue or one-off voice line!
 */
export function mergeMocapPoses(
  bodyPose: HumanoidPoseData | null | undefined,
  facePose: HumanoidPoseData | null | undefined,
  opts: { faceControlsHead?: boolean } = {},
): HumanoidPoseData {
  const faceControlsHead = opts.faceControlsHead !== false;
  const bones: Partial<Record<HumanoidBoneName, QuatTuple>> = {
    ...(bodyPose?.bones ?? {}),
  };
  if (facePose && faceControlsHead) {
    if (facePose.bones.neck) bones.neck = [...facePose.bones.neck];
    if (facePose.bones.head) bones.head = [...facePose.bones.head];
  }
  const blendshapes: Record<string, number> = {
    ...(bodyPose?.blendshapes ?? {}),
    ...(facePose?.blendshapes ?? {}),
  };
  return {
    bones,
    hipsOffset: bodyPose?.hipsOffset ? [...bodyPose.hipsOffset] : facePose?.hipsOffset ? [...facePose.hipsOffset] : undefined,
    blendshapes,
  };
}

export interface MergeClipsOptions {
  name: string;
  /** Seconds to delay the face/voice track relative to the body track. */
  faceOffset?: number;
  /** Keep looping the body clip to cover the entire duration of a longer face monologue. Default true. */
  loopBodyToMatch?: boolean;
  /** Let the face clip drive head & neck rotation (recommended for close-up face takes). Default true. */
  faceControlsHead?: boolean;
  /** Override output audioAsset (defaults to faceClip.audioAsset ?? bodyClip.audioAsset). */
  audioAsset?: string;
  fps?: number;
  loop?: boolean;
}

/**
 * Merge a separate Body-Only mocap/animation clip and a Face+Voice mocap clip into one unified
 * full-performance `.mocap.json` clip with synchronized audio metadata!
 */
export function mergeMocapClips(
  bodyClip: MocapClip,
  faceClip: MocapClip,
  options: MergeClipsOptions,
): MocapClip {
  const fps = Math.max(10, Math.min(60, options.fps ?? Math.max(bodyClip.fps, faceClip.fps, 30)));
  const faceOffset = options.faceOffset ?? 0;
  const loopBody = options.loopBodyToMatch !== false;
  const faceControlsHead = options.faceControlsHead !== false;

  const bodyDur = Math.max(0.05, bodyClip.duration);
  const faceDur = Math.max(0.05, faceClip.duration);
  const totalDur = Math.max(bodyDur, faceDur + Math.max(0, faceOffset));
  const step = 1 / fps;
  const frames: MocapClipFrame[] = [];

  for (let t = 0; t <= totalDur + 1e-4; t += step) {
    const clampedT = Math.min(totalDur, t);
    const bodyPose = sampleMocapClip(bodyClip, clampedT, loopBody);
    const faceLocalT = clampedT - faceOffset;
    const facePose =
      faceLocalT >= 0 && faceLocalT <= faceDur
        ? sampleMocapClip(faceClip, faceLocalT, false)
        : faceLocalT < 0
          ? sampleMocapClip(faceClip, 0, false)
          : sampleMocapClip(faceClip, faceDur, false);

    const merged = mergeMocapPoses(bodyPose, facePose, { faceControlsHead });
    frames.push({
      t: Math.round(clampedT * 1000) / 1000,
      bones: merged.bones as Record<string, QuatTuple>,
      hipsOffset: merged.hipsOffset,
      blendshapes: merged.blendshapes,
    });
  }

  return {
    schemaVersion: 1,
    name: options.name.trim() || `${bodyClip.name}+${faceClip.name}`,
    captureMode: 'full',
    fps,
    duration: Math.round(totalDur * 1000) / 1000,
    hasBody: true,
    hasFace: true,
    hasHands: bodyClip.hasHands || faceClip.hasHands,
    loop: options.loop ?? false,
    trimStart: 0,
    trimEnd: Math.round(totalDur * 1000) / 1000,
    audioAsset: options.audioAsset ?? faceClip.audioAsset ?? bodyClip.audioAsset,
    audioOffset: faceOffset + (faceClip.audioOffset ?? 0),
    createdAt: new Date().toISOString(),
    frames,
  };
}
