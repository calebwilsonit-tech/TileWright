import { afterEach, expect, it, vi } from 'vitest';
import type { OpenProject } from '../project/io';
import { assetFs } from '../project/assetFs';
import { store } from './store';

type Breakpoints = Record<string, Record<string, number[]>>;
const { getSettings } = vi.hoisted(() => ({ getSettings: vi.fn<() => Promise<{ breakpoints?: Breakpoints }>>() }));
vi.mock(import('../project/api'), async (original) => ({
  ...await original(),
  api: () => ({ settings: { get: getSettings } }) as never,
}));

const initial = store.state;
const project = { dir: '/games/demo', project: { name: 'Demo' } } as OpenProject;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(async () => {
  store.state = initial;
  await store.loadScripts();
  getSettings.mockReset();
  vi.restoreAllMocks();
});

it('discards an older disk snapshot when a newer reload finishes first', async () => {
  const older = deferred<string>();
  const files = [{ name: 'Walk.script.ts', dir: false }];
  vi.spyOn(assetFs, 'list').mockResolvedValue(files);
  const read = vi.spyOn(assetFs, 'read').mockReturnValueOnce(older.promise).mockResolvedValueOnce('new source');
  getSettings.mockResolvedValue({});
  const recompile = vi.spyOn(store, 'recompileScripts').mockResolvedValue();
  store.set({ project });

  const oldLoad = store.loadScripts();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await store.loadScripts();
  older.resolve('old source');
  await oldLoad;

  expect(store.scriptSource('Walk')).toBe('new source');
  expect(recompile).toHaveBeenCalledTimes(1);
});

it('discards pending settings when the same project directory is reopened', async () => {
  const older = deferred<{ breakpoints: Breakpoints }>();
  vi.spyOn(assetFs, 'list').mockResolvedValue([{ name: 'Walk.script.ts', dir: false }]);
  vi.spyOn(assetFs, 'read').mockResolvedValue('old source');
  getSettings.mockReturnValueOnce(older.promise);
  const recompile = vi.spyOn(store, 'recompileScripts').mockResolvedValue();
  store.set({ project });

  const oldLoad = store.loadScripts();
  await vi.waitFor(() => expect(getSettings).toHaveBeenCalledOnce());
  store.set({ project: { ...project }, breakpoints: { Walk: [8] } });
  older.resolve({ breakpoints: { [project.dir]: { Walk: [2] } } });
  await oldLoad;

  expect(store.state.breakpoints).toEqual({ Walk: [8] });
  expect(store.scriptSource('Walk')).toBeUndefined();
  expect(recompile).not.toHaveBeenCalled();
});
