import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const ask = vi.fn<(parent: unknown, html: string) => Promise<boolean>>();
const run = vi.fn<(name: string, input: unknown, opts: { deny: string[] }) => Promise<{ text: string; images: never[]; files: string[] }>>(async () => ({ text: 'done', images: [], files: [] }));

vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: { fromWebContents: () => ({}) },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn) },
}));
vi.mock('@tilewright/asset-tools', async (original) => ({ ...(await original<typeof import('@tilewright/asset-tools')>()), runAssetTool: run }));
vi.mock('./script-approval', async (original) => ({ ...(await original<typeof import('./script-approval')>()), askInWindow: ask }));

const { registerAssetTools } = await import('./assets');
registerAssetTools({ resolveInside: (file) => file });

let project: string;
beforeAll(async () => {
  project = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-assets-ipc-'));
  await fs.writeFile(path.join(project, 'project.json'), '{}');
  await fs.mkdir(path.join(project, 'private'));
});
afterAll(async () => {
  await fs.rm(project, { recursive: true, force: true });
});
const call = (name: string, input: unknown, deny?: string[]): Promise<unknown> => handlers.get('assets:run')!({ sender: {} }, project, name, input, deny);
const script = { name: 'crate', script: Array.from({ length: 40 }, (_, i) => `line${i}`).join('\n'), args: { seed: 3 } };

describe('the main process asking for a model script to run', () => {
  beforeEach(() => {
    ask.mockReset();
    run.mockClear();
  });

  it('is not believed on its own: the person is asked here, shown everything, and a no runs nothing', async () => {
    ask.mockResolvedValue(false);
    await expect(call('run_model_script', script)).rejects.toThrow(/not run/);
    const page = ask.mock.calls[0]![1];
    expect(page).toContain('line39');
    expect(page).toContain('&#34;seed&#34;: 3');
    expect(page).toContain('assets/models/crate.glb');
    expect(run).not.toHaveBeenCalled();
  });

  it('runs what it showed after a yes, asking every time', async () => {
    ask.mockResolvedValue(true);
    await call('run_model_script', script);
    await call('run_model_script', script);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0]![1]).toEqual(script);
  });

  it('asks nothing about what it would refuse anyway', async () => {
    await expect(call('run_model_script', { name: 'CON', script: 'x' })).rejects.toThrow(/not valid/);
    await expect(call('run_model_script', script, ['assets/**'])).rejects.toThrow(/kept from/);
    expect(ask).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('works in a project folder only, not in a folder inside one', async () => {
    const inside = path.join(project, 'private');
    for (const [channel, rest] of [['assets:run', ['check_model', { model: 'm.glb' }]], ['assets:plan', ['crate']], ['assets:undo', ['id']]] as const) {
      await expect(async () => handlers.get(channel)!({ sender: {} }, inside, ...rest), channel).rejects.toThrow(/not a project/);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('does not ask just to look, and passes on what is kept from the assistant', async () => {
    await call('render_model', { model: 'a.glb' }, ['private/**']);
    expect(ask).not.toHaveBeenCalled();
    expect(run.mock.calls[0]![2].deny).toEqual(['private/**']);
  });
});
