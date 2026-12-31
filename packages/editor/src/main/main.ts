import { registerProjectTools } from './project-tools';
import { atomicWrite } from '../mcp/project-files';
import { startEditorMcp } from './mcp';
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PathProblem, resolveInsideAny } from '@tilewright/assistant/src/sandbox';
import { registerAssetTools } from './assets';
import { registerAssistant } from './assistant';
import { registerExport } from './export';
import { registerSamples } from './samples';
import { registerPlugins } from './plugins';
import { registerPreview } from './preview';
import { registerUpdater } from './updater';
import { assertOutsideEngine } from './settings-projects';
import { readContainedThumbnail } from './thumbnail';

const here = path.dirname(fileURLToPath(import.meta.url));

/** End-to-end tests set this so native file dialogs are skipped. */
const TEST_DIR = process.env.TILEWRIGHT_TEST_DIR;

/**
 * Folders the renderer may read and write. A folder becomes allowed only when the user picks it in a
 * dialog (or it is a project they opened or created), so a page can never touch arbitrary files.
 */
const allowedRoots = new Set<string>();

function allow(dir: string): string {
  const resolved = path.resolve(dir);
  allowedRoots.add(resolved);
  return resolved;
}

/** The one gate every file the window asks for goes through (see assistant/src/sandbox.ts: links, streams and device names are refused too). */
function resolveInside(file: string): string {
  try {
    return resolveInsideAny(allowedRoots, file, { fs: fsSync });
  } catch (e) {
    if (e instanceof PathProblem) throw new Error(e.message, { cause: e });
    throw e;
  }
}

/** The personal asset library lives outside any project, next to the settings (tests point it somewhere temporary). */
function libraryDir(): string {
  return process.env.TILEWRIGHT_LIBRARY ?? path.join(app.getPath('userData'), 'library');
}

function userFile(name: string): string {
  return path.join(app.getPath('userData'), name);
}

async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** Which build this is (dist/build-info.json, written by scripts/build-info.mjs): the commit it came from and whether it is a tagged release. */
function readBuildInfo(): { commit: string; release: boolean; builtAt: string } {
  try {
    const raw = JSON.parse(fsSync.readFileSync(path.join(here, '..', 'build-info.json'), 'utf8')) as { commit?: string; release?: boolean; builtAt?: string };
    return { commit: raw.commit ?? '', release: raw.release === true, builtAt: raw.builtAt ?? '' };
  } catch {
    return { commit: '', release: false, builtAt: '' };
  }
}

