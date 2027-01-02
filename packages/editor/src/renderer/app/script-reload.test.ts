import { afterEach, expect, it, vi } from 'vitest';
import type { OpenProject } from '../project/io';
import { assetFs } from '../project/assetFs';
import { ProjectScriptTrust } from '../project/trust';
import * as scriptManager from '../code/script-manager';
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
  store['scriptTrust'] = null;
  store['compiled'] = undefined;
  store['scriptsAllowed'] = false;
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

it('resolves an overtaken load only when the newer one has its scripts compiled', async () => {
  // what the file watcher does: it starts a second load while the first is still reading
  const older = deferred<string>();
  const newer = deferred<string>();
  vi.spyOn(assetFs, 'list').mockResolvedValue([{ name: 'Walk.script.ts', dir: false }]);
  const read = vi.spyOn(assetFs, 'read').mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  getSettings.mockResolvedValue({});
  const recompile = vi.spyOn(store, 'recompileScripts').mockResolvedValue();
  store.set({ project });

  let compiledWhenFirstResolved: number | undefined;
  const oldLoad = store.loadScripts().then(() => void (compiledWhenFirstResolved = recompile.mock.calls.length));
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  const newLoad = store.loadScripts();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  older.resolve('old source');
  await new Promise((done) => setTimeout(done, 20));
  expect(compiledWhenFirstResolved).toBeUndefined();
  newer.resolve('new source');
  await Promise.all([oldLoad, newLoad]);

  expect(compiledWhenFirstResolved).toBe(1);
  expect(store.scriptSource('Walk')).toBe('new source');
});

it('exports only after a script load on its way has finished', async () => {
  const source = deferred<string>();
  vi.spyOn(assetFs, 'list').mockResolvedValue([{ name: 'Walk.script.ts', dir: false }]);
  const read = vi.spyOn(assetFs, 'read').mockReturnValueOnce(source.promise);
  getSettings.mockResolvedValue({});
  const recompile = vi.spyOn(store, 'recompileScripts').mockResolvedValue();
  store.set({ project });

  const load = store.loadScripts();
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  const exporting = store.scriptsForExport();
  await new Promise((done) => setTimeout(done, 20));
  expect(recompile).not.toHaveBeenCalled();
  source.resolve('source');
  await Promise.all([load, exporting]);

  expect(recompile).toHaveBeenCalledTimes(2); // by the load, then by the export
});

it('exports the newer reload when it starts while the older scripts are registering', async () => {
  const oldRegistration = deferred<scriptManager.ReloadResult>();
  const newSource = deferred<string>();
  const newRegistration = deferred<scriptManager.ReloadResult>();
  const result = (js: string): scriptManager.ReloadResult => ({
    bundle: { format: 1, scripts: { Walk: { js, map: '', imports: [] } } },
    problems: [], unplaced: {}, scriptIds: ['script_Walk'],
  });
  vi.spyOn(assetFs, 'list').mockResolvedValue([{ name: 'Walk.script.ts', dir: false }]);
  vi.spyOn(assetFs, 'read').mockResolvedValueOnce('old source').mockReturnValueOnce(newSource.promise);
  getSettings.mockResolvedValue({});
  const register = vi.spyOn(scriptManager, 'reloadScripts')
    .mockReturnValueOnce(oldRegistration.promise).mockReturnValueOnce(newRegistration.promise);
  store['scriptTrust'] = new ProjectScriptTrust(async () => true);
  store.set({ project });

  const oldDone = vi.fn();
  const exportDone = vi.fn();
  const oldLoad = store.loadScripts().then(oldDone);
  await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
  const exporting = store.scriptsForExport();
  void exporting.then(exportDone);
  const newLoad = store.loadScripts();
  oldRegistration.resolve(result('old revision'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(oldDone).not.toHaveBeenCalled();
  expect(exportDone).not.toHaveBeenCalled();

  newSource.resolve('new source');
  await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(2));
  expect(exportDone).not.toHaveBeenCalled();
  newRegistration.resolve(result('new revision'));
  await Promise.all([oldLoad, newLoad]);
  expect((await exporting)?.bundle.scripts.Walk?.js).toBe('new revision');
});

it('exports an edit made while the previous compile was in flight', async () => {
  const Store = store.constructor as new () => typeof store;
  const app = new Store();
  app['scriptTrust'] = new ProjectScriptTrust(async () => true);
  vi.stubGlobal('window', { clearTimeout: vi.fn(), setTimeout: vi.fn() });
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const compiling = new Promise<void>((resolve) => { started = resolve; });
  const reload = vi.spyOn(scriptManager, 'reloadScripts').mockImplementation(async (sources) => {
    const js = sources.get('Spinner')!;
    if (js === 'old') {
      started();
      await first;
    }
    return { bundle: { format: 1, scripts: { Spinner: { js } } }, problems: [], unplaced: {}, scriptIds: ['script_Spinner'] };
  });
  try {
    app.putScript('Spinner', 'old');
    const exported = app.scriptsForExport();
    await compiling;
    app.putScript('Spinner', 'new');
    release();
    expect((await exported)?.bundle.scripts.Spinner?.js).toBe('new');
    expect(reload).toHaveBeenCalledTimes(2);
  } finally {
    reload.mockRestore();
    vi.unstubAllGlobals();
  }
});
