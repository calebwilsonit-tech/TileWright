import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import manifest from '../py/gen3d/manifest.json' with { type: 'json' };
import { bounded } from './heavy';
import { blenderEnv, copyOut, killTree, scriptsDir } from './run';
import type { ToolkitOptions } from './toolkit';

const GiB = 2 ** 30;
const licenses = ['NOTICE.txt', 'DINOv3-LICENSE.md', 'MIT.txt', 'Apache-2.0.txt', 'GPL-3.0.txt'];
async function version(opts: ToolkitOptions) {
  const dir = path.join(await scriptsDir(opts.env ?? process.env), 'gen3d');
  const hash = createHash('sha256').update(JSON.stringify(manifest));
  for (const file of [...licenses, 'requirements.txt']) hash.update(await fs.readFile(path.join(dir, file)));
  return hash.digest('hex');
}

export interface LocalOptions {
  /** Trusted host hooks. These are never fields in a tool call. */
  ask?: (action: 'install' | 'uninstall', text: string) => Promise<boolean>;
  home?: string;
  hardware?: () => Promise<{ ram: number; gpu: number; disk: number; supported: boolean }>;
  worker?: (args: string[], opts: ToolkitOptions) => Promise<void>;
}

export const localHome = (opts: ToolkitOptions): string => opts.local?.home ?? path.join(os.homedir(), '.local/share/tilewright/tools/local-3d');

