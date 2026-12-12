import type { HumanoidPoseData } from '../render3d/humanoid-rig';
import { MocapClipPlayer } from './player';
import { MocapTracker, type TrackerStatus } from './tracker';
import type { MocapClip, MocapFrame, MocapGestureName } from './types';

/**
 * Runtime Mocap Hub shared between the Mocap Studio, Editor Viewport, Play Session,
 * Behaviors, Event Sheets, Logic Graphs, and TypeScript Scripts.
 */
export class MocapHub {
  readonly tracker = new MocapTracker();
  private readonly clips = new Map<string, MocapClip>();
  private readonly players = new Map<number, { clipName: string; player: MocapClipPlayer }>();
  private readonly entityPoseCallbacks = new Set<(entityId: number, pose: HumanoidPoseData, opts: { body: boolean; face: boolean; rootMotion: boolean }) => void>();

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

  /** Start playing a saved mocap clip on a specific entity id. */
  playClipOnEntity(entityId: number, clipName: string, opts?: { loop?: boolean; speed?: number }): boolean {
    const clip = this.clips.get(clipName);
    if (!clip) return false;
    const player = new MocapClipPlayer(clip, opts?.loop ?? clip.loop);
    if (opts?.speed !== undefined) player.speed = opts.speed;
    this.players.set(entityId, { clipName, player });
    return true;
  }

  stopClipOnEntity(entityId: number): void {
    this.players.delete(entityId);
  }

  clearPlayers(): void {
    this.players.clear();
  }

  /** Step a clip player for an entity, returning the interpolated pose if playing. */
  stepEntityClip(entityId: number, dt: number): HumanoidPoseData | null {
    const entry = this.players.get(entityId);
    if (!entry) return null;
    return entry.player.step(dt);
  }

  /** Subscribe Renderer3D instances to receive poses pushed from behaviors/scripts. */
  onEntityPose(fn: (entityId: number, pose: HumanoidPoseData, opts: { body: boolean; face: boolean; rootMotion: boolean }) => void): () => void {
    this.entityPoseCallbacks.add(fn);
    return () => this.entityPoseCallbacks.delete(fn);
  }

  /** Push a retargeted pose to any attached 3D renderer for `entityId`. */
  pushEntityPose(entityId: number, pose: HumanoidPoseData, opts: { body?: boolean; face?: boolean; rootMotion?: boolean } = {}): void {
    const normalized = {
      body: opts.body !== false,
      face: opts.face !== false,
      rootMotion: opts.rootMotion !== false,
    };
    for (const fn of this.entityPoseCallbacks) fn(entityId, pose, normalized);
  }
}

export const mocapHub = new MocapHub();
