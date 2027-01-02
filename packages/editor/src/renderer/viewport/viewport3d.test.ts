import { afterEach, expect, it, vi } from 'vitest';
import { store } from '../app/store';
import * as playState from './controller';
import { whileDrawingHeld } from './drawing-hold';
import { Viewport3DController } from './viewport3d';

const initial = store.state;
afterEach(() => { store.state = initial; });

function viewport(windActive = false) {
  const render = vi.fn();
  const encode = vi.fn(() => 'data:image/png;base64,rendered-frame');
  const syncWorld = vi.fn<(_world: unknown, dt: number) => void>();
  const ready = vi.fn(() => true);
  const controller: Viewport3DController = Object.assign(Object.create(Viewport3DController.prototype), {
    renderer3d: {
      windActive,
      canvas: { getClientRects: () => [{}], toDataURL: encode },
      renderer: { getContext: () => ({ isContextLost: () => false }) },
      render,
      syncWorld,
      setSelection: vi.fn(),
      resetScene: vi.fn(),
      applyEnvironment: vi.fn(),
    },
    renderDirty: true,
    pacer: { ready, poll: vi.fn(), drawn: vi.fn(), frameMs: 0 },
    orbit: { update() {} },
    gizmo: { detach: vi.fn() },
    gizmoHelper: { visible: false },
    doc: {},
    editWorld: {},
    flyKeys: new Set(),
    liveEditMocapIds: new Set(),
    pendingEditSeconds: 0,
  });
  store.set({ renderMode: '3d', workspace: 'world', mode: 'edit' });
  return { controller, render, encode, syncWorld, ready };
}

it.each([false, true])('passes elapsed animation time through skipped draws (wind %s)', (wind) => {
  const { controller, syncWorld, ready } = viewport(wind);
  ready.mockReturnValueOnce(false).mockReturnValueOnce(false);
  controller['frame'](0.12);
  controller['frame'](0.48);
  expect(syncWorld).not.toHaveBeenCalled();
  controller['frame'](0.8);
  expect(syncWorld).toHaveBeenCalledOnce();
  expect(syncWorld.mock.lastCall?.[1]).toBeCloseTo(1.4);
});

it('draws an explicit screenshot during export before encoding the canvas', async () => {
  const { controller, render, encode } = viewport();
  await whileDrawingHeld(async () => {
    expect(controller['frame'](0.016)).toBe(false);
    expect(render).not.toHaveBeenCalled();
    expect(controller.screenshot()).toBe('rendered-frame');
    expect(render).toHaveBeenCalledOnce();
    expect(render.mock.invocationCallOrder[0]).toBeLessThan(encode.mock.invocationCallOrder[0]!);
  });
});

it('does not encode the canvas if the viewport cannot draw', () => {
  const { controller, encode } = viewport();
  store.set({ renderMode: '2d' });
  expect(controller.screenshot()).toBeNull();
  expect(encode).not.toHaveBeenCalled();
});

it('accumulates skipped Play time for the pending scene and drops it when another scene loads', () => {
  const { controller, syncWorld, ready } = viewport();
  const play = { sim: { world: {} }, runner: { paused: false }, session: { sceneVersion: 1 } };
  const running = vi.spyOn(playState, 'getPlay').mockReturnValue(play as unknown as playState.PlayState);
  try {
    store.set({ mode: 'play' });
    ready.mockReturnValueOnce(false);
    expect(controller['frame'](0.5)).toBe(false);
    play.session.sceneVersion++;
    ready.mockReturnValueOnce(false).mockReturnValueOnce(false);
    expect(controller['frame'](0.1)).toBe(false);
    expect(controller['frame'](0.2)).toBe(false);
    expect(controller['frame'](0.3)).toBe(true);
    expect(syncWorld).toHaveBeenCalledOnce();
    expect(syncWorld.mock.lastCall?.[1]).toBeCloseTo(0.6);
    expect(controller['frame'](0.4)).toBe(true);
    expect(syncWorld.mock.lastCall?.[1]).toBeCloseTo(0.4);
  } finally {
    running.mockRestore();
  }
});
