import { app, ipcMain } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';
import { webFileIndex, type ExportJob, type ExportResult } from '@tilewright/exporter';

const run = promisify(execFile);

/** Dropped into every folder an export makes, so a later export may replace it (and never replaces anything else). */
const MARKER = '.tilewright-export';

interface Deps {
  /** Throws unless the path is inside a folder the user chose. */
  resolveInside(file: string): string;
  /** Folder of the built editor files (`dist`), where the game shell and player were built. */
  distDir: string;
}

/** Copy a folder with readdir and copyFile: unlike fs.cp these also work inside the editor's own app.asar. */
async function copyTree(from: string, to: string): Promise<void> {
  await fs.mkdir(to, { recursive: true });
  for (const e of await fs.readdir(from, { withFileTypes: true })) {
    if (e.isDirectory()) await copyTree(path.join(from, e.name), path.join(to, e.name));
    else await fs.copyFile(path.join(from, e.name), path.join(to, e.name));
  }
}

/**
 * The player page and what it loads. The motion-capture files (tens of MB) go only into a game that uses the webcam,
 * and never the second build of their engine, which nothing loads.
 */
export async function copyPlayer(from: string, to: string, mocap: boolean): Promise<void> {
  await fs.mkdir(to, { recursive: true });
  for (const e of await fs.readdir(from, { withFileTypes: true })) {
    if (e.name === 'mediapipe' && !mocap) continue;
    if (/^vision_wasm_module_internal\./.test(e.name)) continue;
    if (e.isDirectory()) await copyPlayer(path.join(from, e.name), path.join(to, e.name), mocap);
    else await fs.copyFile(path.join(from, e.name), path.join(to, e.name));
  }
}

const deflate = promisify(deflateRaw);

/**
 * Write `folder` as a zip file, without needing a `zip` program on the computer. Names are below `prefix`; Unix
 * permissions are kept, so a game's program can still be run after unpacking.
 */
export async function writeZip(zipPath: string, folder: string, prefix = '', skip: ReadonlySet<string> = new Set()): Promise<void> {
  const out = await fs.open(zipPath, 'w');
  const central: Buffer[] = [];
  let offset = 0;
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const tooBig = (): never => {
    throw new Error('The game is too big for a zip file (4 GB or 65,535 files at most).');
  };
  const add = async (name: string, data: Buffer, mode: number): Promise<void> => {
    const packed = data.length > 0 ? await deflate(data) : data;
    const stored = packed.length >= data.length;
    const body = stored ? data : packed;
    if (offset + 30 + Buffer.byteLength(name) + body.length >= 0xffffffff || data.length >= 0xffffffff || central.length >= 0xfffe) tooBig();
    const file = Buffer.from(name, 'utf8');
    // the fields the local header and the central directory share: version, flags (UTF-8 names), method, time, date, crc, sizes, name length
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x800, 2);
    common.writeUInt16LE(stored ? 0 : 8, 4);
    common.writeUInt16LE(time, 6);
    common.writeUInt16LE(date, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(body.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(file.length, 22);
    const local = Buffer.alloc(4);
    local.writeUInt32LE(0x04034b50, 0);
    const head = Buffer.concat([local, common, file]);
    await out.write(head);
    await out.write(body);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x031e, 4); // made on Unix, so the permissions below are read
    common.copy(entry, 6);
    entry.writeUInt32LE((mode << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([entry, file]));
    offset += head.length + body.length;
  };
  const walk = async (rel: string): Promise<void> => {
    const entries = await fs.readdir(path.join(folder, rel), { withFileTypes: true });
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = rel === '' ? e.name : `${rel}/${e.name}`;
      const full = path.join(folder, child);
      if (skip.has(child)) continue;
      if (e.isDirectory()) await walk(child);
      else if (e.isSymbolicLink()) await add(prefix + child, Buffer.from(await fs.readlink(full), 'utf8'), 0o120777);
      else await add(prefix + child, await fs.readFile(full), (await fs.stat(full)).mode);
    }
  };
  try {
    await walk('');
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    await out.write(Buffer.concat([directory, end]));
  } finally {
    await out.close();
  }
}

/** A single file or folder name: no separators, no characters Windows forbids, no control characters. */
const isSafeFileName = (name: string): boolean => name !== '' && ![...name].some((c) => c.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(c));

const isSafeRelative = (rel: string): boolean => rel !== '' && !path.isAbsolute(rel) && !rel.split(/[\\/]/).some((p) => p === '..' || p === '');

