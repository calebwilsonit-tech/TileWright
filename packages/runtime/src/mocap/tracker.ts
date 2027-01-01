import { FaceLandmarker, FilesetResolver, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import * as THREE from 'three';
import type { HumanoidBoneName, QuatTuple } from '../render3d/humanoid-rig';
import { MocapRetargeter } from './retarget';
import {
  defaultMocapOptions,
  emptyGestureScores,
  emptyGestures,
  type Landmark3D,
  type MocapCaptureMode,
  type MocapClip,
  type MocapClipFrame,
  type MocapFrame,
  type MocapTrackOptions,
} from './types';

export type TrackerStatus = 'idle' | 'loading' | 'running' | 'demo' | 'error';

export interface VideoFrameDetection {
  t: number;
  body: boolean;
  face: boolean;
  hands: boolean;
}

export interface VideoTrackStats {
  /** Number of decoded frames strictly inside the requested [windowStart, windowEnd] window. */
  windowFrames: number;
  /** Genuine (non-carried-forward) body detections inside the requested [windowStart, windowEnd] window. */
  bodyDetections: number;
  /** Genuine (non-carried-forward) face detections inside the requested [windowStart, windowEnd] window. */
  faceDetections: number;
  /** Genuine (non-carried-forward) hand detections inside the requested [windowStart, windowEnd] window. */
  handDetections: number;
  /** Genuine detections matching the active capture mode strictly inside [windowStart, windowEnd]. */
  detectedFrames: number;
  /** Per-frame genuine detection flags across decoded timestamps (used to recompute counts after auto-trim). */
  frameDetections?: VideoFrameDetection[];
  /** Decoded source video duration in seconds (capped by maxDurationSec). */
  sourceDuration: number;
  /** Effective requested window start & end in seconds. */
  windowStart: number;
  windowEnd: number;
}

/** Skeleton connections for drawing the real-time neon AI pose HUD over the webcam feed. */
const POSE_CONNECTIONS: [number, number][] = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [15, 19],
  [12, 14], [14, 16], [16, 20],
  [23, 25], [25, 27], [27, 31],
  [24, 26], [26, 28], [28, 32],
];

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/**
 * Real-time AI Face + Body + Hand Motion Capture Tracker powered by MediaPipe Tasks Vision.
 * Loads WASM and `.task` models locally (100% offline-capable in Electron & exported games).
 * Supports live webcam tracking, video-file motion extraction, recording `.mocap.json` clips,
 * and a built-in synthetic demo mode when no camera is attached.
 */
export class MocapTracker {
  options: MocapTrackOptions;
  status: TrackerStatus = 'idle';
  errorMessage = '';
  fps = 0;

  private poseLandmarker: PoseLandmarker | null = null;
  private faceLandmarker: FaceLandmarker | null = null;
  private handLandmarker: HandLandmarker | null = null;
  private visionFileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
  private loadingPromise: Promise<void> | null = null;
  private disposed = false;
  private lastVideoStats: VideoTrackStats | null = null;
  private readonly failedModels = new Set<'body' | 'face' | 'hands'>();

  private readonly retargeter = new MocapRetargeter();
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private ownVideo = false;
  private raf = 0;
  private startPerf = 0;
  private lastVideoTime = -1;
  private frameCounter = 0;
  private fpsClock = 0;

  private latest: MocapFrame | null = null;
  private readonly listeners = new Set<(frame: MocapFrame) => void>();
  private readonly statusListeners = new Set<(status: TrackerStatus, error?: string) => void>();

  // Recording state
  private _recording = false;
  private recStartSec = 0;
  private recFrames: MocapClipFrame[] = [];
  private recMode: MocapCaptureMode = 'full';
  private audioStream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private lastRecordedAudioBlob: Blob | null = null;

  constructor(options: Partial<MocapTrackOptions> = {}) {
    this.options = defaultMocapOptions(options);
  }

  get recording(): boolean {
    return this._recording;
  }

  get recordedFrameCount(): number {
    return this.recFrames.length;
  }

  get recordedDuration(): number {
    return this.recFrames.length > 0 ? this.recFrames[this.recFrames.length - 1]!.t : 0;
  }

  get recordedAudioBlob(): Blob | null {
    return this.lastRecordedAudioBlob;
  }

  get lastVideoTrackStats(): VideoTrackStats | null {
    return this.lastVideoStats;
  }

  private hasAnyModelLoaded(): boolean {
    return Boolean(this.poseLandmarker || this.faceLandmarker || this.handLandmarker || this.visionFileset);
  }

  private needsLazyModelLoad(): boolean {
    return (
      (this.options.trackBody && !this.poseLandmarker) ||
      (this.options.trackFace && !this.faceLandmarker) ||
      (this.options.trackHands && !this.handLandmarker)
    );
  }

  private maybeLazyLoadModels(): Promise<void> {
    if (this.disposed || !this.needsLazyModelLoad()) return Promise.resolve();
    if (this.status === 'running' || this.status === 'loading' || this.hasAnyModelLoaded() || this.loadingPromise !== null) {
      return this.ensureModelsLoaded();
    }
    return Promise.resolve();
  }

