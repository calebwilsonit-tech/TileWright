import * as THREE from 'three';
import type { HumanoidBoneName, HumanoidPoseData, QuatTuple } from '../render3d/humanoid-rig';
import { blendMocapPoses, sampleMocapClip } from './player';
import { MocapClipSchema, type MocapClip, type MocapClipFrame } from './types';

const BONE_WEIGHTS: Partial<Record<HumanoidBoneName, number>> = {
  hips: 1.4,
  spine: 1.0,
  chest: 1.1,
  neck: 0.6,
  head: 0.7,
  leftUpperLeg: 2.0,
  rightUpperLeg: 2.0,
  leftLowerLeg: 1.6,
  rightLowerLeg: 1.6,
  leftFoot: 0.9,
  rightFoot: 0.9,
  leftUpperArm: 1.4,
  rightUpperArm: 1.4,
  leftLowerArm: 1.1,
  rightLowerArm: 1.1,
  leftHand: 0.5,
  rightHand: 0.5,
};

const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();

function roundMs(t: number): number {
  return Math.max(0, Math.round(t * 1000) / 1000) || 0;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000 || 0;
}

function roundQuat(q: QuatTuple): QuatTuple {
  _qa.set(q[0], q[1], q[2], q[3]);
  if (_qa.lengthSq() > 1e-10) _qa.normalize();
  else _qa.identity();
  return [round4(_qa.x), round4(_qa.y), round4(_qa.z), round4(_qa.w)];
}

function poseToFrame(t: number, pose: HumanoidPoseData): MocapClipFrame {
  const bones: Record<string, QuatTuple> = {};
  for (const [k, q] of Object.entries(pose.bones)) {
    if (q) bones[k] = roundQuat(q);
  }
  const blendshapes = pose.blendshapes
    ? Object.fromEntries(
        Object.entries(pose.blendshapes).map(([k, v]) => [k, round4(Math.max(0, Math.min(1, v)))]),
      )
    : undefined;
  return {
    t: roundMs(t),
    bones,
    ...(pose.hipsOffset
      ? {
          hipsOffset: [round4(pose.hipsOffset[0]), round4(pose.hipsOffset[1]), round4(pose.hipsOffset[2])] as [number, number, number],
        }
      : {}),
    ...(blendshapes && Object.keys(blendshapes).length > 0 ? { blendshapes } : {}),
  };
}

function frameToPose(f: MocapClipFrame): HumanoidPoseData {
  return {
    bones: { ...(f.bones as Partial<Record<HumanoidBoneName, QuatTuple>>) },
    hipsOffset: f.hipsOffset ? [...f.hipsOffset] : undefined,
    blendshapes: f.blendshapes ? { ...f.blendshapes } : {},
  };
}

function safeClipBounds(clip: MocapClip): { minT: number; maxT: number; empty: boolean } {
  const frames = clip.frames;
  if (frames.length === 0) {
    return { minT: 0, maxT: 0, empty: true };
  }
  const firstRaw = frames[0]!.t;
  const lastRaw = frames[frames.length - 1]!.t;
  const minT = Number.isFinite(firstRaw) && firstRaw >= 0 ? firstRaw : 0;
  const lastT = Number.isFinite(lastRaw) && lastRaw >= minT ? lastRaw : minT;
  const dur = Number.isFinite(clip.duration) && clip.duration >= 0 ? clip.duration : lastT;
  const maxT = Math.max(lastT, dur);
  return { minT, maxT, empty: false };
}

function clampTrimWindow(clip: MocapClip, startSec?: number, endSec?: number): { start: number; end: number; minT: number; maxT: number; empty: boolean } {
  const { minT, maxT, empty } = safeClipBounds(clip);
  if (empty) {
    return { start: 0, end: 0, minT: 0, maxT: 0, empty: true };
  }
  const rawStart = startSec !== undefined && Number.isFinite(startSec) ? startSec : minT;
  const rawEnd = endSec !== undefined && Number.isFinite(endSec) ? endSec : maxT;
  const clampedStart = roundMs(Math.max(minT, Math.min(maxT, rawStart)));
  // Clamp end strictly within [clampedStart, maxT] so reversed or out-of-range bounds never extend past clip duration.
  const clampedEnd = roundMs(Math.max(clampedStart, Math.min(maxT, rawEnd)));
  return { start: clampedStart, end: clampedEnd, minT, maxT, empty: false };
}

/**
 * Sample a clip directly in its raw frame-timestamp space (ignoring clip.trimStart/trimEnd metadata).
 */
