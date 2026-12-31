import type { HumanoidPoseData } from '../render3d/humanoid-rig';
import { MocapClipPlayer, blendMocapPoses, mergeMocapPoses } from './player';
import { MocapTracker, type TrackerStatus } from './tracker';
import type { MocapClip, MocapFrame, MocapGestureName } from './types';

export type AudioUrlResolver = (assetPath: string) => Promise<string | null>;

interface ActiveAudio {
  el: HTMLAudioElement;
  blobUrl?: string;
}

/**
 * Runtime Mocap Hub shared between the Mocap Studio, 3D Animator, Editor Viewport, Play Session,
 * Behaviors, Event Sheets, Logic Graphs, and TypeScript Scripts.
 *
 * Supports dual-layer animation playback per 3D entity:
 * - Primary Body / Full layer (continuous idle, walk, combat, or full-body mocap)
 * - Overlay Face + Voice layer (one-off lip-synced voice lines / monologues with synced audio!)
 */
export class MocapHub {
  readonly tracker = new MocapTracker();
  private readonly clips = new Map<string, MocapClip>();
  /** Primary body / full clip player per entity (with smooth crossfade state). */
  private readonly players = new Map<
    number,
    {
      clipName: string;
      player: MocapClipPlayer;
      fromPose?: HumanoidPoseData;
      fadeElapsed: number;
      fadeDuration: number;
      lastPose?: HumanoidPoseData;
    }
  >();
  /** Independent face + voice overlay player per entity (plays monologues/barks on top of any body!). */
  private readonly faceOverlays = new Map<number, { clipName: string; player: MocapClipPlayer; faceControlsHead: boolean }>();
  /** Active HTMLAudioElements for synced voice clips per entity. */
  private readonly activeAudio = new Map<number, ActiveAudio>();
  private audioResolver: AudioUrlResolver | null = null;
  private readonly entityPoseCallbacks = new Set<
    (entityId: number, pose: HumanoidPoseData, opts: { body: boolean; face: boolean; rootMotion: boolean }) => void
  >();
  private readonly entityPoseClearCallbacks = new Set<(entityId: number) => void>();

  /** Provide a resolver that turns a relative project path ("assets/audio/line1.webm") into a playable URL. */
  setAudioResolver(resolver: AudioUrlResolver | null): void {
    this.audioResolver = resolver;
  }

  /** Register or replace a project `.mocap.json` clip by name. */
  registerClip(clip: MocapClip): void {
    this.clips.set(clip.name, clip);
  }

  /** Replace the full library of project clips (e.g. when opening a project). */
  setClips(clips: Iterable<MocapClip>): void {
    this.clips.clear();
    for (const c of clips) this.clips.set(c.name, c);
  }

  getClip(name: string): MocapClip | undefined {
    return this.clips.get(name);
  }

  listClipNames(): string[] {
    return [...this.clips.keys()].sort();
  }

  get status(): TrackerStatus {
    return this.tracker.status;
  }

  get isTracking(): boolean {
    return this.tracker.status === 'running' || this.tracker.status === 'demo';
  }

  get latestFrame(): MocapFrame | null {
    return this.tracker.currentFrame;
  }

  /** Read a live ARKit facial blendshape value (0..1), e.g. 'jawOpen', 'mouthSmileLeft'. */
  getBlendshape(name: string): number {
    return this.tracker.currentFrame?.pose.blendshapes?.[name] ?? 0;
  }

  /** Check whether a high-level body or facial gesture is currently active. */
  isGestureActive(gesture: MocapGestureName): boolean {
    return this.tracker.currentFrame?.gestures[gesture] === true;
  }

  /** Read a gesture's continuous 0..1 score. */
  getGestureScore(gesture: MocapGestureName): number {
    return this.tracker.currentFrame?.gestureScores[gesture] ?? 0;
  }

