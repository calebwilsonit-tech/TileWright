import { app, BrowserWindow, ipcMain, type WebContents } from 'electron';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assetToolSpec, planModelScript, restoreBackup, runAssetTool } from '@tilewright/asset-tools';
import { approvalPage, askInWindow, type ScriptRequest } from './script-approval';

/**
 * A modelling script can do anything the person's account can. The window also runs project scripts and plugins, so its word that
 * the person agreed is not enough: the question is asked here, every time, like the one for a plugin running a program.
 */
async function askToRun(sender: WebContents, request: ScriptRequest, root: string, deny: string[]): Promise<boolean> {
  const plan = await planModelScript(request.name, { root, deny }, request.script);
  // an automated run has nobody to answer, unless the test says it will answer the window itself (never true in the installed app)
  if (process.env.TILEWRIGHT_TEST_DIR && !app.isPackaged && process.env.TILEWRIGHT_TEST_PROGRAMS !== 'ask') return process.env.TILEWRIGHT_TEST_PROGRAMS === 'allow';
  const parent = BrowserWindow.fromWebContents(sender);
  if (!parent) return false;
  return askInWindow(parent, approvalPage(request, root, plan));
}

/** The window's own list of files kept from the assistant: it can only take away, never give. */
const denyList = (deny: unknown): string[] => (Array.isArray(deny) ? deny.filter((p): p is string => typeof p === 'string') : []);

/**
 * The tools work in a project's own folder only. The window may also read folders inside one, and the asset library; taken as
 * the project, a folder like that would have no list of its own of what is kept from the assistant.
 */
function projectRoot(dir: string): string {
  if (!existsSync(path.join(dir, 'project.json'))) throw new Error('That folder is not a project, so the 3D model tools do not work in it.');
  return dir;
}

/** The asset tools for the editor's window. Work is kept inside a folder the person opened; Blender is a separate program. */
export function registerAssetTools(opts: { resolveInside: (file: string) => string }): void {
  const running = new Set<AbortController>();
  ipcMain.handle('assets:run', async (e, projectDir: string, name: string, input: unknown, deny?: unknown) => {
    const root = projectRoot(opts.resolveInside(projectDir));
    let checked = input;
    const spec = assetToolSpec(name);
    if (spec?.permission === 'code') {
      // what is shown is what runs: the input is checked once, and the same value is used for both
      const parsed = spec.schema.safeParse(input);
      if (!parsed.success) throw new Error(`The input for ${name} is not valid, so nothing was run.`);
      checked = parsed.data;
      if (!(await askToRun(e.sender, checked as ScriptRequest, root, denyList(deny)))) throw new Error('You said no, so the script was not run.');
    }
    const previewDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-preview-'));
    const stop = new AbortController();
    running.add(stop);
    try {
      const done = await runAssetTool(name, checked, { root, deny: denyList(deny), previewDir, signal: stop.signal, onProgress: (line) => e.sender.send('assets:progress', line) });
      const images = await Promise.all(done.images.map(async (i) => ({ name: i.name, png: new Uint8Array(await fs.readFile(i.path)) })));
      return { text: done.text, images, files: done.files, ...(done.backup ? { backup: done.backup } : {}) };
    } finally {
      running.delete(stop);
      await fs.rm(previewDir, { recursive: true, force: true });
    }
  });
  ipcMain.handle('assets:plan', (_e, projectDir: string, name: string, deny?: unknown) => planModelScript(String(name), { root: projectRoot(opts.resolveInside(projectDir)), deny: denyList(deny) }));
  ipcMain.handle('assets:undo', (_e, projectDir: string, id: string) => restoreBackup(projectRoot(opts.resolveInside(projectDir)), String(id)));
  ipcMain.handle('assets:cancel', () => {
    for (const stop of running) stop.abort();
  });
}
