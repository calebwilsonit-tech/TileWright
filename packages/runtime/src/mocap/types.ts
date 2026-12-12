import { z } from 'zod';
import type { HumanoidPoseData } from '../render3d/humanoid-rig';

export interface Landmark3D {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export const MOCAP_GESTURES = [
  'smile',
  'jawOpen',
  'blinkLeft',
  'blinkRight',
  'browRaise',
  'handsUp',
  'waveLeft',
  'waveRight',
  'crouch',
  'jump',
  'leanLeft',
  'leanRight',
  'tPose',
  'headNod',
  'headShake',
  'punchLeft',
  'punchRight',
] as const;

export type MocapGestureName = (typeof MOCAP_GESTURES)[number];

export interface MocapFrame {
  /** Time in seconds from start of clip or session. */
  t: number;
  /** Retargeted humanoid bone rotations, hips offset, and 52 ARKit face blendshapes. */
  pose: HumanoidPoseData;
  /** Binary gesture / expression triggers (debounced). */
  gestures: Record<MocapGestureName, boolean>;
  /** Continuous 0..1 confidence score for each gesture / expression. */
  gestureScores: Record<MocapGestureName, number>;
  /** Optional 2D normalized landmarks for HUD overlay rendering (not required in saved clips). */
  rawPose2d?: Landmark3D[];
  rawFace2d?: Landmark3D[];
  rawLeftHand2d?: Landmark3D[];
  rawRightHand2d?: Landmark3D[];
  /** Overall tracking confidence 0..1. */
  confidence: number;
}

export interface MocapTrackOptions {
  trackBody: boolean;
  trackFace: boolean;
  trackHands: boolean;
  mirror: boolean;
  upperBodyOnly: boolean;
  /** Smoothing factor 0 (raw) .. 1 (very smooth). Default 0.45. */
  smoothing: number;
  /** Multiplier for head yaw/pitch/roll & lean responsiveness (0.5..3.0, default 1.35). */
  headSensitivity: number;
  /** Track forward/back & side-to-side movement using scale-normalized depth estimation. */
  depthTracking: boolean;
  /** Forward/back arm depth amplification using 2D foreshortening reconstruction (0.5..2.5, default 1.65). */
  armDepthGain: number;
  /** Anti-jitter stability strength (0 = raw .. 1 = rock-steady spike rejection & deadzone, default 0.6). */
  stability: number;
  /** Base URL for local MediaPipe WASM and .task models (default "./mediapipe"). */
  modelBasePath?: string;
}

export function defaultMocapOptions(partial: Partial<MocapTrackOptions> = {}): MocapTrackOptions {
  return {
    trackBody: true,
    trackFace: true,
    trackHands: false,
    mirror: true,
    upperBodyOnly: false,
    smoothing: 0.45,
    headSensitivity: 1.35,
    depthTracking: true,
    armDepthGain: 1.65,
    stability: 0.6,
    modelBasePath: './mediapipe',
    ...partial,
  };
}

const QuatSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);

export const MocapClipFrameSchema = z.object({
  t: z.number().min(0),
  bones: z.record(z.string(), QuatSchema).default({}),
  hipsOffset: z.tuple([z.number(), z.number(), z.number()]).optional(),
  blendshapes: z.record(z.string(), z.number()).optional(),
});

export type MocapCaptureMode = 'full' | 'body' | 'face';

export const MocapClipSchema = z.object({
  schemaVersion: z.number().int().min(1).default(1),
  name: z.string().min(1),
  /** Whether this clip was captured as Full (Face+Body), Body Only (far-range), or Face + Voice (close-up). */
  captureMode: z.enum(['full', 'body', 'face']).default('full'),
  fps: z.number().min(1).max(120).default(30),
  duration: z.number().min(0).default(0),
  hasBody: z.boolean().default(true),
  hasFace: z.boolean().default(true),
  hasHands: z.boolean().default(false),
  loop: z.boolean().default(true),
  trimStart: z.number().min(0).default(0),
  trimEnd: z.number().min(0).default(0),
  /** Optional relative path to a recorded or imported voice/monologue audio file (e.g. "assets/audio/intro.webm"). */
  audioAsset: z.string().optional(),
  /** Optional audio sync offset in seconds (positive delays audio slightly relative to face motion). */
  audioOffset: z.number().default(0),
  createdAt: z.string().optional(),
  frames: z.array(MocapClipFrameSchema).default([]),
});

export type MocapClipFrame = z.infer<typeof MocapClipFrameSchema>;
export type MocapClip = z.infer<typeof MocapClipSchema>;

export function emptyGestures(): Record<MocapGestureName, boolean> {
  return {
    smile: false,
    jawOpen: false,
    blinkLeft: false,
    blinkRight: false,
    browRaise: false,
    handsUp: false,
    waveLeft: false,
    waveRight: false,
    crouch: false,
    jump: false,
    leanLeft: false,
    leanRight: false,
    tPose: false,
    headNod: false,
    headShake: false,
    punchLeft: false,
    punchRight: false,
  };
}

export function emptyGestureScores(): Record<MocapGestureName, number> {
  return {
    smile: 0,
    jawOpen: 0,
    blinkLeft: 0,
    blinkRight: 0,
    browRaise: 0,
    handsUp: 0,
    waveLeft: 0,
    waveRight: 0,
    crouch: 0,
    jump: 0,
    leanLeft: 0,
    leanRight: 0,
    tPose: 0,
    headNod: 0,
    headShake: 0,
    punchLeft: 0,
    punchRight: 0,
  };
}

/** Key facial ARKit blendshapes shown prominently in the Mocap Studio UI and Event Sheet pickers. */
export const FEATURED_BLENDSHAPES = [
  'jawOpen',
  'mouthSmileLeft',
  'mouthSmileRight',
  'mouthFrownLeft',
  'mouthFrownRight',
  'mouthPucker',
  'mouthFunnel',
  'eyeBlinkLeft',
  'eyeBlinkRight',
  'eyeWideLeft',
  'eyeWideRight',
  'browInnerUp',
  'browOuterUpLeft',
  'browOuterUpRight',
  'browDownLeft',
  'browDownRight',
  'cheekPuff',
  'noseSneerLeft',
  'noseSneerRight',
] as const;