function sampleRaw(clip: MocapClip, timeSec: number): HumanoidPoseData {
  const frames = clip.frames;
  if (frames.length === 0) return { bones: {}, blendshapes: {} };
  const { minT, maxT } = safeClipBounds(clip);
  const lastT = Number.isFinite(frames[frames.length - 1]!.t) ? frames[frames.length - 1]!.t : minT;
  const safeDur = Math.max(maxT, lastT, 0.001);
  const rawClip: MocapClip = {
    ...clip,
    trimStart: 0,
    trimEnd: safeDur,
    duration: safeDur,
  };
  const clamped = Math.max(minT, Math.min(lastT, Number.isFinite(timeSec) ? timeSec : minT));
  return sampleMocapClip(rawClip, clamped, false);
}

/** Shortest-arc geodesic angle in radians between two quaternion tuples. */
export function quatAngleRad(a: QuatTuple | undefined, b: QuatTuple | undefined): number {
  if (!a && !b) return 0;
  _qa.set(a?.[0] ?? 0, a?.[1] ?? 0, a?.[2] ?? 0, a?.[3] ?? 1);
  _qb.set(b?.[0] ?? 0, b?.[1] ?? 0, b?.[2] ?? 0, b?.[3] ?? 1);
  if (_qa.lengthSq() > 1e-10) _qa.normalize();
  else _qa.identity();
  if (_qb.lengthSq() > 1e-10) _qb.normalize();
  else _qb.identity();
  const dot = Math.min(1, Math.abs(_qa.dot(_qb)));
  return 2 * Math.acos(dot);
}

/**
 * Weighted Riemannian pose distance (radians-equivalent) combining shortest-arc bone angles,
 * hip root translation delta, and 52 ARKit blendshape differences.
 */
export function poseDistance(poseA: HumanoidPoseData, poseB: HumanoidPoseData): number {
  const boneKeys = new Set([...Object.keys(poseA.bones), ...Object.keys(poseB.bones)]) as Set<HumanoidBoneName>;
  let boneSum = 0;
  let weightSum = 0;
  for (const k of boneKeys) {
    const w = BONE_WEIGHTS[k] ?? 0.8;
    boneSum += w * quatAngleRad(poseA.bones[k], poseB.bones[k]);
    weightSum += w;
  }
  const boneTerm = weightSum > 0 ? boneSum / weightSum : 0;

  let hipsTerm = 0;
  if (poseA.hipsOffset || poseB.hipsOffset) {
    const ha = poseA.hipsOffset ?? [0, 0, 0];
    const hb = poseB.hipsOffset ?? [0, 0, 0];
    hipsTerm = Math.hypot(ha[0] - hb[0], ha[1] - hb[1], ha[2] - hb[2]) * 1.25;
  }

  const bsKeys = new Set([...Object.keys(poseA.blendshapes ?? {}), ...Object.keys(poseB.blendshapes ?? {})]);
  let bsSumSq = 0;
  for (const k of bsKeys) {
    const d = (poseA.blendshapes?.[k] ?? 0) - (poseB.blendshapes?.[k] ?? 0);
    bsSumSq += d * d;
  }
  const bsRms = bsKeys.size > 0 ? Math.sqrt(bsSumSq / bsKeys.size) : 0;
  const bsWeight = weightSum > 0 ? 0.35 : 1.0;

  return boneTerm + hipsTerm + bsRms * bsWeight;
}

/** Measure the start-to-end wrap seam discontinuity of a MocapClip (0 = perfectly seamless). */
export function clipLoopSeam(clip: MocapClip): number {
  if (clip.frames.length < 2) return 0;
  return poseDistance(frameToPose(clip.frames[0]!), frameToPose(clip.frames[clip.frames.length - 1]!));
}

export interface LoopWindowResult {
  startSec: number;
  endSec: number;
  score: number;
}

/**
 * Automatically detect the best repeating motion cycle window `[startSec, endSec]` inside a clip
 * (e.g. one clean walk/run stride from a longer walking-pad recording).
 * Matches BOTH boundary pose AND phase velocity so a full 2-step stride beats a 1-step mirror half-cycle.
 */
