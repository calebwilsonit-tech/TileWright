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
