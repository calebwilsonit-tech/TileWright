import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { mode: 'edit', project: { dir: '/a', project: { assistantDeny: ['private/**'] } } };
const loadMocapAssets = vi.fn(async () => undefined);
vi.mock('../app/store', () => ({ store: { state, loadMocapAssets, notify: vi.fn() } }));

const saved = new Map<string, string>();
const assets = {
  plan: vi.fn(async (dir: string, name: string) => ({
    files: [`assets/models/${name}.glb`, `assets/models/${name}.blender.py`].map((p) => ({ path: p, exists: saved.has(`${dir}/${p}`) })),
    others: [],
  })),
  run: vi.fn(async (_dir: string, name: string, _input: unknown, _deny: readonly string[]) => ({ text: 'Made it.', images: [], ...(name === 'run_model_script' ? { backup: 'b1' } : {}) })),
  undo: vi.fn(async (_dir: string, _id: string) => [] as string[]),
  onProgress: () => () => undefined,
  cancel: async () => undefined,
};
const projectFile = vi.fn(async (_request: { root: string; deny: string[]; op: string; relative: string }) => undefined);
vi.mock('../project/api', () => ({ api: () => ({ assets, assistant: { projectFile }, fs: { read: async (f: string) => saved.get(f)!, exists: async (f: string) => saved.has(f) } }) }));

const { prepareAssetAction, runAssetRead } = await import('./asset-tools');
const SCRIPT = Array.from({ length: 40 }, (_, i) => `line_${i}`).join('\n');
const input = { name: 'crate', script: SCRIPT, args: { seed: 5 }, replace: true };

describe('the card for a modelling script', () => {
  beforeEach(() => {
    state.project = { dir: '/a', project: { assistantDeny: ['private/**'] } };
    saved.clear();
    assets.run.mockClear();
    assets.undo.mockClear();
  });

  it('shows the whole script again when it is the one already saved, with its values and what it replaces', async () => {
    saved.set('/a/assets/models/crate.glb', 'glb');
    saved.set('/a/assets/models/crate.blender.py', SCRIPT);
    const card = (await prepareAssetAction('run_model_script', input))!;
    expect(card.script!.source).toBe(SCRIPT);
    expect(card.script!.args).toContain('"seed": 5');
    expect(card.script!.writes).toEqual([
      { path: 'assets/models/crate.glb', note: 'replaces the existing file' },
      { path: 'assets/models/crate.blender.py', note: 'unchanged: the same script is written again' },
    ]);
    expect(card.lines.join(' ')).toContain('same as the one already saved');
  });

  it('refuses at once to write over a model without "replace"', async () => {
    saved.set('/a/assets/models/crate.blender.py', 'x');
    await expect(prepareAssetAction('run_model_script', { name: 'crate', script: 'y' })).rejects.toThrow(/already a model/);
  });

  it('writes nothing into another project than the one it was proposed for', async () => {
    const card = (await prepareAssetAction('run_model_script', input))!;
    state.project = { dir: '/b', project: { assistantDeny: [] } };
    await expect(card.apply()).rejects.toThrow(/another project/);
    expect(assets.run).not.toHaveBeenCalled();
  });

  it('runs, renders and undoes in its own project, also when another is opened meanwhile', async () => {
    const card = (await prepareAssetAction('run_model_script', input))!;
    loadMocapAssets.mockClear();
    assets.run.mockImplementationOnce(async () => {
      state.project = { dir: '/b', project: { assistantDeny: [] } };
      return { text: 'Made it.', images: [], backup: 'b1' };
    });
    await card.apply();
    expect(assets.run.mock.calls.map((c) => c[0])).toEqual(['/a', '/a']);
    expect(loadMocapAssets).not.toHaveBeenCalled();
    expect(await card.undo!()).toBe(false);
    expect(assets.undo).not.toHaveBeenCalled();
    state.project = { dir: '/a', project: { assistantDeny: [] } };
    expect(await card.undo!()).toBe(true);
    expect(assets.undo).toHaveBeenCalledWith('/a', 'b1');
  });

  it('sends what is kept from the assistant with every look', async () => {
    await runAssetRead('check_model', { model: 'a.glb' });
    expect(assets.run.mock.calls[0]![3]).toEqual(['private/**']);
    expect(projectFile).toHaveBeenCalledWith(expect.objectContaining({ root: '/a', deny: ['private/**'], op: 'check', relative: 'a.glb' }));
  });
});

describe('the card for a garment', () => {
  beforeEach(() => {
    state.project = { dir: '/a', project: { assistantDeny: ['private/**'] } };
    assets.run.mockClear();
    loadMocapAssets.mockClear();
  });

  it('says what will be made and for whom, makes it in its own project and looks at the clothes again', async () => {
    const card = (await prepareAssetAction('make_garment', { name: 'tee', kind: 't-shirt', bodies: ['assets/models/a.glb', 'assets/models/b.glb'], colour: '#aa2222', style: 'facet' }))!;
    expect(card.title).toBe('Make the t-shirt "tee"');
    expect(card.lines.join(' ')).toMatch(/tee\.garment\.json.*a\.glb, assets\/models\/b\.glb.*colour #aa2222.*facet/);
    expect(await card.apply()).toBe('Made it.');
    expect(assets.run).toHaveBeenCalledTimes(1);
    expect(loadMocapAssets).toHaveBeenCalledTimes(1);
    state.project = { dir: '/b', project: { assistantDeny: [] } };
    await expect(card.apply()).rejects.toThrow(/another project/);
    expect((await prepareAssetAction('fit_garment', { garment: 'assets/garments/tee.garment.json', bodies: ['assets/models/c.glb'] }))!.title).toContain('tee.garment.json fit assets/models/c.glb');
  });
});