function registerIpc(): void {
  const activeProjects = new WeakMap<Electron.WebContents, string>();
  registerProjectTools((sender) => activeProjects.get(sender));
  ipcMain.handle('assistant:capture', async (event) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('Only the editor can capture this window.');
    return (await event.sender.capturePage()).toPNG().toString('base64');
  });
  registerExport({ resolveInside, distDir: path.join(here, '..') });
  registerSamples({ resolveInside, distDir: path.join(here, '..') });
  const plugins = registerPlugins({ allow, settings: async () => readJsonFile<Record<string, unknown>>(userFile('settings.json'), {}), storeDir: process.env.TILEWRIGHT_PLUGINS ?? path.join(app.getPath('userData'), 'plugins'), testMode: TEST_DIR !== undefined });
  registerPreview({ resolveInside, distDir: path.join(here, '..'), testMode: TEST_DIR !== undefined });
  registerAssistant({ pluginPermissions: plugins.permissionsOf });
  registerAssetTools({ resolveInside });
  registerUpdater({ testMode: TEST_DIR !== undefined });
  // the library folder may always be used by the editor
  allow(libraryDir());
  const build = readBuildInfo();
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    commit: build.commit,
    release: build.release,
    builtAt: build.builtAt,
    userData: app.getPath('userData'),
    library: libraryDir(),
    testMode: TEST_DIR !== undefined,
    platform: process.platform,
  }));

  ipcMain.handle('dialog:chooseFolder', async (_e, title: string) => {
    if (TEST_DIR) return allow(TEST_DIR);
    const r = await dialog.showOpenDialog({ title, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || r.filePaths.length === 0) return null;
    return allow(r.filePaths[0]!);
  });

  const projectsLocation = async (): Promise<string> => {
    if (TEST_DIR) return TEST_DIR;
    return (await readJsonFile<{ dir?: string }>(userFile('projects-folder.json'), {})).dir
      ?? path.join(app.getPath('documents'), 'TileWright Games');
  };

  ipcMain.handle('projects:folder', projectsLocation);
  ipcMain.handle('projects:choose-folder', async (e) => {
    const parent = BrowserWindow.fromWebContents(e.sender);
    const options = { title: 'Choose your Projects folder', defaultPath: await projectsLocation(), properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
    const choice = TEST_DIR ? { canceled: false, filePaths: [TEST_DIR] }
      : await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
    const folder = choice.filePaths[0];
    if (choice.canceled || !folder) return null;
    const dir = await fs.realpath(folder);
    await assertOutsideEngine(dir);
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(userFile('projects-folder.json'), JSON.stringify({ dir }), 'utf8');
    return dir;
  });

  ipcMain.handle('projects:prepare-folder', async () => {
    const dir = await projectsLocation();
    await assertOutsideEngine(dir);
    await fs.mkdir(dir, { recursive: true });
    return allow(await fs.realpath(dir));
  });
  ipcMain.handle('projects:check-destination', async (_e, dir: string) => {
    const resolved = resolveInside(dir);
    await assertOutsideEngine(resolved);
    const st = await fs.lstat(resolved).catch(() => null);
    if (st?.isSymbolicLink()) throw new Error('That project folder cannot be a symbolic link.');
    allow(resolved);
  });

  ipcMain.handle('project:unsaved', async (e, detail: string) => {
    const parent = BrowserWindow.fromWebContents(e.sender);
    if (!parent) return 'cancel';
    // an automated run has nobody to answer a native box (never true in the installed app)
    if (TEST_DIR && !app.isPackaged) return process.env.TILEWRIGHT_TEST_UNSAVED ?? 'discard';
    const { response } = await dialog.showMessageBox(parent, {
      type: 'warning', title: 'Unsaved changes', message: 'Save your changes before leaving?',
      detail, buttons: ['Save', 'Discard', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
    });
    return (['save', 'discard', 'cancel'] as const)[response] ?? 'cancel';
  });

  ipcMain.handle('project:trust-scripts', async (e, projectDir: string) => {
    const parent = BrowserWindow.fromWebContents(e.sender);
    if (!parent) return false;
    if (TEST_DIR && !app.isPackaged && process.env.TILEWRIGHT_TEST_TRUST !== 'ask') return true;
    const dir = await fs.realpath(resolveInside(projectDir));
    const file = userFile('trusted-projects.json');
    if ((await readJsonFile<string[]>(file, [])).includes(dir)) return true;
    const { response } = await dialog.showMessageBox(parent, {
      type: 'warning', title: 'Trust project scripts?', message: 'This project contains scripts.',
      detail: `Only trust scripts from a source you know. Trusting this folder allows its scripts to run, including future changes.\n\n${dir}`,
      buttons: ['Open with scripts disabled', 'Trust folder and run scripts'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1) return false;
    const trusted = await readJsonFile<string[]>(file, []);
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(file, JSON.stringify([...new Set([...trusted, dir])]), 'utf8');
    return true;
  });

  ipcMain.handle('fs:read', async (_e, file: string) => fs.readFile(resolveInside(file), 'utf8'));
  ipcMain.handle('fs:write', async (_e, file: string, body: string) => atomicWrite(resolveInside(file), body));
  ipcMain.handle('fs:readBinary', async (_e, file: string) => new Uint8Array(await fs.readFile(resolveInside(file))));
  ipcMain.handle('fs:writeBinary', async (_e, file: string, bytes: Uint8Array) => atomicWrite(resolveInside(file), bytes));
  ipcMain.handle('fs:writeBinaryNew', async (_e, file: string, bytes: Uint8Array) => {
    const dest = resolveInside(file);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    try { await fs.writeFile(dest, bytes, { flag: 'wx' }); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
  });

  /**
   * "Import a file": the user picks any file in a native dialog and only its bytes and name come back.
   * (Tests set TILEWRIGHT_TEST_IMPORT to skip the dialog.)
   */
  ipcMain.handle('dialog:importFile', async (_e, title: string, extensions: string[]) => {
    let file: string | undefined = process.env.TILEWRIGHT_TEST_IMPORT;
    if (!file) {
      const r = await dialog.showOpenDialog({ title, properties: ['openFile'], filters: [{ name: 'Files', extensions }] });
      if (r.canceled || r.filePaths.length === 0) return null;
      file = r.filePaths[0]!;
    }
    const stat = await fs.stat(file);
    if (stat.size > 32 * 1024 * 1024) throw new Error('That file is larger than 32 MB, which is too big to import.');
    return { name: path.basename(file), bytes: new Uint8Array(await fs.readFile(file)) };
  });

  /**
   * Download an online 3D model (.glb / .gltf / .vrm) from an HTTPS URL (ReadyPlayerMe, Meshy, Tripo3D, Poly Pizza, GitHub, etc.).
   * Automatically requests ARKit facial morph targets for ReadyPlayerMe URLs so AI face tracking works out of the box!
   */
  ipcMain.handle('models:downloadUrl', async (_e, rawUrl: string) => {
    let url: URL;
    try {
      url = new URL(rawUrl.trim());
    } catch {
      throw new Error('Please enter a valid https:// URL to a .glb, .gltf, .vrm, .fbx, .obj, .stl, or .ply 3D model.');
    }
    const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
      throw new Error('Model URLs must start with https://');
    }
    // Auto-enable 52 ARKit face blendshapes on ReadyPlayerMe avatar URLs!
    if (url.hostname.endsWith('readyplayer.me') && url.pathname.endsWith('.glb') && !url.searchParams.has('morphTargets')) {
      url.searchParams.set('morphTargets', 'ARKit');
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 35_000);
    try {
      const res = await fetch(url, { signal: ctl.signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}). Check that the link is a direct .glb / .vrm download URL.`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength === 0) throw new Error('The downloaded file was empty.');
      if (buf.byteLength > 64 * 1024 * 1024) throw new Error('That 3D model is over 64 MB, which is too large for fast game performance.');
      // Derive clean filename
      let base = path.basename(url.pathname) || 'online-model.glb';
      if (!/\.(glb|gltf|vrm|fbx|obj|stl|ply)$/i.test(base)) base = `${base}.glb`;
      return { name: base, bytes: buf };
    } catch (e) {
      throw new Error(ctl.signal.aborted ? 'Download timed out after 35 seconds.' : e instanceof Error ? e.message : String(e), { cause: e });
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle('shell:openExternal', async (_e, rawUrl: string) => {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:') throw new Error('Only https:// links can be opened.');
    await shell.openExternal(url.toString());
  });

  // Live project file watcher so edits made by Claude / external editors reload automatically in Tilewright 3D!
  let projectWatcher: fsSync.FSWatcher | null = null;
  let projectWatchTimer: NodeJS.Timeout | null = null;
  let projectWatchLastRel = '';

  const stopProjectWatcher = (): void => {
    if (projectWatchTimer) {
      clearTimeout(projectWatchTimer);
      projectWatchTimer = null;
    }
    try {
      projectWatcher?.close();
    } catch {
      /* ignore */
    }
    projectWatcher = null;
  };

  ipcMain.handle('project:watch', (e, dir: string) => {
    stopProjectWatcher();
    const safeDir = resolveInside(dir);
    try {
      projectWatcher = fsSync.watch(safeDir, { recursive: true }, (_eventType, filename) => {
        const rel = filename ? String(filename).replace(/\\/g, '/') : '';
        if (!rel || rel.startsWith('.git/') || rel.startsWith('.tilewright/') || rel.startsWith('saves/') || rel.includes('.autosave') || /(?:^|\/)\.tw-[a-f0-9-]+\.tmp$/.test(rel) || rel.startsWith('node_modules/')) {
          return;
        }
        projectWatchLastRel = rel;
        if (projectWatchTimer) clearTimeout(projectWatchTimer);
        projectWatchTimer = setTimeout(() => {
          projectWatchTimer = null;
          if (!e.sender.isDestroyed()) {
            e.sender.send('project:changed', { dir: safeDir, relPath: projectWatchLastRel });
          }
        }, 260);
      });
    } catch {
      /* recursive fs.watch unsupported on some exotic filesystems */
    }
  });

  ipcMain.handle('project:unwatch', () => {
    stopProjectWatcher();
  });

  /**
   * Talk to an asset hub. The pages of the editor cannot reach the internet themselves (that is on purpose), so every hub request
   * goes through here: only http(s), plain http only for this computer, a size limit and a time limit, and nothing but text comes back.
   */
  ipcMain.handle('hub:request', async (_e, req: { method: string; url: string; token?: string; body?: string }) => {
    const url = new URL(req.url);
    const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('A hub address must start with https:// (http:// is only allowed for a hub on this computer).');
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) throw new Error('Unsupported request.');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20_000);
    try {
      const res = await fetch(url, { method: req.method, headers: { 'Content-Type': 'application/json', ...(req.token ? { Authorization: `Bearer ${req.token}` } : {}) }, body: req.body, signal: ctl.signal, redirect: 'error' });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length > 24 * 1024 * 1024) throw new Error('The hub sent more than 24 MB, which is too much.');
      return { status: res.status, text: new TextDecoder().decode(buf), version: res.headers.get('x-item-version') ?? '' };
    } catch (e) {
      throw new Error(ctl.signal.aborted ? 'The hub did not answer in time.' : `Could not reach the hub: ${(e as Error).message}`, { cause: e });
    } finally {
      clearTimeout(timer);
    }
  });

  /**
   * "Save a file": the user picks where in a native dialog and the text is written there (an asset pack to share).
   * (Tests set TILEWRIGHT_TEST_SAVE to a folder to skip the dialog.)
   */
  ipcMain.handle('dialog:saveFile', async (_e, title: string, suggested: string, text: string) => {
    let target: string | undefined;
    const testDir = process.env.TILEWRIGHT_TEST_SAVE;
    if (testDir) target = path.join(testDir, suggested);
    else {
      const r = await dialog.showSaveDialog({ title, defaultPath: suggested });
      if (r.canceled || !r.filePath) return null;
      target = r.filePath;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, text, 'utf8');
    return target;
  });

  ipcMain.handle('fs:exists', async (_e, file: string) => {
    try {
      await fs.access(resolveInside(file));
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('fs:remove', async (_e, file: string) => {
    await fs.rm(resolveInside(file), { force: true });
  });
  ipcMain.handle('fs:list', async (_e, dir: string) => {
    const where = resolveInside(dir);
    const entries = await fs.readdir(where, { withFileTypes: true });
    return Promise.all(
      entries.map(async (e) => {
        if (e.isDirectory()) return { name: e.name, dir: true };
        const size = await fs.stat(path.join(where, e.name)).then((s) => s.size, () => undefined);
        return size === undefined ? { name: e.name, dir: false } : { name: e.name, dir: false, size };
      }),
    );
  });

  ipcMain.handle('settings:get', async () => readJsonFile<Record<string, unknown>>(userFile('settings.json'), {}));
  ipcMain.handle('settings:set', async (_e, settings: Record<string, unknown>) => {
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(userFile('settings.json'), JSON.stringify(settings, null, 2), 'utf8');
  });

  const readThumbDataUrl = (dir: string): Promise<string | undefined> =>
    readContainedThumbnail(dir, [
      [['.tilewright', 'thumbnail.jpg'], 'image/jpeg'],
      [['.tilewright', 'thumbnail.png'], 'image/png'],
    ]);

  ipcMain.handle('recent:list', async () => {
    const list = await readJsonFile<{ dir: string; name: string; opened: number }[]>(userFile('recent.json'), []);
    const out: { dir: string; name: string; opened: number; thumbnail?: string }[] = [];
    for (const r of list) {
      try {
        await fs.access(path.join(r.dir, 'project.json'));
        const thumbnail = await readThumbDataUrl(r.dir);
        out.push(thumbnail ? { ...r, thumbnail } : r);
      } catch {
        /* folder was moved or deleted: drop it from the list */
      }
    }
    return out;
  });
  ipcMain.handle('recent:add', async (e, dir: string, name: string) => {
    const root = allow(resolveInside(dir));
    activeProjects.set(e.sender, root);
    const list = await readJsonFile<{ dir: string; name: string; opened: number }[]>(userFile('recent.json'), []);
    const next = [{ dir: path.resolve(dir), name, opened: Date.now() }, ...list.filter((r) => path.resolve(r.dir) !== path.resolve(dir))].slice(0, 12);
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(userFile('recent.json'), JSON.stringify(next, null, 2), 'utf8');
  });
  ipcMain.handle('recent:remove', async (_e, dir: string) => {
    const list = await readJsonFile<{ dir: string; name: string; opened: number }[]>(userFile('recent.json'), []);
    await fs.writeFile(userFile('recent.json'), JSON.stringify(list.filter((r) => path.resolve(r.dir) !== path.resolve(dir)), null, 2), 'utf8');
  });
  // Reopening a recent project: allowed only if the folder really is in the saved recent list
  // (it got there because the user chose or created it in an earlier session).
  ipcMain.handle('recent:open-allowed', async (_e, dir: string) => {
    const list = await readJsonFile<{ dir: string }[]>(userFile('recent.json'), []);
    if (!list.some((r) => path.resolve(r.dir) === path.resolve(dir))) {
      throw new Error('That folder is not in your recent projects. Use Open Project to choose it.');
    }
    return allow(dir);
  });
}

let quitting = false;
app.on('before-quit', () => { quitting = true; });

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Tilewright',
    backgroundColor: '#14161b',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  let closeReady = false;
  let closePending = false;
  let closeApproved = false;
  win.webContents.on('ipc-message', (event, channel, approved: unknown) => {
    if (event.senderFrame !== win.webContents.mainFrame) return;
    if (channel === 'editor:close-ready') closeReady = true;
    if (channel !== 'editor:close-response' || !closePending) return;
    closePending = false;
    if (approved !== true) {
      quitting = false;
      return;
    }
    closeApproved = true;
    if (quitting) app.quit();
    else win.close();
  });
  win.webContents.on('render-process-gone', () => {
    closeReady = false;
    closePending = false;
  });
  win.on('close', (event) => {
    if (closeReady && !closeApproved) {
      event.preventDefault();
      if (!closePending) {
        closePending = true;
        win.webContents.send('editor:close-request');
      }
      return;
    }
    for (const w of BrowserWindow.getAllWindows()) if (w !== win) w.close();
  });

  if (process.argv.includes('--enable-mcp') || app.commandLine.hasSwitch('enable-mcp')) {
    void startEditorMcp(win.webContents).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      console.error('Could not start Tilewright MCP:', e);
      if (!win.isDestroyed()) dialog.showErrorBox('Could not start Tilewright MCP', message);
    });
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(here, '..', 'renderer', 'index.html'));
  }
  return win;
}

app.whenReady().then(() => {
  // Allow local webcam access for the built-in AI Face & Body Mocap Studio
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
  });
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
