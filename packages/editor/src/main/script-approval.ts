import { BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { visibleText, type ScriptPlan } from '@tilewright/asset-tools';

/**
 * The trusted question before a modelling script runs: a window of the main process's own, showing the whole script, the values
 * it is given and the files it writes. No script runs in this page and it has no bridge to the app, so what it shows cannot be
 * changed by the window that asked.
 */

export interface ScriptRequest {
  name: string;
  script: string;
  args?: Record<string, unknown>;
  replace?: boolean;
}

const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** For showing: invisible characters written out, then made harmless as HTML. */
const show = (text: string): string => escape(visibleText(text));

export function approvalPage(request: ScriptRequest, root: string, plan: ScriptPlan): string {
  const writes = [
    ...plan.files.map((f) => ({ path: f.path, note: f.same ? 'unchanged: the same script is written again' : f.exists ? (request.replace ? 'REPLACES the existing file' : 'exists: will be refused') : 'new file' })),
    ...plan.others.map((p) => ({ path: p, note: request.replace ? 'REPLACED if the script makes it again' : 'kept as it is' })),
  ];
  const lines = visibleText(request.script).split('\n');
  const args = request.args && Object.keys(request.args).length ? JSON.stringify(request.args, null, 2) : 'none';
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Run a modelling script?</title>
<style>
  html, body { margin: 0; height: 100%; background: #1d1f26; color: #e8e8ee; font: 14px system-ui, sans-serif; }
  body { display: flex; flex-direction: column; box-sizing: border-box; padding: 14px; gap: 8px; }
  h1 { font-size: 17px; margin: 0; }
  h2 { font-size: 12px; margin: 0; color: #a9adba; overflow-wrap: anywhere; }
  p { margin: 0; }
  .warn { color: #ffcf66; }
  .box { border: 1px solid #3a3d46; border-radius: 6px; background: #14151a; overflow: auto; margin: 0; padding: 8px; }
  #writes, #args { flex: 0 1 auto; max-height: 18vh; min-height: 40px; }
  #writes ul { margin: 0; padding-left: 18px; }
  #script { flex: 1 1 0; min-height: 120px; counter-reset: line; }
  pre, code { font: 12px ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  .line { display: block; padding-left: 52px; text-indent: -52px; counter-increment: line; }
  .line::before { content: counter(line); display: inline-block; width: 40px; margin-right: 12px; text-align: right; text-indent: 0; color: #6c707c; user-select: none; }
  footer { display: flex; justify-content: flex-end; gap: 10px; }
  a { padding: 8px 18px; border-radius: 6px; border: 1px solid #4a4e5a; color: #e8e8ee; text-decoration: none; }
  a#run { background: #8a4b12; border-color: #c0701f; }
  a:focus { outline: 2px solid #7aa8ff; }
</style></head><body>
<h1>Run a Python script in Blender to make the model “${show(request.name)}”?</h1>
<p class="warn">It can do anything your user account can. Read all of it first.</p>
<h2>Writes, in ${show(root)}</h2>
<div class="box" id="writes"><ul>${writes.map((w) => `<li><code>${show(w.path)}</code>: ${escape(w.note)}</li>`).join('')}<li>and any <code>${show(request.name)}-…glb</code> the script makes</li></ul></div>
<h2>Values given to it (TW_ARGS)</h2>
<pre class="box" id="args">${show(args)}</pre>
<h2>The whole script: ${lines.length} line${lines.length === 1 ? '' : 's'}</h2>
<pre class="box" id="script" tabindex="0">${lines.map((l) => `<span class="line">${escape(l)}\n</span>`).join('')}</pre>
<footer><a href="#cancel" id="cancel" autofocus>Do not run</a><a href="#run" id="run">Run it</a></footer>
</body></html>`;
}

/** Show the page over the editor and wait. Closing the window, Escape or anything but "Run it" is a no. */
export async function askInWindow(parent: BrowserWindow, html: string, title = 'Run a modelling script?'): Promise<boolean> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-approve-'));
  const file = path.join(dir, 'approve.html');
  await fs.writeFile(file, html);
  const win = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    width: 900,
    height: 720,
    minWidth: 520,
    minHeight: 420,
    title,
    backgroundColor: '#1d1f26',
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.setMenu(null);
  try {
    return await new Promise<boolean>((resolve) => {
      win.on('closed', () => resolve(false));
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.webContents.on('before-input-event', (_e, key) => {
        if (key.key === 'Escape') resolve(false);
      });
      // only the fragment: the rest of the address may come back spelled another way (a drive letter's case, a short name),
      // and this window can show nothing but the page it was given
      win.webContents.on('did-navigate-in-page', (_e, url) => {
        const answer = new URL(url).hash;
        if (answer === '#run') resolve(true);
        else if (answer === '#cancel') resolve(false);
      });
      win.once('ready-to-show', () => win.show());
      win.loadURL(pathToFileURL(file).href).catch(() => resolve(false));
    });
  } finally {
    if (!win.isDestroyed()) win.destroy();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
