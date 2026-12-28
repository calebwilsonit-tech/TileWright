import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assetToolSpec, runAssetTool } from '@tilewright/asset-tools';

/** How much of a script the box shows. The assistant's card shows the whole of it; this is the backstop for any other caller. */
const SHOWN_LINES = 30;

/**
 * A modelling script can do anything the person's account can. The window also runs project scripts and plugins, so its word that
 * the person agreed is not enough: the question is asked here, every time, like the one for a plugin running a program.
 */
async function askToRun(sender: WebContents, input: unknown): Promise<boolean> {
  // an automated run has nobody to answer a native box (never true in the installed app)
  if (process.env.TILEWRIGHT_TEST_DIR && !app.isPackaged) return process.env.TILEWRIGHT_TEST_PROGRAMS === 'allow';
  const parent = BrowserWindow.fromWebContents(sender);
  if (!parent) return false;
  const { name, script } = (input ?? {}) as { name?: unknown; script?: unknown };
  const lines = String(script ?? '').split('\n');
  const more = lines.length > SHOWN_LINES ? `\n... and ${lines.length - SHOWN_LINES} more lines` : '';
  const { response } = await dialog.showMessageBox(parent, {
    type: 'warning',
    title: 'Run a modelling script?',
    message: `Run a Python script in Blender to make the model "${String(name ?? '').slice(0, 60)}"?`,
    detail: `It can do anything your user account can.\n\n${lines.slice(0, SHOWN_LINES).map((l) => l.slice(0, 120)).join('\n')}${more}`,
    buttons: ['Do not run', 'Run it'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}

/** The asset tools for the editor's window. Work is kept inside a folder the person opened; Blender is a separate program. */
export function registerAssetTools(opts: { resolveInside: (file: string) => string }): void {
  const running = new Set<AbortController>();
  ipcMain.handle('assets:run', async (e, projectDir: string, name: string, input: unknown) => {
    const root = opts.resolveInside(projectDir);
    if (assetToolSpec(name)?.permission === 'code' && !(await askToRun(e.sender, input))) throw new Error('You said no, so the script was not run.');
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
