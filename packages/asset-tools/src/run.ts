import { bounded } from './heavy';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Env } from './install';

/** The environment Blender gets: enough to run and use the graphics card, and none of the person's keys or tokens. */
export function blenderEnv(env: Env, userDir: string): Env {
  const keep = /^(PATH|HOME|USER|USERNAME|USERPROFILE|LOGNAME|LANG|LC_[A-Z_]+|TEMP|TMP|TMPDIR|SystemRoot|SystemDrive|windir|APPDATA|LOCALAPPDATA|ProgramData|PATHEXT|COMSPEC|NUMBER_OF_PROCESSORS|XDG_RUNTIME_DIR|XDG_CACHE_HOME|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|LD_LIBRARY_PATH|CUDA_VISIBLE_DEVICES)$/i;
  const out: Env = {};
  for (const [k, v] of Object.entries(env)) if (keep.test(k)) out[k] = v;
  out.BLENDER_USER_RESOURCES = userDir;
  return out;
}

/** Where the scripts that run inside Blender are: beside this file when bundled, one folder up in the source. */
export async function scriptsDir(env: Env): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const places = [env.TILEWRIGHT_ASSET_SCRIPTS, path.join(here, 'py'), path.join(here, '..', 'py')].filter((p): p is string => !!p);
  for (const p of places) if (await fs.stat(path.join(p, 'tw_common.py')).then(() => true, () => false)) return p;
  throw new Error('The asset tools\' Blender scripts are missing from this build.');
}

export interface BlenderJob {
  /** The script in py/ that does it. */
  kind: 'tw_model' | 'tw_check' | 'tw_render' | 'tw_face' | 'tw_character' | 'tw_drawing' | 'tw_generate' | 'tw_foliage' | 'tw_person' | 'tw_garment' | 'slim_blender';
  job: Record<string, unknown>;
  /** A modelling script, written into the job's folder and named in the job as "script". */
  source?: string;
}

export interface RunOptions {
  executable: string;
  env?: Env;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
}

export interface RunResult {
  /** What the job wrote as its report. */
  report: unknown;
  /** The end of what Blender and the script printed. */
  log: string;
}

/** What each job's script imports, beside the shared file. A modelling script may build with the face recipe too. */
const NEEDS: Partial<Record<BlenderJob['kind'], string[]>> = { tw_generate: ['character', 'face', 'foliage.py'], tw_foliage: ['foliage.py'], tw_person: ['face', 'uvs.py'], tw_garment: ['garment', 'character', 'face'], slim_blender: ['strips.py', 'tresses.py', 'uvs.py', 'uvpack.py'], tw_face: ['face'], tw_drawing: ['face', 'tw_look.py'], tw_render: ['tw_look.py'], tw_model: ['face', 'tw_dirt.py'], tw_character: ['character', 'face'] };

/** Copy a file or a folder out by reading it: a packaged editor's archive can be read, but not copied from. */
export async function copyOut(from: string, to: string): Promise<void> {
  if (!(await fs.stat(from)).isDirectory()) return fs.writeFile(to, await fs.readFile(from));
  await fs.mkdir(to, { recursive: true });
  await Promise.all((await fs.readdir(from)).filter((name) => name !== '__pycache__').map((name) => copyOut(path.join(from, name), path.join(to, name))));
}

const LOG_LIMIT = 16_000;

export function killTree(pid: number): void {
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => undefined);
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

/** Start Blender with no window on one job and wait for it. The script runs in Blender's own process, never in the engine's. */
export async function runBlender(job: BlenderJob, opts: RunOptions): Promise<RunResult> {
  const env = opts.env ?? process.env;
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-blender-'));
  try {
    // copied out, because Blender cannot read files inside the editor's packaged archive
    const from = await scriptsDir(env);
    for (const name of ['tw_common.py', `${job.kind}.py`, ...(NEEDS[job.kind] ?? [])]) await copyOut(path.join(from, name), path.join(work, name));
    const report = path.join(work, 'report.json');
    const data: Record<string, unknown> = { ...job.job, report };
    if (job.source !== undefined) {
      data.script = path.join(work, 'model_script.py');
      await fs.writeFile(data.script as string, job.source);
    }
    const jobFile = path.join(work, 'job.json');
    await fs.writeFile(jobFile, JSON.stringify(data));

    let log = '';
    const code = await new Promise<number>((resolve, reject) => {
      const args = ['--background', '--factory-startup', '--disable-autoexec', '--offline-mode', '--python-exit-code', '1', '--python', path.join(work, `${job.kind}.py`), '--', jobFile];
      const [command, argv] = bounded(opts.executable, args, env);
      const child = spawn(command, argv, { cwd: work, env: blenderEnv(env, path.join(work, 'user')) as NodeJS.ProcessEnv, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const keep = (chunk: Buffer): void => {
        const text = chunk.toString('utf8');
        log = (log + text).slice(-LOG_LIMIT);
        const mark = job.kind === 'slim_blender' ? 'SLIM ' : job.kind === 'tw_garment' ? 'GARMENT ' : null;
        if (mark) for (const line of text.split('\n')) if (line.startsWith(mark)) opts.onProgress?.(line.slice(mark.length, mark.length + 245));
      };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      let why = '';
      const stop = (reason: string): void => {
        why = reason;
        if (child.pid) killTree(child.pid);
      };
      const timer = setTimeout(() => stop(`Blender was stopped after ${Math.round((opts.timeoutMs ?? 0) / 1000) || 900} seconds.`), opts.timeoutMs ?? 900_000);
      const abort = (): void => stop('Stopped.');
      opts.signal?.addEventListener('abort', abort, { once: true });
      if (opts.signal?.aborted) abort();
      child.on('error', reject);
      child.on('close', (c) => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', abort);
        if (why) reject(new Error(`${why}\n${log.slice(-2000)}`));
        else resolve(c ?? 1);
      });
    });
    const text = await fs.readFile(report, 'utf8').catch(() => null);
    if (code !== 0 || text === null) throw new Error(`Blender could not do the job (exit code ${code}).\n${log.slice(-6000)}`);
    return { report: JSON.parse(text) as unknown, log };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