  /** Trigger synced playback of a clip's attached voice/monologue audio file, if present. */
  private triggerClipAudio(entityId: number, clip: MocapClip, speed = 1): void {
    if (!clip.audioAsset || typeof Audio === 'undefined') return;
    this.stopAudioOnEntity(entityId);
    const asset = clip.audioAsset;
    const playUrl = (url: string, isBlob: boolean): void => {
      try {
        const el = new Audio(url);
        el.playbackRate = Math.max(0.25, Math.min(3, speed));
        this.activeAudio.set(entityId, { el, blobUrl: isBlob ? url : undefined });
        const delayMs = Math.max(0, Math.round((clip.audioOffset ?? 0) * 1000));
        if (delayMs > 0) {
          window.setTimeout(() => void el.play().catch(() => undefined), delayMs);
        } else {
          void el.play().catch(() => undefined);
        }
      } catch {
        // Headless test environment or blocked autoplay
      }
    };

    if (asset.startsWith('data:') || asset.startsWith('blob:')) {
      playUrl(asset, false);
    } else if (this.audioResolver) {
      void this.audioResolver(asset).then((url) => {
        if (url) playUrl(url, url.startsWith('blob:'));
      });
    }
  }

  stopAudioOnEntity(entityId: number): void {
    const cur = this.activeAudio.get(entityId);
    if (!cur) return;
    try {
      cur.el.pause();
      cur.el.currentTime = 0;
      if (cur.blobUrl) URL.revokeObjectURL(cur.blobUrl);
    } catch {
      /* ignore */
    }
    this.activeAudio.delete(entityId);
  }

  /** Start playing a saved mocap clip (full or body) on a specific entity id with optional smooth crossfade. */
  playClipOnEntity(
    entityId: number,
    clipName: string,
    opts?: { loop?: boolean; speed?: number; playAudio?: boolean; fadeDuration?: number },
  ): boolean {
    const clip = this.clips.get(clipName);
    if (!clip) return false;
    const prev = this.players.get(entityId);
    const fadeDuration = Math.max(0, opts?.fadeDuration ?? (prev && prev.clipName !== clipName ? 0.22 : 0));
    const player = new MocapClipPlayer(clip, opts?.loop ?? clip.loop);
    if (opts?.speed !== undefined) player.speed = opts.speed;
    this.players.set(entityId, {
      clipName,
      player,
      fromPose: fadeDuration > 0 ? prev?.lastPose : undefined,
      fadeElapsed: 0,
      fadeDuration,
    });
    if (opts?.playAudio !== false && clip.audioAsset) {
      this.triggerClipAudio(entityId, clip, player.speed);
    }
    return true;
  }

  /**
   * Play a one-off or looping Face + Voice clip (monologue / dialogue bark) layered ON TOP
   * of whatever body animation or live body tracking the character is doing!
   */
  playFaceVoiceOnEntity(
    entityId: number,
    clipName: string,
    opts?: { loop?: boolean; speed?: number; faceControlsHead?: boolean; playAudio?: boolean },
  ): boolean {
    const clip = this.clips.get(clipName);
    if (!clip) return false;
    const player = new MocapClipPlayer(clip, opts?.loop ?? false);
    if (opts?.speed !== undefined) player.speed = opts.speed;
    this.faceOverlays.set(entityId, {
      clipName,
      player,
      faceControlsHead: opts?.faceControlsHead !== false,
    });
    if (opts?.playAudio !== false && clip.audioAsset) {
      this.triggerClipAudio(entityId, clip, player.speed);
    }
    return true;
  }

  /** Play separate Body + Face clips simultaneously on an entity. */
  playLayeredOnEntity(
    entityId: number,
    opts: { bodyClip?: string; faceClip?: string; bodyLoop?: boolean; faceLoop?: boolean; speed?: number; playAudio?: boolean },
  ): boolean {
    let ok = false;
    if (opts.bodyClip) {
      ok = this.playClipOnEntity(entityId, opts.bodyClip, {
        loop: opts.bodyLoop,
        speed: opts.speed,
        playAudio: opts.faceClip ? false : opts.playAudio,
      }) || ok;
    }
    if (opts.faceClip) {
      ok = this.playFaceVoiceOnEntity(entityId, opts.faceClip, {
        loop: opts.faceLoop,
        speed: opts.speed,
        playAudio: opts.playAudio,
      }) || ok;
    }
    return ok;
  }

  stopClipOnEntity(entityId: number): void {
    this.players.delete(entityId);
    this.faceOverlays.delete(entityId);
    this.stopAudioOnEntity(entityId);
    this.clearEntityPose(entityId);
  }

