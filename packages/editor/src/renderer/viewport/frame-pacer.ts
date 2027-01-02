/**
 * How often the editor's 3D view may draw. With a graphics card a frame is done long before the next one is asked for,
 * and nothing here slows anything. Drawing in software, a frame can take a good part of a second, and starting the next
 * one the moment it is done leaves no time for the rest of the editor: clicks, typing and an outside AI's requests wait
 * behind it. So no frame is started while the last one is still being drawn, and slow frames are followed by a rest.
 * Timestamps come from the drawing clock, which excludes time spent holding the viewport for export.
 */

/** Why a frame is wanted: the person is moving something, the scene or the view changed, or only its own movement goes on. */
export type FrameReason = 'moving' | 'changed' | 'ambient';

const SLOW_MS = 50;
const MAX_REST_MS = 5000;
/** A fence that has not signalled by now is not going to (the view was hidden, or the context lost). */
const GIVE_UP_MS = 10_000;

/** The idle time owed after a frame that took `costMs`, before another is started for this reason. */
export function restAfter(reason: FrameReason, costMs: number): number {
  if (reason === 'moving') return 0;
  // grows from nothing at the limit, so a card just under it and one just over it behave alike
  const over = Math.max(0, costMs - SLOW_MS);
  return Math.min(MAX_REST_MS, reason === 'changed' ? over : over * 4);
}

type Gpu = Pick<WebGL2RenderingContext, 'fenceSync' | 'getSyncParameter' | 'deleteSync' | 'flush' | 'SYNC_GPU_COMMANDS_COMPLETE' | 'SYNC_STATUS' | 'UNSIGNALED'>;

export class FramePacer {
  private fence: WebGLSync | null = null;
  private startedAt = 0;
  private doneAt = -Infinity;
  // the last two: one slow frame alone (shaders being compiled) does not slow the view down
  private costs: [number, number] = [0, 0];

  constructor(private readonly gpu: () => Gpu) {}

  /** Call on every display frame, so a finished drawing is noticed when it finishes. */
  poll(now: number): void {
    if (!this.fence) return;
    const gl = this.gpu();
    if (gl.getSyncParameter(this.fence, gl.SYNC_STATUS) === gl.UNSIGNALED && now - this.startedAt < GIVE_UP_MS) return;
    gl.deleteSync(this.fence);
    this.fence = null;
    this.doneAt = now;
    this.costs = [this.costs[1], now - this.startedAt];
  }

  /** What a frame costs here: the quicker of the last two. */
  get frameMs(): number {
    return Math.min(...this.costs);
  }

  ready(reason: FrameReason, now: number): boolean {
    return !this.fence && now - this.doneAt >= restAfter(reason, this.frameMs);
  }

  /** A frame has just been handed to the graphics card. */
  drawn(startedAt: number): void {
    const gl = this.gpu();
    if (this.fence) gl.deleteSync(this.fence);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this.startedAt = startedAt;
  }
}
