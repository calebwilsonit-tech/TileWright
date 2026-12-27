import { ipcMain } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAssetTool } from '@tilewright/asset-tools';

/**
 * The asset tools for the editor's window. The window asks the person first (the assistant's cards); this end keeps the work
 * inside a folder the person opened and runs Blender as a separate program.
 */
export function registerAssetTools(opts: { resolveInside: (file: string) => string }): void {
  const running = new Set<AbortController>();
  ipcMain.handle('assets:run', async (e, projectDir: string, name: string, input: unknown) => {
    const root = opts.resolveInside(projectDir);
    const previewDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-preview-'));
    const stop = new AbortController();
    running.add(stop);
    try {
      const done = await runAssetTool(name, input, { root, previewDir, signal: stop.signal, onProgress: (line) => e.sender.send('assets:progress', line) });
      const images = await Promise.all(done.images.map(async (i) => ({ name: i.name, png: new Uint8Array(await fs.readFile(i.path)) })));
      return { text: done.text, images, files: done.files };
    } finally {
      running.delete(stop);
      await fs.rm(previewDir, { recursive: true, force: true });
    }
  });
  ipcMain.handle('assets:cancel', () => {
    for (const stop of running) stop.abort();
  });
}