  stopFaceOverlayOnEntity(entityId: number): void {
    this.faceOverlays.delete(entityId);
    this.stopAudioOnEntity(entityId);
  }

  clearPlayers(): void {
    const ids = new Set<number>([...this.players.keys(), ...this.faceOverlays.keys()]);
    for (const id of [...this.activeAudio.keys()]) this.stopAudioOnEntity(id);
    this.players.clear();
    this.faceOverlays.clear();
    for (const id of ids) this.clearEntityPose(id);
  }

  /** Step active clip layers for an entity (compositing crossfaded Body + Face overlay cleanly!). */
  stepEntityClip(entityId: number, dt: number, fallbackBodyPose?: HumanoidPoseData | null): HumanoidPoseData | null {
    const bodyEntry = this.players.get(entityId);
    const faceEntry = this.faceOverlays.get(entityId);
    if (!bodyEntry && !faceEntry) return null;

    let bodyPose: HumanoidPoseData | null = fallbackBodyPose ?? null;
    if (bodyEntry) {
      let cur = bodyEntry.player.step(dt);
      if (bodyEntry.fromPose && bodyEntry.fadeDuration > 0) {
        bodyEntry.fadeElapsed += dt;
        const alpha = Math.min(1, bodyEntry.fadeElapsed / bodyEntry.fadeDuration);
        cur = blendMocapPoses(bodyEntry.fromPose, cur, alpha);
        if (alpha >= 1) {
          bodyEntry.fromPose = undefined;
          bodyEntry.fadeDuration = 0;
        }
      }
      if (!bodyEntry.player.playing && !bodyEntry.player.loop) {
        // Cleanly release finished non-looping body clip so baked animations can resume.
        this.players.delete(entityId);
        if (!this.faceOverlays.has(entityId)) this.stopAudioOnEntity(entityId);
      } else {
        bodyEntry.lastPose = cur;
        bodyPose = cur;
      }
    }
    let facePose: HumanoidPoseData | null = null;
    if (faceEntry) {
      facePose = faceEntry.player.step(dt);
      // Cleanly remove finished one-off voice/face clip so character returns to normal face!
      if (!faceEntry.player.playing && !faceEntry.player.loop) {
        this.faceOverlays.delete(entityId);
      }
    }

    if (bodyPose && facePose) {
      return mergeMocapPoses(bodyPose, facePose, { faceControlsHead: faceEntry?.faceControlsHead !== false });
    }
    return facePose ?? bodyPose;
  }

  /** Get currently playing primary clip name on an entity (if any). */
  getEntityClipName(entityId: number): string | null {
    return this.players.get(entityId)?.clipName ?? null;
  }

  /** Check if a one-off Face + Voice monologue is currently speaking on this entity. */
  isFaceVoicePlaying(entityId: number): boolean {
    return this.faceOverlays.has(entityId);
  }

  /** Subscribe Renderer3D instances to receive poses pushed from behaviors/scripts. */
  onEntityPose(
    fn: (entityId: number, pose: HumanoidPoseData, opts: { body: boolean; face: boolean; rootMotion: boolean }) => void,
  ): () => void {
    this.entityPoseCallbacks.add(fn);
    return () => this.entityPoseCallbacks.delete(fn);
  }

  /** Subscribe Renderer3D instances to be notified when an entity releases mocap pose ownership. */
  onEntityPoseClear(fn: (entityId: number) => void): () => void {
    this.entityPoseClearCallbacks.add(fn);
    return () => this.entityPoseClearCallbacks.delete(fn);
  }

  /** Notify any attached 3D renderer that mocap is no longer driving `entityId`. */
  clearEntityPose(entityId: number): void {
    for (const fn of this.entityPoseClearCallbacks) fn(entityId);
  }

  /** Push a retargeted pose to any attached 3D renderer for `entityId`. */
  pushEntityPose(
    entityId: number,
    pose: HumanoidPoseData,
    opts: { body?: boolean; face?: boolean; rootMotion?: boolean } = {},
  ): void {
    const normalized = {
      body: opts.body !== false,
      face: opts.face !== false,
      rootMotion: opts.rootMotion !== false,
    };
    for (const fn of this.entityPoseCallbacks) fn(entityId, pose, normalized);
  }
}

export const mocapHub = new MocapHub();