  /** Update tracking options live and lazily load any newly enabled MediaPipe landmarker(s). */
  setConfig(patch: Partial<MocapTrackOptions>): Promise<void> {
    if (patch.trackBody === true) this.failedModels.delete('body');
    if (patch.trackFace === true) this.failedModels.delete('face');
    if (patch.trackHands === true) this.failedModels.delete('hands');
    for (const [k, v] of Object.entries(patch) as [keyof MocapTrackOptions, unknown][]) {
      if (v !== undefined) {
        (this.options as unknown as Record<string, unknown>)[k] = v;
      }
    }
    this.recMode = this.captureMode;
    return this.maybeLazyLoadModels();
  }

  /** Convenience helper to configure the 3 capture mechanics: Body Only, Face + Voice, or Full (Face + Body). */
  setCaptureMode(mode: MocapCaptureMode): void {
    this.recMode = mode;
    if (mode === 'body') {
      this.options.trackBody = true;
      this.options.trackFace = false;
      this.options.trackHands = true;
      this.failedModels.delete('body');
      this.failedModels.delete('hands');
    } else if (mode === 'face') {
      this.options.trackBody = false;
      this.options.trackFace = true;
      this.options.trackHands = false;
      this.failedModels.delete('face');
    } else {
      this.options.trackBody = true;
      this.options.trackFace = true;
      this.options.trackHands = true;
      this.failedModels.delete('body');
      this.failedModels.delete('face');
      this.failedModels.delete('hands');
    }
    void this.maybeLazyLoadModels().catch(() => undefined);
  }

  get captureMode(): MocapCaptureMode {
    if (this.options.trackBody && !this.options.trackFace) return 'body';
    if (!this.options.trackBody && this.options.trackFace) return 'face';
    return 'full';
  }

  get currentFrame(): MocapFrame | null {
    return this.latest;
  }

  onFrame(fn: (frame: MocapFrame) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onStatus(fn: (status: TrackerStatus, error?: string) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private setStatus(status: TrackerStatus, error = ''): void {
    this.status = status;
    this.errorMessage = error;
    for (const fn of this.statusListeners) fn(status, error);
  }

  calibrateNeutral(): void {
    this.retargeter.calibrateNeutral();
  }

  clearCalibration(): void {
    this.retargeter.clearCalibration();
  }

  /** Lazily initialize only the local MediaPipe WASM + Pose, Face, and Hand Landmarkers needed by current options. */
  async ensureModelsLoaded(needed?: { body?: boolean; face?: boolean; hands?: boolean }): Promise<void> {
    if (this.disposed) throw new Error('MocapTracker has been disposed.');
    const needBody = needed?.body ?? this.options.trackBody;
    const needFace = needed?.face ?? this.options.trackFace;
    const needHands = needed?.hands ?? this.options.trackHands;
    const missingBody = needBody && !this.poseLandmarker;
    const missingFace = needFace && !this.faceLandmarker;
    const missingHands = needHands && !this.handLandmarker;
    if (!missingBody && !missingFace && !missingHands) return;
    if (this.loadingPromise) {
      await this.loadingPromise;
      if (this.disposed) throw new Error('MocapTracker has been disposed.');
      return this.ensureModelsLoaded({ body: needBody, face: needFace, hands: needHands });
    }

    const wasRunning = this.status === 'running';
    this.loadingPromise = (async () => {
      if (!wasRunning) this.setStatus('loading');
      const base = (this.options.modelBasePath || './mediapipe').replace(/\/$/, '');
      if (!this.visionFileset) {
        this.visionFileset = await FilesetResolver.forVisionTasks(`${base}/wasm`);
      }
      const vision = this.visionFileset;

      const loadWithFallback = async <T>(create: (delegate: 'GPU' | 'CPU') => Promise<T>): Promise<T> => {
        try {
          return await create('GPU');
        } catch {
          return await create('CPU');
        }
      };

      const created: {
        pose: PoseLandmarker | null;
        face: FaceLandmarker | null;
        hand: HandLandmarker | null;
      } = { pose: null, face: null, hand: null };
      const tasks: { kind: 'body' | 'face' | 'hands'; promise: Promise<void> }[] = [];

      if (missingBody) {
        tasks.push({
          kind: 'body',
          promise: loadWithFallback((delegate) =>
            PoseLandmarker.createFromOptions(vision, {
              baseOptions: { modelAssetPath: `${base}/models/pose_landmarker_lite.task`, delegate },
              runningMode: 'VIDEO',
              numPoses: 1,
              minPoseDetectionConfidence: 0.35,
              minPosePresenceConfidence: 0.35,
              minTrackingConfidence: 0.35,
            }),
          ).then((pose) => {
            silenceMediaPipeTelemetry(pose);
            created.pose = pose;
          }),
        });
      }
      if (missingFace) {
        tasks.push({
          kind: 'face',
          promise: loadWithFallback((delegate) =>
            FaceLandmarker.createFromOptions(vision, {
              baseOptions: { modelAssetPath: `${base}/models/face_landmarker.task`, delegate },
              runningMode: 'VIDEO',
              numFaces: 1,
              outputFaceBlendshapes: true,
              outputFacialTransformationMatrixes: true,
              minFaceDetectionConfidence: 0.22,
              minFacePresenceConfidence: 0.22,
              minTrackingConfidence: 0.22,
            }),
          ).then((face) => {
            silenceMediaPipeTelemetry(face);
            created.face = face;
          }),
        });
      }
      if (missingHands) {
        tasks.push({
          kind: 'hands',
          promise: loadWithFallback((delegate) =>
            HandLandmarker.createFromOptions(vision, {
              baseOptions: { modelAssetPath: `${base}/models/hand_landmarker.task`, delegate },
              runningMode: 'VIDEO',
              numHands: 2,
              minHandDetectionConfidence: 0.45,
              minHandPresenceConfidence: 0.45,
              minTrackingConfidence: 0.45,
            }),
          ).then((hand) => {
            silenceMediaPipeTelemetry(hand);
            created.hand = hand;
          }),
        });
      }

      const settled = await Promise.allSettled(tasks.map((t) => t.promise));
      const failures: unknown[] = [];
      settled.forEach((res, i) => {
        if (res.status === 'rejected') {
          this.failedModels.add(tasks[i]!.kind);
          failures.push(res.reason);
        }
      });

      if (failures.length > 0 || this.disposed) {
        for (const lm of [created.pose, created.face, created.hand]) {
          try {
            lm?.close();
          } catch {
            /* ignore cleanup error */
          }
        }
        throw failures[0] ?? new Error('MocapTracker was disposed while loading models.');
      }

      if (created.pose) {
        this.poseLandmarker = created.pose;
        this.failedModels.delete('body');
      }
      if (created.face) {
        this.faceLandmarker = created.face;
        this.failedModels.delete('face');
      }
      if (created.hand) {
        this.handLandmarker = created.hand;
        this.failedModels.delete('hands');
      }
    })()
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!wasRunning && !this.disposed) {
          this.setStatus('error', `Could not load AI tracking models: ${msg}`);
        }
        throw err;
      })
      .finally(() => {
        this.loadingPromise = null;
      });

