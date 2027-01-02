import { describe, expect, it, vi } from 'vitest';
import { FramePacer, restAfter } from './frame-pacer';
import { drawingTime, whileDrawingHeld } from './drawing-hold';

/** A graphics card whose drawing is done when the test says so. */
function card() {
  const state = { done: true, live: 0 };
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 1, SYNC_STATUS: 2, UNSIGNALED: 3,
    fenceSync: () => { state.live++; return {} as WebGLSync; },
    deleteSync: () => { state.live--; },
    getSyncParameter: () => (state.done ? 4 : 3),
    flush: () => undefined,
  };
  return { state, pacer: new FramePacer(() => gl as unknown as WebGL2RenderingContext) };
}

/** Draws whenever allowed, on a display that asks every 16 ms, with frames that take `costMs`. */
function run(costMs: number, reason: 'ambient' | 'changed' | 'moving', totalMs: number): number {
  const { state, pacer } = card();
  let frames = 0;
  let started = 0;
  for (let now = 0; now < totalMs; now += 16) {
    state.done = now - started >= costMs;
    pacer.poll(now);
    if (!pacer.ready(reason, now)) continue;
    pacer.drawn(now);
    started = now;
    frames++;
  }
  expect(state.live).toBeLessThanOrEqual(1);
  return frames;
}

describe('frame pacer', () => {
  it('leaves a fast graphics card drawing every display frame', () => {
    for (const reason of ['ambient', 'changed', 'moving'] as const) expect(run(8, reason, 1600)).toBe(100);
  });

  it('rests after slow frames, longest when only the scene itself moves', () => {
    const ambient = run(800, 'ambient', 32_000);
    const changed = run(800, 'changed', 32_000);
    const moving = run(800, 'moving', 32_000);
    expect(ambient).toBeLessThanOrEqual(12);
    expect(changed).toBeGreaterThan(ambient);
    expect(moving).toBeGreaterThan(changed);
    // busy for at most about a third of the time
    expect(ambient * 800 / 32_000).toBeLessThan(0.3);
  });

  it('never starts a frame while the last is still being drawn', () => {
    const { state, pacer } = card();
    pacer.drawn(0);
    state.done = false;
    for (const now of [16, 1000, 9000]) {
      pacer.poll(now);
      expect(pacer.ready('moving', now)).toBe(false);
    }
    // a drawing that is never reported done is given up on
    pacer.poll(10_100);
    expect(pacer.ready('moving', 10_100)).toBe(true);
  });

  it('does not slow down for one slow frame', () => {
    const { pacer } = card();
    pacer.drawn(0);
    pacer.poll(16);
    pacer.drawn(16);
    pacer.poll(2016);
    expect(pacer.ready('ambient', 2016)).toBe(true);
  });

  it('bounds the rest', () => {
    expect(restAfter('ambient', 60_000)).toBe(5000);
    expect(restAfter('moving', 60_000)).toBe(0);
    expect(restAfter('ambient', 40)).toBe(0);
    expect(restAfter('ambient', 60)).toBe(40);
  });
});

it('measures a pending frame across an export without counting the hold', async () => {
  const now = vi.spyOn(performance, 'now');
  const { pacer, state } = card();
  try {
    now.mockReturnValue(84);
    pacer.drawn(drawingTime());
    now.mockReturnValue(116);
    pacer.poll(drawingTime());
    pacer.drawn(drawingTime());
    state.done = false;
    now.mockReturnValue(124);
    await whileDrawingHeld(async () => {
      const stoppedAt = drawingTime();
      now.mockReturnValue(30_124);
      await whileDrawingHeld(async () => {
        now.mockReturnValue(60_124);
        expect(drawingTime()).toBe(stoppedAt);
      });
      expect(drawingTime()).toBe(stoppedAt);
    });
    pacer.poll(drawingTime());
    expect(pacer.ready('ambient', drawingTime())).toBe(false);
    state.done = true;
    now.mockReturnValue(60_132);
    pacer.poll(drawingTime());
    expect(pacer.frameMs).toBe(16);
    expect(pacer.ready('ambient', drawingTime())).toBe(true);
  } finally {
    now.mockRestore();
  }
});