export function detectBestLoopWindow(
  clip: MocapClip,
  options?: { minDurationSec?: number; maxDurationSec?: number },
): LoopWindowResult {
  const frames = clip.frames;
  if (frames.length === 0) {
    return { startSec: 0, endSec: 0, score: 0 };
  }
  if (frames.length < 4) {
    const { minT, maxT } = safeClipBounds(clip);
    return { startSec: roundMs(minT), endSec: roundMs(maxT), score: 0 };
  }

  const tFirst = frames[0]!.t;
  const tLast = frames[frames.length - 1]!.t;
  const totalDur = Math.max(0.05, tLast - tFirst);
  const minDur = Math.min(totalDur * 0.85, Math.max(0.25, options?.minDurationSec ?? Math.min(0.6, totalDur * 0.25)));
  const maxDur = Math.max(minDur, Math.min(totalDur, options?.maxDurationSec ?? totalDur));

  // Downsample search grid on very long clips so detection stays fast (<15ms).
  const stride = Math.max(1, Math.floor(frames.length / 120));
  const indices: number[] = [];
  for (let i = 0; i < frames.length; i += stride) indices.push(i);
  if (indices[indices.length - 1] !== frames.length - 1) indices.push(frames.length - 1);

  const poses = frames.map(frameToPose);
  const phaseStep = Math.max(1, Math.round((clip.fps || 24) * 0.08));

  const pairCost = (i: number, j: number): number => {
    const d0 = poseDistance(poses[i]!, poses[j]!);
    let velCost = 0;
    let velTerms = 0;
    if (i + phaseStep < frames.length && j + phaseStep < frames.length) {
      velCost += poseDistance(poses[i + phaseStep]!, poses[j + phaseStep]!);
      velTerms++;
    }
    if (i - phaseStep >= 0 && j - phaseStep >= 0) {
      velCost += poseDistance(poses[i - phaseStep]!, poses[j - phaseStep]!);
      velTerms++;
    }
    if (velTerms === 0 && i + 1 < j) {
      // Fallback when searching full-span endpoints: compare inward phase velocity
      const dtStart = Math.max(1e-3, frames[i + 1]!.t - frames[i]!.t);
      const dtEnd = Math.max(1e-3, frames[j]!.t - frames[j - 1]!.t);
      const speedStart = poseDistance(poses[i]!, poses[i + 1]!) / dtStart;
      const speedEnd = poseDistance(poses[j - 1]!, poses[j]!) / dtEnd;
      velCost = Math.abs(speedStart - speedEnd) * 0.08;
      velTerms = 1;
    }
    const dur = frames[j]!.t - frames[i]!.t;
    // Tiny tie-breaker gently preferring longer clean cycles over micro-slices
    const lengthBonus = -0.005 * (dur / totalDur);
    return d0 + 0.6 * (velTerms > 0 ? velCost / velTerms : 0) + lengthBonus;
  };

  let bestI = 0;
  let bestJ = frames.length - 1;
  let bestCost = Infinity;

  for (let a = 0; a < indices.length; a++) {
    const i = indices[a]!;
    for (let b = a + 1; b < indices.length; b++) {
      const j = indices[b]!;
      const dur = frames[j]!.t - frames[i]!.t;
      if (dur < minDur - 1e-4) continue;
      if (dur > maxDur + 1e-4) break;
      const cost = pairCost(i, j);
      if (cost < bestCost) {
        bestCost = cost;
        bestI = i;
        bestJ = j;
      }
    }
  }

  // Local refinement around the coarse winner when strided
  if (stride > 1) {
    const iLo = Math.max(0, bestI - stride);
    const iHi = Math.min(frames.length - 2, bestI + stride);
    const jLo = Math.max(1, bestJ - stride);
    const jHi = Math.min(frames.length - 1, bestJ + stride);
    for (let i = iLo; i <= iHi; i++) {
      for (let j = Math.max(i + 2, jLo); j <= jHi; j++) {
        const dur = frames[j]!.t - frames[i]!.t;
        if (dur < minDur - 1e-4 || dur > maxDur + 1e-4) continue;
        const cost = pairCost(i, j);
        if (cost < bestCost) {
          bestCost = cost;
          bestI = i;
          bestJ = j;
        }
      }
    }
  }

  const startSec = roundMs(frames[bestI]!.t);
  const endSec = roundMs(Math.min(tLast, Math.max(startSec, frames[bestJ]!.t)));
  const score = poseDistance(poses[bestI]!, poses[bestJ]!);
  return { startSec, endSec, score };
}

/**
 * Deterministically trim a MocapClip to `[startSec, endSec]` and rebase frame timestamps to `0..duration`.
 */
