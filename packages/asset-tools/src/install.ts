import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { BLENDER_ARCHIVES, BLENDER_SOURCES, BLENDER_VERSION, releaseFolder, type BlenderArchive } from './release';

const run = promisify(execFile);

export interface Env {
  [key: string]: string | undefined;
}

/** The folder managed Blender installs live in: the user's app data, never inside the engine or a project. */
export function blenderHome(env: Env = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  if (env.TILEWRIGHT_BLENDER_DIR) return path.resolve(env.TILEWRIGHT_BLENDER_DIR);
  if (platform === 'win32') return path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'TileWright', 'tools', 'blender');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'tilewright', 'tools', 'blender');
}

function archiveFor(platform: NodeJS.Platform, arch: string): BlenderArchive {
  if ((platform === 'linux' || platform === 'win32') && arch === 'x64') return BLENDER_ARCHIVES[platform];
  throw new Error(`The managed Blender is only available for 64-bit Intel/AMD Linux and Windows. On ${platform} ${arch}, set TILEWRIGHT_BLENDER to a Blender you installed.`);
}

export interface BlenderStatus {
  installed: boolean;
  version: string;
  /** The Blender that would be run. */
  executable: string | null;
  /** Where the managed one is (or would be) installed. */
  home: string;
  /** True when TILEWRIGHT_BLENDER points at a Blender the person chose. */
  custom: boolean;
}

export async function blenderStatus(env: Env = process.env, platform: NodeJS.Platform = process.platform, arch = process.arch): Promise<BlenderStatus> {
  const home = blenderHome(env, platform);
  const exists = async (f: string): Promise<boolean> => fs.stat(f).then((s) => s.isFile(), () => false);
  if (env.TILEWRIGHT_BLENDER) {
    const ok = await exists(env.TILEWRIGHT_BLENDER);
    return { installed: ok, version: 'your own', executable: ok ? env.TILEWRIGHT_BLENDER : null, home, custom: true };
  }
  const supported = (platform === 'linux' || platform === 'win32') && arch === 'x64';
  const exe = supported ? path.join(home, BLENDER_VERSION, archiveFor(platform, arch).executable) : null;
  const ok = exe !== null && (await exists(exe));
  return { installed: ok, version: BLENDER_VERSION, executable: ok ? exe : null, home, custom: false };
}

export interface InstallOptions {
  env?: Env;
  platform?: NodeJS.Platform;
  arch?: string;
  onProgress?: (line: string) => void;
  signal?: AbortSignal;
  /** Tests give their own. */
  fetch?: typeof fetch;
  sources?: readonly string[];
  archive?: BlenderArchive;
  unpack?: (file: string, into: string) => Promise<void>;
}

const IDLE_MS = 60_000;

/** Download one address to a file and return its SHA-256. A server that stops sending for a minute is given up on. */
async function download(url: string, file: string, opts: InstallOptions): Promise<string> {
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, stop.signal]) : stop.signal;
  let idle = setTimeout(() => stop.abort(new Error('the server stopped sending')), IDLE_MS);
  try {
    const res = await (opts.fetch ?? fetch)(url, { signal, headers: { 'user-agent': 'TileWright-asset-tools' } });
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    const total = Number(res.headers.get('content-length') ?? 0);
    const hash = createHash('sha256');
    let got = 0;
    let shown = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        clearTimeout(idle);
        idle = setTimeout(() => stop.abort(new Error('the server stopped sending')), IDLE_MS);
        hash.update(chunk);
        got += chunk.length;
        const percent = total ? Math.floor((got / total) * 100) : 0;
        if (percent >= shown + 5) {
          shown = percent;
          opts.onProgress?.(`Downloading Blender: ${percent}% of ${Math.round(total / 1e6)} MB`);
        }
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), meter, createWriteStream(file));
    return hash.digest('hex');
  } finally {
    clearTimeout(idle);
  }
}

/** Unpack with the system's tar (GNU tar on Linux; Windows ships bsdtar, which also reads zip). */
async function unpackWithTar(file: string, into: string): Promise<void> {
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  await run(tar, ['-xf', file, '-C', into], { maxBuffer: 1 << 20 });
}

/**
 * Put the pinned Blender in the user's app data: download, check the hash, unpack beside the final place and move it there in one
 * step, so a stopped install leaves nothing that looks installed. Returns the program's path.
 */
export async function installBlender(opts: InstallOptions = {}): Promise<string> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const archive = opts.archive ?? archiveFor(platform, opts.arch ?? process.arch);
  const home = blenderHome(env, platform);
  const target = path.join(home, BLENDER_VERSION);
  const exe = path.join(target, archive.executable);
  if (await fs.stat(exe).then((s) => s.isFile(), () => false)) return exe;

  await fs.mkdir(home, { recursive: true });
  const work = await fs.mkdtemp(path.join(home, '.install-'));
  try {
    const file = path.join(work, archive.file);
    const failures: string[] = [];
    let ok = false;
    for (const base of opts.sources ?? BLENDER_SOURCES) {
      const url = `${base}/${releaseFolder()}/${archive.file}`;
      const host = new URL(url).host;
      try {
        opts.onProgress?.(`Downloading Blender ${BLENDER_VERSION} from ${host}`);
        const sha = await download(url, file, opts);
        if (sha !== archive.sha256) {
          failures.push(`${host}: the file's checksum is wrong, so it was thrown away`);
          continue;
        }
        ok = true;
        break;
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        failures.push(`${host}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!ok) throw new Error(`Blender could not be downloaded.\n${failures.join('\n')}`);
    opts.onProgress?.('Checksum correct. Unpacking');
    const unpacked = path.join(work, 'unpacked');
    await fs.mkdir(unpacked);
    await (opts.unpack ?? unpackWithTar)(file, unpacked);
    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(unpacked, target);
    opts.onProgress?.(`Blender ${BLENDER_VERSION} is installed in ${target}`);
    return exe;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
