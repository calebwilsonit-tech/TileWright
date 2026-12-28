import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { commitFiles, type Write } from './commit';
import { allowedPath, checkReferences, projectDeny } from './guard';
import { blenderStatus, installBlender, type Env, type InstallOptions } from './install';
import { runBlender, type BlenderJob, type RunResult } from './run';
import { DEFAULT_ANGLES, assetToolSpec } from './specs';
import { formatReport, type ModelReport } from './report';

/**
 * The one place the asset tools do their work, whoever asks: the editor's assistant or the command line. Asking the person for
 * permission is the caller's job (see `permission` in specs.ts); nothing here runs unless a caller says so.
 */

export interface ToolkitOptions {
  /** The folder the tools work in (a project). Nothing outside it is read or written. */
  root: string;
  /** Files kept from AIs, beside what project.json says (the editor's unsaved settings, say). */
  deny?: readonly string[];
  /** Where models go, inside the root. */
  modelsDir?: string;
  /** Where preview pictures go. Default: a new temporary folder. */
  previewDir?: string;
  env?: Env;
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
  timeoutMs?: number;
  /** Tests give their own. */
  run?: (job: BlenderJob, executable: string) => Promise<RunResult>;
  install?: InstallOptions;
}

export interface AssetResult {
  /** For a person or a model to read. */
  text: string;
  /** Pictures that were rendered. */
  images: { name: string; path: string }[];
  /** Files written, as paths inside the root. */
  files: string[];
  report?: ModelReport;
  /** Undoes the files a model script wrote (`restoreBackup`). */
  backup?: string;
}

const result = (text: string, more: Partial<AssetResult> = {}): AssetResult => ({ text, images: [], files: [], ...more });

const relative = (root: string, file: string): string => path.relative(root, file).split(path.sep).join('/');

async function executable(opts: ToolkitOptions): Promise<string> {
  const status = await blenderStatus(opts.env);
  if (!status.installed || !status.executable) {
    throw new Error(status.custom ? 'TILEWRIGHT_BLENDER points at a file that is not there.' : 'Blender is not installed yet. Install it first (the install_blender tool, or "tilewright-assets install").');
  }
  return status.executable;
}

async function blender(job: BlenderJob, opts: ToolkitOptions): Promise<RunResult> {
  if (opts.run) return opts.run(job, 'blender');
  return runBlender(job, { executable: await executable(opts), env: opts.env, signal: opts.signal, timeoutMs: opts.timeoutMs });
}

const denied = async (opts: ToolkitOptions): Promise<string[]> => [...(opts.deny ?? []), ...(await projectDeny(opts.root))];

const exists = (file: string): Promise<boolean> => fs.lstat(file).then(() => true, () => false);

async function existingModel(opts: ToolkitOptions, file: unknown): Promise<string> {
  const deny = await denied(opts);
  const full = await allowedPath(opts.root, String(file), deny);
  if (!/\.(glb|gltf)$/i.test(full)) throw new Error('Give a .glb or .gltf file.');
  if (!(await fs.stat(full).then((s) => s.isFile(), () => false))) throw new Error(`There is no file "${String(file)}".`);
  await checkReferences(opts.root, full, deny);
  return full;
}

export interface ScriptPlan {
  /** The model and its script: always written. */
  files: { path: string; exists: boolean; /** The script already saved is this one. */ same?: boolean }[];
  /** Lighter versions already there, which the script may write again ("<name>-something.glb"). */
  others: string[];
}

const extraFile = (name: string): RegExp => new RegExp(`^${name}-[A-Za-z0-9_-]{1,40}\\.glb$`);

/**
 * What running a modelling script would write, for showing to the person before they agree, and checked the same way when it
 * runs. Throws when a destination is outside the project or kept from AIs.
 */
export async function planModelScript(name: string, opts: ToolkitOptions, source?: string): Promise<ScriptPlan> {
  const dir = opts.modelsDir ?? 'assets/models';
  const deny = await denied(opts);
  const files = [];
  for (const file of [`${name}.glb`, `${name}.blender.py`]) {
    const rel = path.join(dir, file);
    const full = await allowedPath(opts.root, rel, deny);
    const same = source !== undefined && file.endsWith('.blender.py') && (await fs.readFile(full, 'utf8').catch(() => null)) === source;
    files.push({ path: rel.split(path.sep).join('/'), exists: await exists(full), ...(same ? { same } : {}) });
  }
  const extra = extraFile(name);
  const there = await fs.readdir(path.join(opts.root, dir)).catch(() => []);
  return { files, others: there.filter((f) => extra.test(f)).sort().map((f) => path.join(dir, f).split(path.sep).join('/')) };
}

/**
 * Python believes a "coding:" comment in the first two lines, so with another encoding what runs is not what was shown.
 * Model scripts are written and read as UTF-8 only.
 */
function refuseOtherEncodings(script: string): void {
  for (const line of script.split(/\r\n?|\n/).slice(0, 2)) {
    const coding = /^[ \t\f]*#.*?coding[:=][ \t]*([-_.a-zA-Z0-9]+)/.exec(line)?.[1];
    if (coding && !/^utf-?8$/i.test(coding)) throw new Error(`The script declares the encoding "${coding}". Only UTF-8 scripts can be run, so that what you read is what runs.`);
  }
}