export function trimMocapClip(clip: MocapClip, startSec: number, endSec: number): MocapClip {
  const { start: clampedStart, end: clampedEnd, empty } = clampTrimWindow(clip, startSec, endSec);
  if (empty) {
    return MocapClipSchema.parse({ ...clip, duration: 0, trimStart: 0, trimEnd: 0, frames: [] });
  }
  const frames = clip.frames;
  if (clampedEnd <= clampedStart + 1e-4) {
    const single = poseToFrame(0, sampleRaw(clip, clampedStart));
    return MocapClipSchema.parse({
      ...clip,
      duration: 0,
      trimStart: 0,
      trimEnd: 0,
      frames: [single],
    });
  }

  const newDuration = roundMs(clampedEnd - clampedStart);
  const out: MocapClipFrame[] = [poseToFrame(0, sampleRaw(clip, clampedStart))];

  for (const f of frames) {
    if (f.t <= clampedStart + 0.002 || f.t >= clampedEnd - 0.002) continue;
    const relT = roundMs(f.t - clampedStart);
    if (relT > out[out.length - 1]!.t + 1e-4 && relT < newDuration - 1e-4) {
      out.push(poseToFrame(relT, frameToPose(f)));
    }
  }

  out.push(poseToFrame(newDuration, sampleRaw(clip, clampedEnd)));

  return MocapClipSchema.parse({
    ...clip,
    duration: newDuration,
    trimStart: 0,
    trimEnd: newDuration,
    frames: out,
  });
}

export interface SeamlessLoopOptions {
  /** Crossfade window length in seconds. Defaults to ~15% of clip duration, clamped to [0.08, 0.5]s. */
  crossfadeSec?: number;
  /** Fraction of clip duration to use when crossfadeSec is omitted (default 0.15). */
  crossfadeFraction?: number;
  /**
   * Optional pre-trim source clip + trim start time: when lead-in frames exist before `sourceStartSec`,
   * the loop tail crossfades into the actual pre-start motion so stride velocity stays continuous!
   */
  sourceClip?: MocapClip;
  sourceStartSec?: number;
}

/**
 * Make a MocapClip loop seamlessly with zero snap/pop at the wrap boundary using shortest-arc
 * quaternion SLERP for bones and linear smoothstep blending for hipsOffset and 52 ARKit blendshapes.
 */
export function makeSeamlessLoopClip(clip: MocapClip, options?: SeamlessLoopOptions): MocapClip {
  const frames = clip.frames;
  if (frames.length < 2) {
    return MocapClipSchema.parse({ ...clip, loop: true });
  }
  const dur = Math.max(0.05, frames[frames.length - 1]!.t - frames[0]!.t);
  const defaultFade = Math.max(0.08, Math.min(0.5, dur * (options?.crossfadeFraction ?? 0.15)));
  const requestedFade = options?.crossfadeSec !== undefined ? options.crossfadeSec : defaultFade;
  const fade = Math.max(0, Math.min(dur * 0.45, requestedFade));

  if (fade <= 1e-4) {
    // Even with fade=0, snap exact wrap boundary to midpoint so there's no hard jump.
    const first = frameToPose(frames[0]!);
    const last = frameToPose(frames[frames.length - 1]!);
    const mid = blendMocapPoses(first, last, 0.5);
    const out = frames.map((f, idx) =>
      idx === 0 || idx === frames.length - 1 ? poseToFrame(f.t, mid) : poseToFrame(f.t, frameToPose(f)),
    );
    return MocapClipSchema.parse({ ...clip, loop: true, trimStart: 0, trimEnd: roundMs(dur), duration: roundMs(dur), frames: out });
  }

  const smoothstep = (u: number): number => {
    const c = Math.max(0, Math.min(1, u));
    return 0.5 - 0.5 * Math.cos(Math.PI * c);
  };

  // Check if we have genuine pre-start lead-in frames from the untrimmed source clip.
  const src = options?.sourceClip;
  const srcStart = options?.sourceStartSec;
  const srcMinT = src && src.frames.length > 0 ? src.frames[0]!.t : 0;
  const availableLeadIn = src && srcStart !== undefined ? srcStart - srcMinT : 0;

  if (src && srcStart !== undefined && availableLeadIn >= Math.min(0.06, fade * 0.5)) {
    const leadFade = Math.min(fade, availableLeadIn);
    const tEnd = frames[frames.length - 1]!.t;
    const blendStart = tEnd - leadFade;
    const out: MocapClipFrame[] = frames.map((f) => {
      if (f.t < blendStart) return poseToFrame(f.t, frameToPose(f));
      const u = (f.t - blendStart) / leadFade;
      const w = smoothstep(u);
      const leadTime = srcStart - leadFade + u * leadFade;
      const targetPose = sampleRaw(src, leadTime);
      const blended = blendMocapPoses(frameToPose(f), targetPose, w);
      return poseToFrame(f.t, blended);
    });
    // Guarantee exact wrap identity (eliminates 0.0001 rounding drift)
    out[out.length - 1] = poseToFrame(out[out.length - 1]!.t, frameToPose(out[0]!));
    return MocapClipSchema.parse({
      ...clip,
      loop: true,
      duration: roundMs(tEnd),
      trimStart: 0,
      trimEnd: roundMs(tEnd),
      frames: out,
    });
  }

  // Symmetric midpoint crossfade: blend head [0, fade/2] and tail [dur - fade/2, dur] smoothly toward midpoint pose.
  const halfFade = Math.max(0.04, fade * 0.5);
  const tStart = frames[0]!.t;
  const tEnd = frames[frames.length - 1]!.t;
  const poseStart = frameToPose(frames[0]!);
  const poseEnd = frameToPose(frames[frames.length - 1]!);
  const boundaryMid = blendMocapPoses(poseStart, poseEnd, 0.5);

  const out: MocapClipFrame[] = frames.map((f) => {
    const cur = frameToPose(f);
    const distFromStart = f.t - tStart;
    const distFromEnd = tEnd - f.t;
    if (distFromStart <= halfFade && distFromStart <= distFromEnd) {
      // At dist=0 -> 100% boundaryMid; at dist=halfFade -> 100% original pose
      const w = 1 - smoothstep(distFromStart / halfFade);
      return poseToFrame(f.t, blendMocapPoses(cur, boundaryMid, w));
    }
    if (distFromEnd <= halfFade) {
      // At dist=halfFade -> 100% original pose; at dist=0 -> 100% boundaryMid
      const w = 1 - smoothstep(distFromEnd / halfFade);
      return poseToFrame(f.t, blendMocapPoses(cur, boundaryMid, w));
    }
    return poseToFrame(f.t, cur);
  });

  // Guarantee exact wrap equality at endpoints
  out[0] = poseToFrame(out[0]!.t, boundaryMid);
  out[out.length - 1] = poseToFrame(out[out.length - 1]!.t, boundaryMid);

  return MocapClipSchema.parse({
    ...clip,
    loop: true,
    duration: roundMs(tEnd - tStart),
    trimStart: 0,
    trimEnd: roundMs(tEnd - tStart),
    frames: out,
  });
}

