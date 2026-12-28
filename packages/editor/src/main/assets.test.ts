import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const box = vi.fn<(parent: unknown, options: { detail: string }) => Promise<{ response: number }>>();
const run = vi.fn(async () => ({ text: 'done', images: [], files: [] }));

vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: { fromWebContents: () => ({}) },
  dialog: { showMessageBox: box },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn) },
}));
vi.mock('@tilewright/asset-tools', () => ({
  runAssetTool: run,
  assetToolSpec: (name: string) => ({ permission: name === 'run_model_script' ? 'code' : 'read' }),
}));

const { registerAssetTools } = await import('./assets');
registerAssetTools({ resolveInside: (file) => file });
const call = (name: string, input: unknown): Promise<unknown> => handlers.get('assets:run')!({ sender: {} }, '/project', name, input);
const script = { name: 'crate', script: Array.from({ length: 40 }, (_, i) => `line${i}`).join('\n') };

describe('the window asking for a model script to run', () => {
  beforeEach(() => {
    box.mockReset();
    run.mockClear();
  });

  it('is not believed on its own: the person is asked here, and a no runs nothing', async () => {
    box.mockResolvedValue({ response: 0 });
    await expect(call('run_model_script', script)).rejects.toThrow(/not run/);
    expect(box.mock.calls[0]![1].detail).toContain('line29');
    expect(box.mock.calls[0]![1].detail).toContain('10 more lines');
    expect(run).not.toHaveBeenCalled();
  });

  it('runs after a yes, asking every time', async () => {
    box.mockResolvedValue({ response: 1 });
    await call('run_model_script', script);
    await call('run_model_script', script);
    expect(box).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not ask just to look', async () => {
    await call('render_model', { model: 'a.glb' });
    expect(box).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