async function runModelScript(input: { name: string; script: string; args?: Record<string, unknown>; maxTriangles?: number; replace?: boolean }, opts: ToolkitOptions): Promise<AssetResult> {
  const dir = opts.modelsDir ?? 'assets/models';
  // files come back as they really lie, so their names are told from where the project really is
  const root = await fs.realpath(path.resolve(opts.root));
  refuseOtherEncodings(input.script);
  const plan = await planModelScript(input.name, opts, input.script);
  const deny = await denied(opts);
  const glb = await allowedPath(opts.root, path.join(dir, `${input.name}.glb`), deny);
  const script = await allowedPath(opts.root, path.join(dir, `${input.name}.blender.py`), deny);
  // a script that is already the one being run (written in the models folder, say) loses nothing by being written again
  const taken = plan.files.filter((f) => f.exists && !f.same).map((f) => f.path);
  if (!input.replace && taken.length) throw new Error(`There is already a model called "${input.name}" (${taken.join(', ')}). Say "replace" to make it again.`);
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-model-'));
  try {
    const made = path.join(out, `${input.name}.glb`);
    const run = await blender({ kind: 'tw_model', source: input.script, job: { glb: made, outDir: out, args: input.args ?? {}, maxTriangles: input.maxTriangles } }, opts);
    // lighter versions and the like: whatever else the script wrote as "<name>-something.glb" is kept beside the model
    const extra = extraFile(input.name);
    const writes: Write[] = [{ to: glb, from: made }, { to: script, text: input.script }];
    const beside: string[] = [];
    for (const file of (await fs.readdir(out)).filter((f) => extra.test(f)).sort().slice(0, 8)) {
      const to = await allowedPath(opts.root, path.join(dir, file), deny);
      if (!input.replace && (await exists(to))) throw new Error(`There is already a file "${file}". Say "replace" to make it again.`);
      writes.push({ to, from: path.join(out, file) });
      beside.push(relative(root, to));
    }
    const committed = await commitFiles(opts.root, writes, input.name);
    const report = run.report as ModelReport;
    const printed = run.log.split('\n').filter((l) => l.startsWith('TW:')).join('\n');
    const also = beside.length ? `Also kept: ${beside.join(', ')}.` : '';
    const kept = committed.replaced.length ? `The files it replaced are kept in .tilewright/asset-backups/${committed.id}.` : '';
    return result([`Made ${relative(root, glb)} (its script is ${relative(root, script)}).`, also, kept, formatReport(report), printed].filter(Boolean).join('\n'), {
      files: [relative(root, glb), relative(root, script), ...beside],
      report,
      backup: committed.id,
    });
  } finally {
    await fs.rm(out, { recursive: true, force: true });
  }
}

/** Run one tool. The input is checked against the tool's schema first. */
export async function runAssetTool(name: string, input: unknown, opts: ToolkitOptions): Promise<AssetResult> {
  const spec = assetToolSpec(name);
  if (!spec) throw new Error(`There is no asset tool called "${name}".`);
  const parsed = spec.schema.safeParse(input ?? {});
  if (!parsed.success) throw new Error(`The input for ${name} is not valid:\n${z.prettifyError(parsed.error)}`);
  const value = parsed.data as Record<string, unknown>;
  switch (name) {
    case 'blender_status': {
      const s = await blenderStatus(opts.env);
      return result(s.installed ? `Blender ${s.version} is installed: ${s.executable}` : `Blender ${s.version} is not installed. It would go in ${s.home}.`);
    }
    case 'install_blender': {
      const exe = await installBlender({ ...opts.install, env: opts.env, signal: opts.signal, onProgress: opts.onProgress });
      return result(`Blender is installed: ${exe}`);
    }
    case 'run_model_script':
      return runModelScript(value as Parameters<typeof runModelScript>[0], opts);
    case 'check_model': {
      const model = await existingModel(opts, value.model);
      const run = await blender({ kind: 'tw_check', job: { model, maxTriangles: value.maxTriangles } }, opts);
      const report = run.report as ModelReport;
      return result(formatReport(report), { report });
    }
    case 'render_model': {
      const model = await existingModel(opts, value.model);
      const outDir = opts.previewDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'tw-preview-')));
      await fs.mkdir(outDir, { recursive: true });
      const angles = (value.angles as string[] | undefined) ?? [...DEFAULT_ANGLES];
      const run = await blender({ kind: 'tw_render', job: { model, outDir, angles, width: value.width ?? 1280, height: value.height ?? 800, clay: value.clay === true, backfaces: value.backfaces === true, closeup: value.closeup } }, opts);
      const { device } = run.report as { device: string };
      const images = angles.map((a) => ({ name: a, path: path.join(outDir, `${a}.png`) }));
      return result(`Rendered ${String(value.model)} on the ${device} from: ${angles.join(', ')}.`, { images });
    }
    default:
      throw new Error(`The tool "${name}" has no implementation.`);
  }
}