export async function hardware(home: string) {
  const linux = process.platform === 'linux' && process.arch === 'x64';
  const supported = linux && !!process.env.XDG_RUNTIME_DIR &&
    !!(await fs.stat(path.join(process.env.XDG_RUNTIME_DIR, 'systemd/private')).catch(() => null)) &&
    !!(await fs.stat('/sys/fs/cgroup/cgroup.controllers').catch(() => null)) &&
    await promisify(execFile)('python3', ['-I', '-c', 'import sys; sys.exit(sys.version_info < (3, 12))'], { timeout: 5000 }).then(() => true, () => false);
  const vram = linux ? await promisify(execFile)('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { timeout: 5000 }).then(({ stdout }) => Number.parseInt(stdout, 10) || 0, () => 0) : 0;
  let dir = home;
  while (!(await fs.stat(dir).catch(() => null)) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const space = await fs.statfs(dir);
  return { ram: os.totalmem() / GiB, gpu: vram / 1024, disk: space.bavail * space.bsize / GiB, supported };
}

export async function localStatus(opts: ToolkitOptions) {
  const home = localHome(opts);
  const hw = await (opts.local?.hardware?.() ?? hardware(home));
  const size = (file: string) => fs.stat(path.join(home, file)).then(s => s.size, () => 0);
  const partial = !!(await size('NOTICE.txt'));
  const sizes = await Promise.all(manifest.map(item => size(item.path)));
  const downloaded = await Promise.all(manifest.map(async (item, i) => Math.min(item.size, sizes[i] || (await size(item.path + '.part')))));
  const installed = (await fs.readFile(path.join(home, 'ready'), 'utf8').catch(() => '')) === await version(opts) &&
    !!(await size('venv/bin/python')) && !!(await size('ComfyUI/main.py')) && (opts.local?.worker || manifest.every((item, i) => sizes[i] === item.size));
  const need = Math.ceil(55 - downloaded.reduce((sum, n) => sum + n, 0) / GiB);
  const issues = [
    !hw.supported && 'Needs Linux x86-64 with systemd, Python 3.12+ and NVIDIA CUDA 13. Windows needs a native worker and memory limiter. Use Code.',
    hw.gpu < 7.8 && 'Needs 8 GiB NVIDIA VRAM.',
    hw.ram < 23 && 'Needs 24 GiB RAM.',
    hw.disk < (installed ? 8 : need) && 'Needs ' + (installed ? 8 : need) + ' GiB free disk.',
  ].filter(Boolean);
  const text = [
    installed ? 'Local 3D installed.' : partial ? 'Local 3D incomplete. Resume installation.' : 'Local 3D not installed. Use Code or install_local_3d.',
    'About 38 GB download • ' + hw.gpu.toFixed(1) + ' GiB VRAM • ' + hw.ram.toFixed(1) + ' GiB RAM • ' + Math.floor(hw.disk) + ' GiB free disk',
    ...issues,
  ].join('\n');
  return { installed: !!installed, partial, ready: !issues.length, text };
}

/** The face, hand and body finders the engine ships for motion capture: in the built editor, or in its source. */
async function finders(scripts: string): Promise<string> {
  for (const place of ['../../player', '../../editor/public', '../../../editor/public']) {
    const dir = path.join(scripts, place, 'mediapipe/models');
    if (await fs.stat(path.join(dir, 'face_landmarker.task')).then(() => true, () => false)) return dir;
  }
  throw new Error('The face finder (mediapipe/models) is missing from this build.');
}

// Strip ANSI escape sequences and leading tqdm progress bars without hiding errors that follow on the same line.
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const TQDM_PREFIX = /^(?:\s*(?:(?!(?:ERROR|CRITICAL|FATAL|Traceback|[\w.]*(?:Error|Exception))\b)[^|\r\n]{0,80}:\s*)?(?:\d{1,3}%\|[\s\u2588\u2589\u258a\u258b\u258c\u258d\u258e\u258f#=-]*\|\s*[\d.]+[a-zA-Z]*\/[\d.?]+[a-zA-Z]*|[\d.]+[a-zA-Z]*it)\s*\[\d+:\d+(?:<[\d:?]+)?(?:,\s*[^\]]*)?\])+/;

export function workerDiagnostics() {
  const limit = 6000;
  const utf8 = new StringDecoder('utf8');
  let pending = '';
  let log = '';
  const keep = (record: string) => {
    const clean = record.replace(ANSI_ESCAPE, '').trimEnd();
    const line = clean.replace(TQDM_PREFIX, '').trimStart();
    if (line && !/^(?:INFO|WARNING)[: ]/.test(line)) {
      log = (log + line + '\n').slice(-limit);
    }
  };
  return {
    write(data: Buffer) {
      // tqdm redraws with carriage returns. Stream chunks can split both the redraws and UTF-8 characters.
      const records = (pending + utf8.write(data)).split(/[\r\n]/);
      pending = (records.pop() ?? '').slice(-limit);
      records.forEach(keep);
    },
    finish() {
      keep(pending + utf8.end());
      return log.trimEnd();
    },
  };
}

/** A clean, temporary directory also works in an Electron archive. Never execute project files. */
export async function worker(args: string[], opts: ToolkitOptions): Promise<void> {
  if (opts.local?.worker) return opts.local.worker(args, opts);
  const home = localHome(opts);
  // Large intermediates belong on the disk we measured. /tmp is often a RAM filesystem.
  const work = await fs.mkdtemp(path.join(home, '.worker-'));
  try {
    const env = opts.env ?? process.env;
    const scripts = await scriptsDir(env);
    await copyOut(path.join(scripts, 'gen3d'), work);
    if (args[0] === 'person.py') {
      for (const part of ['face', 'character']) await copyOut(path.join(scripts, part), path.join(work, part));
      await copyOut(await finders(scripts), path.join(work, 'finders'));
    }
    const python = args[0] === 'install.py' ? 'python3' : path.join(home, 'venv/bin/python');
    const [exe, argv] = bounded(python, ['-E', '-s', '-u', ...args], env, true);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, argv, { cwd: work, env: { ...blenderEnv(env, work), TW_GEN3D: home, TW_FINDERS: path.join(work, 'finders'), TMPDIR: work, XDG_CACHE_HOME: path.join(home, 'cache'), HF_HOME: path.join(work, 'hf'), HF_HUB_OFFLINE: '1' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const diagnostics = workerDiagnostics();
      const abort = () => { if (child.pid) killTree(child.pid); };
      const timer = setTimeout(abort, opts.timeoutMs ?? 12 * 3600_000);
      opts.signal?.addEventListener('abort', abort, { once: true });
      if (opts.signal?.aborted) abort();
      child.stdout.on('data', (data: Buffer) => opts.onProgress?.(data.toString().trim().slice(-500)));
      child.stderr.on('data', (data: Buffer) => {
        diagnostics.write(data);
        if (args[0] === 'install.py' && /Downloading|Installed/.test(data.toString())) opts.onProgress?.(data.toString().trim().slice(-160));
      });
      child.on('error', reject);
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', abort);
        const log = diagnostics.finish();
        if (opts.signal?.aborted) reject(new Error('Cancelled. Partial downloads can be resumed.'));
        else if (signal === 'SIGKILL' || signal === 'SIGTERM') reject(new Error('The local models ran out of memory, so nothing was saved. Close other programs and try again. ' + log));
        else if (code !== 0) reject(new Error('Local worker stopped (' + code + '). Check memory, CUDA and Python 3.12+. ' + log));
        else resolve();
      });
    });
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

export async function manageLocal(action: 'install' | 'uninstall', opts: ToolkitOptions): Promise<string> {
  const home = localHome(opts);
  const status = await localStatus(opts);
  if (action === 'uninstall') {
    if (!status.partial) return 'No managed local installation.';
    if (!(await opts.local?.ask?.(action, 'Remove the managed local models, software and caches? Generated project files are kept.'))) throw new Error('Removal requires confirmation.');
    opts.signal?.throwIfAborted();
    const runtime = (opts.env ?? process.env).XDG_RUNTIME_DIR;
    if (process.platform === 'linux' && !opts.local?.worker) {
      const lock = path.join(runtime || os.homedir(), '.tilewright-3d.lock');
      await promisify(execFile)('flock', ['-n', lock, 'rm', '-rf', '--', home]).catch(() => {
        throw new Error('Could not remove the installation. Stop any 3D worker first.');
      });
    } else await fs.rm(home, { recursive: true, force: true });
    return 'Local 3D uninstalled.';
  }
  if (status.installed) return status.text;
  if (!status.ready) throw new Error(status.text);
  const dir = path.join(await scriptsDir(opts.env ?? process.env), 'gen3d');
  const terms = await Promise.all(licenses.map(file => fs.readFile(path.join(dir, file), 'utf8')));
  if (!(await opts.local?.ask?.(action, terms.join('\n\n')))) throw new Error('The person must accept the licences in the editor or an interactive terminal. No download started.');
  opts.signal?.throwIfAborted();
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  if ((await fs.lstat(home)).isSymbolicLink()) throw new Error('Refusing to install into a symbolic link.');
  await fs.rm(path.join(home, 'ready'), { force: true });
  for (const [i, file] of licenses.entries()) await fs.writeFile(path.join(home, file), terms[i]!);
  await worker(['install.py', home], opts);
  opts.signal?.throwIfAborted();
  await fs.writeFile(path.join(home, 'ready'), await version(opts));
  return 'Local 3D installed.';
}