    return this.loadingPromise;
  }

  /** List available camera devices for the user to choose from. */
  static async listCameras(): Promise<{ deviceId: string; label: string }[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  }

  /** Start live webcam capture & real-time AI body + face tracking. */
  async startWebcam(videoEl?: HTMLVideoElement, deviceId?: string): Promise<void> {
    this.stop();
    try {
      await this.ensureModelsLoaded();
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Webcam access is not available in this browser/environment.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });

      this.stream = stream;
      if (videoEl) {
        this.videoEl = videoEl;
        this.ownVideo = false;
      } else {
        const v = document.createElement('video');
        v.playsInline = true;
        v.muted = true;
        this.videoEl = v;
        this.ownVideo = true;
      }
      this.videoEl.srcObject = stream;
      await this.videoEl.play();

      this.retargeter.reset();
      this.startPerf = performance.now();
      this.fpsClock = this.startPerf;
      this.frameCounter = 0;
      this.lastVideoTime = -1;
      this.setStatus('running');
      this.loopWebcam();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus('error', msg);
      throw err;
    }
  }

  private loopWebcam = (): void => {
    if (this.status !== 'running' || !this.videoEl) return;
    this.raf = requestAnimationFrame(this.loopWebcam);

    const v = this.videoEl;
    if (v.readyState < 2 || v.videoWidth === 0) return;
    if (v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;

    const nowMs = performance.now();
    const tSec = (nowMs - this.startPerf) / 1000;
    const frame = this.inferVideoElement(v, nowMs, tSec);
    this.emitFrame(frame);

    this.frameCounter++;
    if (nowMs - this.fpsClock >= 1000) {
      this.fps = Math.round((this.frameCounter * 1000) / (nowMs - this.fpsClock));
      this.frameCounter = 0;
      this.fpsClock = nowMs;
    }
  };

  /** Process an uploaded/recorded video file through AI Body + Face tracking to produce a MocapClip! */
  async trackVideoFile(
    file: File | Blob,
    clipName: string,
    onProgress?: (pct: number) => void,
    sampleFps = 24,
    opts?: {
      startSec?: number;
      endSec?: number;
      maxDurationSec?: number;
      signal?: AbortSignal;
      seekTimeoutMs?: number;
      onStats?: (stats: VideoTrackStats) => void;
    },
  ): Promise<MocapClip> {
    const signal = opts?.signal;
    const checkAborted = (): void => {
      if (signal?.aborted || this.disposed) {
        throw new Error('Video tracking was cancelled.');
      }
    };
    checkAborted();
    await this.ensureModelsLoaded();
    checkAborted();

    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    const seekTimeoutMs = Math.max(20, opts?.seekTimeoutMs ?? 4000);

    const seekVideo = (targetSec: number): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted || this.disposed) {
          reject(new Error('Video tracking was cancelled.'));
          return;
        }
        if (Math.abs(video.currentTime - targetSec) < 1e-4 && video.readyState >= 2) {
          resolve();
          return;
        }
        let done = false;
        const cleanup = (): void => {
          clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          video.removeEventListener('error', onError);
          signal?.removeEventListener('abort', onAbort);
        };
        const onSeeked = (): void => {
          if (done) return;
          done = true;
          cleanup();
          resolve();
        };
        const onError = (): void => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error(`Video decode error while seeking to ${targetSec.toFixed(2)}s.`));
        };
        const onAbort = (): void => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error('Video tracking was cancelled.'));
        };
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error(`Timed out seeking video to ${targetSec.toFixed(2)}s.`));
        }, seekTimeoutMs);
        video.addEventListener('seeked', onSeeked);
        video.addEventListener('error', onError);
        signal?.addEventListener('abort', onAbort, { once: true });
        video.currentTime = targetSec;
      });

    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted || this.disposed) {
          reject(new Error('Video tracking was cancelled.'));
          return;
        }
        let done = false;
        const cleanup = (): void => {
          clearTimeout(timer);
          video.onloadedmetadata = null;
          video.onerror = null;
          signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = (): void => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error('Video tracking was cancelled.'));
        };
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error('Timed out waiting for video metadata.'));
        }, 10_000);
        video.onloadedmetadata = () => {
          if (done) return;
          done = true;
          cleanup();
          resolve();
        };
        video.onerror = () => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error('Could not decode that video file.'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      checkAborted();

      // Handle Chromium .webm files whose EBML header omits duration (reported as Infinity)
      let rawDuration = video.duration;
      if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
        await seekVideo(1e7);
        checkAborted();
        rawDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : video.currentTime;
        await seekVideo(0);
        checkAborted();
      }
      if (!Number.isFinite(rawDuration) || rawDuration <= 0.02) {
        throw new Error('Could not determine a valid duration for that video file.');
      }

      const maxDur = Math.max(1, Math.min(300, opts?.maxDurationSec ?? 120));
      const fullDuration = Math.min(maxDur, rawDuration);
      const fps = Math.max(5, Math.min(30, Math.round(sampleFps)));
      const step = 1 / fps;

      const windowStart = opts?.startSec ?? 0;
      const windowEnd = opts?.endSec !== undefined ? Math.min(fullDuration, opts.endSec) : fullDuration;

      // When an explicit window is requested, decode only [startSec - leadIn, endSec] for speed & low RAM.
      const leadIn = 0.5;
      const decodeStart = opts?.startSec !== undefined ? Math.max(0, Math.min(fullDuration, opts.startSec - leadIn)) : 0;
      const decodeEnd = opts?.endSec !== undefined ? Math.min(fullDuration, Math.max(decodeStart, opts.endSec)) : fullDuration;
      const span = Math.max(step, decodeEnd - decodeStart);

      const frames: MocapClipFrame[] = [];
      const frameDetections: VideoFrameDetection[] = [];
      let lastValidBones: Record<string, QuatTuple> | null = null;
      let lastValidHips: [number, number, number] | undefined;
      let lastValidBs: Record<string, number> | undefined;
      let windowFrames = 0;
      let bodyDetections = 0;
      let faceDetections = 0;
      let handDetections = 0;
      let detectedFrames = 0;
      this.retargeter.reset();

      let tsMs = Math.ceil(performance.now()) + 1000;
      for (let t = decodeStart; t <= decodeEnd + 1e-4; t += step) {
        checkAborted();
        const clampedT = Math.min(decodeEnd, t);
        await seekVideo(clampedT);
        checkAborted();
        tsMs += Math.max(1, Math.round(step * 1000));
        const { frame, detectedBody, detectedFace, detectedHands } = this.inferVideoElementWithDetections(video, tsMs, clampedT);
        this.emitFrame(frame);

        const roundedT = Math.round(clampedT * 1000) / 1000;
        frameDetections.push({
          t: roundedT,
          body: detectedBody,
          face: detectedFace,
          hands: detectedHands,
        });

        const inWindow = windowStart < fullDuration && clampedT >= windowStart - 1e-4 && clampedT <= windowEnd + 1e-4;
        if (inWindow) {
          windowFrames++;
          if (detectedBody) bodyDetections++;
          if (detectedFace) faceDetections++;
          if (detectedHands) handDetections++;
          const modeHit =
            this.captureMode === 'body'
              ? detectedBody
              : this.captureMode === 'face'
                ? detectedFace
                : detectedBody || detectedFace;
          if (modeHit) detectedFrames++;
        }

        const hasBones = Object.keys(frame.pose.bones).length > 0;
        const hasBs = Object.keys(frame.pose.blendshapes ?? {}).length > 0;
        if (hasBones) {
          lastValidBones = { ...(frame.pose.bones as Record<string, QuatTuple>) };
          lastValidHips = frame.pose.hipsOffset ? [...frame.pose.hipsOffset] : undefined;
        }
        if (hasBs) {
          lastValidBs = { ...(frame.pose.blendshapes ?? {}) };
        }
        frames.push({
          t: roundedT,
          bones: hasBones ? (frame.pose.bones as Record<string, QuatTuple>) : (lastValidBones ? { ...lastValidBones } : {}),
          hipsOffset: hasBones ? frame.pose.hipsOffset : (lastValidHips ? [...lastValidHips] : undefined),
          blendshapes: hasBs ? frame.pose.blendshapes : (lastValidBs ? { ...lastValidBs } : undefined),
        });
        onProgress?.(Math.min(1, (clampedT - decodeStart) / span));
      }

      const stats: VideoTrackStats = {
        windowFrames,
        bodyDetections,
        faceDetections,
        handDetections,
        detectedFrames,
        frameDetections,
        sourceDuration: Math.round(fullDuration * 1000) / 1000,
        windowStart: Math.round(windowStart * 1000) / 1000,
        windowEnd: Math.round(windowEnd * 1000) / 1000,
      };
      this.lastVideoStats = stats;
      opts?.onStats?.(stats);

      const clipEnd = frames.length > 0 ? frames[frames.length - 1]!.t : Math.round(fullDuration * 1000) / 1000;
      return {
        schemaVersion: 1,
        name: clipName || 'video-mocap',
        captureMode: this.captureMode,
        fps,
        duration: Math.round(clipEnd * 1000) / 1000,
        hasBody: this.options.trackBody,
        hasFace: this.options.trackFace,
        hasHands: this.options.trackHands,
        loop: true,
        trimStart: 0,
        trimEnd: Math.round(clipEnd * 1000) / 1000,
        audioOffset: 0,
        createdAt: new Date().toISOString(),
        frames,
      };
    } finally {
      video.src = '';
      URL.revokeObjectURL(url);
    }
  }

  private inferVideoElement(video: HTMLVideoElement, timestampMs: number, tSec: number): MocapFrame {
    return this.inferVideoElementWithDetections(video, timestampMs, tSec).frame;
  }

  private inferVideoElementWithDetections(
    video: HTMLVideoElement,
    timestampMs: number,
    tSec: number,
  ): { frame: MocapFrame; detectedBody: boolean; detectedFace: boolean; detectedHands: boolean } {
    if (
      this.status === 'running' &&
      !this.loadingPromise &&
      !this.disposed &&
      ((this.options.trackBody && !this.poseLandmarker && !this.failedModels.has('body')) ||
        (this.options.trackFace && !this.faceLandmarker && !this.failedModels.has('face')) ||
        (this.options.trackHands && !this.handLandmarker && !this.failedModels.has('hands')))
    ) {
      void this.ensureModelsLoaded().catch(() => undefined);
    }

    let poseWorld: Landmark3D[] | undefined;
    let pose2d: Landmark3D[] | undefined;
    let face2d: Landmark3D[] | undefined;
    let faceBlendshapes: Record<string, number> | undefined;
    let faceMatrix: Float32Array | number[] | undefined;
    let leftHand2d: Landmark3D[] | undefined;
    let rightHand2d: Landmark3D[] | undefined;
    let leftHandWorld: Landmark3D[] | undefined;
    let rightHandWorld: Landmark3D[] | undefined;

    if (this.options.trackBody && this.poseLandmarker) {
      const res = this.poseLandmarker.detectForVideo(video, timestampMs);
      if (res.worldLandmarks?.[0]) poseWorld = res.worldLandmarks[0] as Landmark3D[];
      if (res.landmarks?.[0]) pose2d = res.landmarks[0] as Landmark3D[];
    }

    if (this.options.trackFace && this.faceLandmarker) {
      const res = this.faceLandmarker.detectForVideo(video, timestampMs);
      if (res.faceLandmarks?.[0]) face2d = res.faceLandmarks[0] as Landmark3D[];
      const cats = res.faceBlendshapes?.[0]?.categories;
      if (cats) {
        faceBlendshapes = {};
        for (const c of cats) {
          if (c.categoryName) faceBlendshapes[c.categoryName] = c.score;
        }
      }
      if (res.facialTransformationMatrixes?.[0]?.data) {
        faceMatrix = res.facialTransformationMatrixes[0].data;
      }
    }

    if (this.options.trackHands && this.handLandmarker) {
      const res = this.handLandmarker.detectForVideo(video, timestampMs);
      if (res.landmarks) {
        const pL = pose2d?.[15];
        const pR = pose2d?.[16];
        const usePoseMatch = Boolean(pL && pR && (pL.visibility ?? 0.5) > 0.25 && (pR.visibility ?? 0.5) > 0.25);
        res.landmarks.forEach((hand, i) => {
          const h2 = hand as Landmark3D[];
          const hw = res.worldLandmarks?.[i] as Landmark3D[] | undefined;
          let isAvatarLeft: boolean;
          if (usePoseMatch && h2[0]) {
            // Match each detected hand wrist to the closer pose wrist (when within reasonable proximity) so mirror & handedness never conflict.
            const dL = Math.hypot(h2[0].x - pL!.x, h2[0].y - pL!.y);
            const dR = Math.hypot(h2[0].x - pR!.x, h2[0].y - pR!.y);
            if (Math.min(dL, dR) < 0.2) {
              const anatomicalLeft = dL <= dR;
              isAvatarLeft = this.options.mirror ? !anatomicalLeft : anatomicalLeft;
            } else {
              const side = res.handedness?.[i]?.[0]?.categoryName;
              isAvatarLeft = this.options.mirror ? side === 'Left' : side === 'Right';
            }
          } else {
            // MediaPipe HandLandmarker assumes a mirrored selfie image, so "Left" in raw camera frames is anatomical right.
            const side = res.handedness?.[i]?.[0]?.categoryName;
            isAvatarLeft = this.options.mirror ? side === 'Left' : side === 'Right';
          }
          if (isAvatarLeft && !leftHand2d) {
            leftHand2d = h2;
            leftHandWorld = hw;
          } else if (!isAvatarLeft && !rightHand2d) {
            rightHand2d = h2;
            rightHandWorld = hw;
          } else if (!leftHand2d) {
            leftHand2d = h2;
            leftHandWorld = hw;
          } else if (!rightHand2d) {
            rightHand2d = h2;
            rightHandWorld = hw;
          }
        });
      }
    }

    const detectedBody = Boolean(poseWorld && poseWorld.length >= 33);
    const detectedFace = Boolean(
      (faceBlendshapes && Object.keys(faceBlendshapes).length > 0) ||
        (face2d && face2d.length > 0) ||
        (faceMatrix && faceMatrix.length >= 16),
    );
    const detectedHands = Boolean((leftHand2d && leftHand2d.length > 0) || (rightHand2d && rightHand2d.length > 0));

    const frame = this.retargeter.retarget({
      t: tSec,
      poseWorld,
      pose2d,
      face2d,
      faceBlendshapes,
      faceMatrix,
      leftHand2d,
      rightHand2d,
      leftHandWorld,
      rightHandWorld,
      mirror: this.options.mirror,
      upperBodyOnly: this.options.upperBodyOnly,
      smoothing: this.options.smoothing,
      headSensitivity: this.options.headSensitivity,
      depthTracking: this.options.depthTracking,
      armDepthGain: this.options.armDepthGain,
      stability: this.options.stability,
    });
    return { frame, detectedBody, detectedFace, detectedHands };
  }

  /**
   * Synthetic live Mocap Demo mode: generates expressive procedural body + face animation
   * (friendly wave, head look, blinking, smiling, talking) so you can test Mocap Studio,
   * recording, and 3D avatar retargeting even without turning on a physical camera.
   */
  startDemoMode(): void {
    this.stop();
    this.startPerf = performance.now();
    this.setStatus('demo');
    const tick = (): void => {
      if (this.status !== 'demo') return;
      this.raf = requestAnimationFrame(tick);
      const t = (performance.now() - this.startPerf) / 1000;
      const frame = buildDemoMocapFrame(t);
      this.fps = 60;
      this.emitFrame(frame);
    };
    tick();
  }

  private emitFrame(frame: MocapFrame): void {
    this.latest = frame;
    if (this._recording) {
      const relT = Math.max(0, Math.round((frame.t - this.recStartSec) * 1000) / 1000);
      this.recFrames.push({
        t: relT,
        bones: { ...(frame.pose.bones as Record<string, QuatTuple>) },
        hipsOffset: frame.pose.hipsOffset ? [...frame.pose.hipsOffset] : undefined,
        blendshapes: frame.pose.blendshapes ? { ...frame.pose.blendshapes } : undefined,
      });
    }
    for (const fn of this.listeners) fn(frame);
  }

  startRecording(opts?: { recordAudio?: boolean }): void {
    this.recFrames = [];
    this.recStartSec = this.latest?.t ?? 0;
    this.recMode = this.captureMode;
    this.lastRecordedAudioBlob = null;
    this.audioChunks = [];
    this._recording = true;

    if (opts?.recordAudio && typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
      void navigator.mediaDevices
        .getUserMedia({ audio: true, video: false })
        .then((aStream) => {
          if (!this._recording) {
            for (const tr of aStream.getTracks()) tr.stop();
            return;
          }
          this.audioStream = aStream;
          const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : MediaRecorder.isTypeSupported('audio/webm')
              ? 'audio/webm'
              : '';
          const rec = mime ? new MediaRecorder(aStream, { mimeType: mime }) : new MediaRecorder(aStream);
          rec.ondataavailable = (ev) => {
            if (ev.data.size > 0) this.audioChunks.push(ev.data);
          };
          rec.start(100);
          this.mediaRecorder = rec;
        })
        .catch(() => {
          // No microphone or mic denied: continue recording facial/body motion cleanly
        });
    }
  }

  private buildRecordedClip(name: string): MocapClip {
    const duration = this.recFrames.length > 0 ? this.recFrames[this.recFrames.length - 1]!.t : 0;
    const fps = duration > 0.1 ? Math.max(10, Math.min(60, Math.round(this.recFrames.length / duration))) : 30;
    return {
      schemaVersion: 1,
      name,
      captureMode: this.recMode,
      fps,
      duration,
      hasBody: this.recMode !== 'face',
      hasFace: this.recMode !== 'body',
      hasHands: this.options.trackHands,
      loop: this.recMode === 'body',
      trimStart: 0,
      trimEnd: duration,
      audioOffset: 0,
      createdAt: new Date().toISOString(),
      frames: this.recFrames.slice(),
    };
  }

  stopRecording(name = 'mocap-take'): MocapClip {
    this._recording = false;
    this.cleanupAudioRecorder();
    return this.buildRecordedClip(name);
  }

  /** Stop recording and finalize any synchronized microphone voice/monologue audio blob! */
  async stopRecordingWithAudio(name = 'mocap-take'): Promise<{ clip: MocapClip; audioBlob: Blob | null }> {
    this._recording = false;
    const clip = this.buildRecordedClip(name);
    const rec = this.mediaRecorder;
    if (!rec || rec.state === 'inactive') {
      this.cleanupAudioRecorder();
      return { clip, audioBlob: null };
    }
    const blob = await new Promise<Blob | null>((resolve) => {
      rec.onstop = () => {
        const b = this.audioChunks.length > 0 ? new Blob(this.audioChunks, { type: rec.mimeType || 'audio/webm' }) : null;
        resolve(b);
      };
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
    });
    this.cleanupAudioRecorder();
    this.lastRecordedAudioBlob = blob;
    return { clip, audioBlob: blob };
  }

  private cleanupAudioRecorder(): void {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        /* ignore */
      }
    }
    this.mediaRecorder = null;
    if (this.audioStream) {
      for (const tr of this.audioStream.getTracks()) tr.stop();
      this.audioStream = null;
    }
  }

  stop(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      if (this.ownVideo) this.videoEl.remove();
      this.videoEl = null;
      this.ownVideo = false;
    }
    this._recording = false;
    if (this.status !== 'idle') this.setStatus('idle');
  }

  /** Draw real-time skeleton, face mesh dots, and hand connections onto a 2D overlay canvas. */
  drawOverlay(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    ctx.clearRect(0, 0, width, height);
    const f = this.latest;
    if (!f) return;

    const mirror = this.options.mirror;
    const px = (x: number): number => (mirror ? (1 - x) * width : x * width);
    const py = (y: number): number => y * height;

    // 1. Body skeleton
    if (f.rawPose2d && f.rawPose2d.length >= 33) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      for (const [a, b] of POSE_CONNECTIONS) {
        const la = f.rawPose2d[a];
        const lb = f.rawPose2d[b];
        if (!la || !lb) continue;
        if ((la.visibility ?? 1) < 0.3 || (lb.visibility ?? 1) < 0.3) continue;
        ctx.beginPath();
        ctx.moveTo(px(la.x), py(la.y));
        ctx.lineTo(px(lb.x), py(lb.y));
        ctx.stroke();
      }
      ctx.fillStyle = '#facc15';
      for (let i = 11; i < f.rawPose2d.length; i++) {
        const lm = f.rawPose2d[i]!;
        if ((lm.visibility ?? 1) < 0.35) continue;
        ctx.beginPath();
        ctx.arc(px(lm.x), py(lm.y), 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. Face 478 landmarks (lightweight point cloud)
    if (f.rawFace2d && f.rawFace2d.length > 0) {
      ctx.fillStyle = 'rgba(74, 222, 128, 0.8)';
      for (let i = 0; i < f.rawFace2d.length; i += 2) {
        const lm = f.rawFace2d[i]!;
        ctx.fillRect(px(lm.x) - 1, py(lm.y) - 1, 2.2, 2.2);
      }
    }

    // 3. Hands
    const drawHand = (hand: Landmark3D[] | undefined, color: string): void => {
      if (!hand || hand.length < 21) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      for (const [a, b] of HAND_CONNECTIONS) {
        const la = hand[a]!;
        const lb = hand[b]!;
        ctx.beginPath();
        ctx.moveTo(px(la.x), py(la.y));
        ctx.lineTo(px(lb.x), py(lb.y));
        ctx.stroke();
      }
    };
    drawHand(f.rawLeftHand2d, '#c084fc');
    drawHand(f.rawRightHand2d, '#fb7185');
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.poseLandmarker?.close();
    this.faceLandmarker?.close();
    this.handLandmarker?.close();
    this.poseLandmarker = null;
    this.faceLandmarker = null;
    this.handLandmarker = null;
    this.visionFileset = null;
  }
}

/**
 * Disable @mediapipe/tasks-vision's hardcoded outbound telemetry logger (odml.pa.googleapis.com)
 * so offline Electron sessions never phone home or trigger CSP connect-src errors on timer/close.
 */
function silenceMediaPipeTelemetry(task: unknown): void {
  const seen = new Set<unknown>();
  const visit = (obj: unknown, depth: number): void => {
    if (!obj || typeof obj !== 'object' || depth > 3 || seen.has(obj)) return;
    seen.add(obj);
    const rec = obj as Record<string, unknown>;
    if (typeof rec.flush === 'function' && typeof rec.close === 'function' && 'error' in rec === false) {
      rec.error = new Error('Offline mode');
      for (const [k, v] of Object.entries(rec)) {
        if (Array.isArray(v)) rec[k] = [];
        else if (typeof v === 'number' && v > 0) {
          clearInterval(v);
          rec[k] = undefined;
        }
      }
      return;
    }
    for (const val of Object.values(rec)) visit(val, depth + 1);
  };
  visit(task, 0);
}

/** Generate a lively, natural synthetic MocapFrame for Demo Mode and automated testing. */
export function buildDemoMocapFrame(t: number): MocapFrame {
  const qFromEuler = (x: number, y: number, z: number): QuatTuple => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
    return [q.x, q.y, q.z, q.w];
  };

  const wavePhase = Math.sin(t * 5.2);
  const smileVal = 0.35 + 0.5 * Math.max(0, Math.sin(t * 1.1));
  const blinkVal = Math.pow(Math.max(0, Math.sin(t * 2.1)), 28);
  const jawVal = 0.08 + 0.38 * Math.max(0, Math.sin(t * 3.1) * Math.sin(t * 0.7));
  const browVal = 0.2 + 0.35 * Math.max(0, Math.sin(t * 1.5));

  const bones: Partial<Record<HumanoidBoneName, QuatTuple>> = {
    hips: qFromEuler(0, Math.sin(t * 0.9) * 0.12, Math.sin(t * 1.4) * 0.04),
    spine: qFromEuler(Math.sin(t * 1.6) * 0.05, Math.sin(t * 0.9) * 0.08, 0),
    chest: qFromEuler(0, Math.sin(t * 0.9) * 0.08, 0),
    neck: qFromEuler(Math.sin(t * 1.3) * 0.08, Math.sin(t * 0.8) * 0.14, 0),
    head: qFromEuler(Math.sin(t * 1.3) * 0.12, Math.sin(t * 0.8) * 0.22, Math.sin(t * 1.1) * 0.08),
    // Right arm waves hello!
    rightUpperArm: qFromEuler(-0.35, 0, -2.15 + wavePhase * 0.12),
    rightLowerArm: qFromEuler(-0.25, 0, -0.45 + wavePhase * 0.35),
    rightHand: qFromEuler(0, 0, wavePhase * 0.2),
    // Left arm relaxes slightly outward
    leftUpperArm: qFromEuler(0.15, 0, 0.25 + Math.sin(t * 1.4) * 0.08),
    leftLowerArm: qFromEuler(-0.4, 0, 0.1),
    leftUpperLeg: qFromEuler(Math.sin(t * 1.4) * 0.05, 0, 0.04),
    rightUpperLeg: qFromEuler(-Math.sin(t * 1.4) * 0.05, 0, -0.04),
  };

  const blendshapes: Record<string, number> = {
    mouthSmileLeft: smileVal,
    mouthSmileRight: smileVal,
    jawOpen: jawVal,
    eyeBlinkLeft: blinkVal,
    eyeBlinkRight: blinkVal,
    browInnerUp: browVal,
    browOuterUpLeft: browVal * 0.7,
    browOuterUpRight: browVal * 0.7,
    eyeLookOutLeft: Math.max(0, Math.sin(t * 0.8) * 0.4),
    eyeLookInRight: Math.max(0, Math.sin(t * 0.8) * 0.4),
  };

  const gestures = emptyGestures();
  const gestureScores = emptyGestureScores();
  gestureScores.smile = smileVal;
  gestures.smile = smileVal > 0.45;
  gestureScores.jawOpen = jawVal;
  gestures.jawOpen = jawVal > 0.32;
  gestureScores.blinkLeft = blinkVal;
  gestureScores.blinkRight = blinkVal;
  gestures.blinkLeft = blinkVal > 0.5;
  gestures.blinkRight = blinkVal > 0.5;
  gestureScores.waveRight = 0.85;
  gestures.waveRight = true;

  return {
    t,
    pose: {
      bones,
      hipsOffset: [Math.sin(t * 1.4) * 0.04, Math.abs(Math.sin(t * 2.8)) * 0.03, 0],
      blendshapes,
    },
    gestures,
    gestureScores,
    confidence: 1,
  };
}