export interface TrimAndLoopOptions {
  startSec?: number;
  endSec?: number;
  loop?: boolean;
  autoTrimLoop?: boolean;
  crossfadeSec?: number;
}

export interface TrimAndLoopResult {
  clip: MocapClip;
  startSec: number;
  endSec: number;
  loopBlended: boolean;
  autoDetected: boolean;
  seamBeforeRad: number;
  seamAfterRad: number;
}

/**
 * Full deterministic post-processing pipeline: optional auto-cycle detection -> trim -> optional seamless SLERP loop.
 */
export function trimAndLoopMocapClip(clip: MocapClip, options: TrimAndLoopOptions = {}): TrimAndLoopResult {
  const frames = clip.frames;
  const bounds = safeClipBounds(clip);
  const wantLoop = options.loop !== false;

  if (bounds.empty) {
    const emptyClip = MocapClipSchema.parse({ ...clip, duration: 0, trimStart: 0, trimEnd: 0, loop: wantLoop, frames: [] });
    return {
      clip: emptyClip,
      startSec: 0,
      endSec: 0,
      loopBlended: false,
      autoDetected: false,
      seamBeforeRad: 0,
      seamAfterRad: 0,
    };
  }

  let rawStart = options.startSec;
  let rawEnd = options.endSec;
  let autoDetected = false;

  if (options.startSec === undefined && options.endSec === undefined && options.autoTrimLoop && frames.length >= 6) {
    const win = detectBestLoopWindow(clip);
    rawStart = win.startSec;
    rawEnd = win.endSec;
    autoDetected = true;
  }

  const { start: startSec, end: endSec } = clampTrimWindow(clip, rawStart, rawEnd);

  const trimmed = trimMocapClip(clip, startSec, endSec);
  const seamBeforeRad = Math.round(clipLoopSeam(trimmed) * 10000) / 10000;

  if (!wantLoop || trimmed.frames.length < 2) {
    const outClip = MocapClipSchema.parse({ ...trimmed, loop: wantLoop });
    return {
      clip: outClip,
      startSec,
      endSec,
      loopBlended: false,
      autoDetected,
      seamBeforeRad,
      seamAfterRad: seamBeforeRad,
    };
  }

  const looped = makeSeamlessLoopClip(trimmed, {
    crossfadeSec: options.crossfadeSec,
    sourceClip: clip,
    sourceStartSec: startSec,
  });
  const seamAfterRad = Math.round(clipLoopSeam(looped) * 10000) / 10000;
  return {
    clip: looped,
    startSec,
    endSec,
    loopBlended: true,
    autoDetected,
    seamBeforeRad,
    seamAfterRad,
  };
}