/**
 * Making a game: copy the Electron runtime this editor itself runs on (so nothing needs downloading and no editor
 * code comes along), put the game shell, the player page and the project's files beside it, rename the program, zip it.
 */
export function registerExport(deps: Deps): void {
  ipcMain.handle('export:info', async () => {
    const runtimeDir = path.dirname(process.execPath);
    const hasResources = await fs
      .access(path.join(runtimeDir, 'resources'))
      .then(() => true)
      .catch(() => false);
    const hasPlayer = await fs
      .access(path.join(deps.distDir, 'player', 'index.html'))
      .then(() => true)
      .catch(() => false);
    const hasWeb = await fs
      .access(path.join(deps.distDir, 'player', 'web.html'))
      .then(() => true)
      .catch(() => false);
    return { platform: process.platform, canExport: (process.platform === 'win32' || process.platform === 'linux') && hasResources && hasPlayer, canExportWeb: hasWeb, version: app.getVersion() };
  });

  ipcMain.handle('export:build', async (e, job: ExportJob): Promise<ExportResult> => {
    const say = (text: string): void => {
      if (!e.sender.isDestroyed()) e.sender.send('export:progress', text);
    };
    const web = job.platform === 'web';
    if (!web && job.platform !== process.platform) throw new Error('A game can only be exported for the kind of computer this editor is running on (Windows games are made on Windows, Linux games on Linux).');
    if (!web && process.platform !== 'win32' && process.platform !== 'linux') throw new Error('Exporting from macOS is not supported yet.');

    const projectDir = deps.resolveInside(job.projectDir);
    const outRoot = deps.resolveInside(job.outRoot);
    if (!isSafeFileName(job.folderName) || !isSafeFileName(job.exeName)) throw new Error('The game name has letters that cannot be used in a file name.');
    for (const f of [...job.files, ...(job.icon ? [job.icon] : [])]) if (!isSafeRelative(f)) throw new Error(`The project file "${f}" has a path that cannot be exported.`);
    for (const g of job.generated) if (!isSafeRelative(g.path)) throw new Error('A generated file has an unsafe path.');

    const target = path.join(outRoot, job.folderName);
    const intoProject = path.relative(projectDir, target);
    if (intoProject === '' || (!intoProject.startsWith('..') && !path.isAbsolute(intoProject))) throw new Error('Choose a folder outside the project to put the game in.');
    const exists = await fs.stat(target).then(() => true).catch(() => false);
    if (exists) {
      const ours = await fs.stat(path.join(target, MARKER)).then(() => true).catch(() => false);
      if (!ours) throw new Error(`There is already a folder called "${job.folderName}" in that place that was not made by an export, so it was left alone. Choose another place, or rename the game.`);
      say('Replacing the previous export...');
      await fs.rm(target, { recursive: true, force: true });
    }

    // the project's own files, into a data folder
    const copyData = async (dataDir: string): Promise<void> => {
      say(`Copying ${job.files.length} game files...`);
      const copyOne = async (rel: string): Promise<void> => {
        const from = deps.resolveInside(path.join(projectDir, ...rel.split(/[\\/]/)));
        const to = path.join(dataDir, ...rel.split(/[\\/]/));
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(from, to);
      };
      for (const rel of job.files) await copyOne(rel);
      if (job.icon && !job.files.includes(job.icon)) await copyOne(job.icon);
      for (const g of job.generated) {
        const to = path.join(dataDir, ...g.path.split(/[\\/]/));
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.writeFile(to, g.text, 'utf8');
      }
    };

    if (web) {
      // ---- a game for web browsers: the player page as index.html, its scripts, the data and a list of the data's files ----
      await fs.mkdir(target, { recursive: true });
      await fs.writeFile(path.join(target, MARKER), `${job.gameName} ${job.version}\n`, 'utf8');
      if (job.credits) await fs.writeFile(path.join(target, 'CREDITS.txt'), job.credits, 'utf8');
      say('Adding the game page...');
      await copyTree(path.join(deps.distDir, 'player', 'assets'), path.join(target, 'assets'));
      if (job.mocap) await copyPlayer(path.join(deps.distDir, 'player', 'mediapipe'), path.join(target, 'mediapipe'), true);
      await fs.copyFile(path.join(deps.distDir, 'player', 'web.html'), path.join(target, 'index.html'));
      const dataDir = path.join(target, 'data');
      await copyData(dataDir);
      const shipped = [...job.files, ...(job.icon && !job.files.includes(job.icon) ? [job.icon] : []), ...job.generated.map((g) => g.path)];
      await fs.writeFile(path.join(dataDir, 'files.json'), webFileIndex(shipped), 'utf8');
      // the zip holds the folder's contents, index.html at its top, the way itch.io and most game sites want it
      say('Making the zip file...');
      const zipPath = `${target}.zip`;
      let zip: string | null = zipPath;
      let zipProblem: string | undefined;
      try {
        await fs.rm(zipPath, { force: true });
        if (process.platform === 'win32') await run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zipPath, '-C', target, '.'], { timeout: 10 * 60_000, windowsHide: true });
        else await writeZip(zipPath, target, '', new Set([MARKER]));
      } catch (err) {
        zip = null;
        zipProblem = `The game was made, but the zip file could not be: ${err instanceof Error ? err.message : String(err)}`;
      }
      say('Done.');
      return { folder: target, exe: path.join(target, 'index.html'), zip, ...(zipProblem ? { zipProblem } : {}), files: job.files.length };
    }

    // ---- the runtime ----
    const runtimeDir = path.dirname(process.execPath);
    const runtimeExe = path.basename(process.execPath);
    say('Copying the game runtime...');
    const skipAtTop = new Set([runtimeExe.toLowerCase()]);
    await fs.cp(runtimeDir, target, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(runtimeDir, src).replace(/\\/g, '/');
        if (rel === '') return true;
        if (skipAtTop.has(rel.toLowerCase())) return false; // copied below under the game's name
        if (/^uninstall/i.test(rel) || /\.(pdb|log)$/i.test(rel)) return false;
        if (rel === 'resources/app' || rel === 'resources/app.asar' || rel === 'resources/app.asar.unpacked' || rel === 'resources/default_app.asar') return false; // the editor's own code
        return true;
      },
    });
    await fs.copyFile(process.execPath, path.join(target, job.exeName));
    if (process.platform === 'linux') await fs.chmod(path.join(target, job.exeName), 0o755);
    await fs.writeFile(path.join(target, MARKER), `${job.gameName} ${job.version}\n`, 'utf8');
    if (job.credits) await fs.writeFile(path.join(target, 'CREDITS.txt'), job.credits, 'utf8');

    // ---- the game shell and player page ----
    say('Adding the game shell...');
    const appDir = path.join(target, 'resources', 'app');
    await fs.mkdir(appDir, { recursive: true });
    await fs.writeFile(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: job.folderName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game', productName: job.gameName, version: job.version, main: 'game-main.mjs', type: 'module' }, null, 2),
      'utf8',
    );
    await fs.copyFile(path.join(deps.distDir, 'game', 'game-main.mjs'), path.join(appDir, 'game-main.mjs'));
    await fs.copyFile(path.join(deps.distDir, 'game', 'game-preload.cjs'), path.join(appDir, 'game-preload.cjs'));
    await copyPlayer(path.join(deps.distDir, 'player'), path.join(appDir, 'player'), job.mocap === true);
    // optional Steamworks runtime so exported games support Steam online play alongside LAN
    for (const cand of [
      path.join((process as unknown as { resourcesPath?: string }).resourcesPath ?? '', 'steamworks.js'),
      path.join(deps.distDir, '..', '..', '..', 'node_modules', 'steamworks.js'),
    ]) {
      if (cand && (await fs.access(cand).then(() => true, () => false))) {
        await copyTree(cand, path.join(appDir, 'node_modules', 'steamworks.js'));
        break;
      }
    }

    // ---- the project's own files ----
    await copyData(path.join(appDir, 'data'));

    // ---- a zip beside it ----
    say('Making the zip file...');
    const zipPath = `${target}.zip`;
    let zip: string | null = zipPath;
    let zipProblem: string | undefined;
    try {
      await fs.rm(zipPath, { force: true });
      // the Windows tar (bsdtar) writes zip files; a GNU tar earlier in PATH (from Git, say) cannot, so name it in full
      if (process.platform === 'win32') await run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zipPath, '-C', outRoot, job.folderName], { timeout: 10 * 60_000, windowsHide: true });
      else await writeZip(zipPath, target, `${job.folderName}/`);
    } catch (err) {
      zip = null;
      zipProblem = `The game was made, but the zip file could not be: ${err instanceof Error ? err.message : String(err)}`;
    }
    say('Done.');
    return { folder: target, exe: path.join(target, job.exeName), zip, ...(zipProblem ? { zipProblem } : {}), files: job.files.length };
  });
}
