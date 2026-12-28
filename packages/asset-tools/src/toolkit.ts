import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { blenderStatus, installBlender, type Env, type InstallOptions } from './install';
import { resolveIn } from './paths';
import { runBlender, type BlenderJob, type RunResult } from './run';
import { assetToolSpec } from './specs';
import { formatReport, type ModelReport } from './report';

/**
 * The one place the asset tools do their work, whoever asks: the editor's assistant or the command line. Asking the person for
 * permission is the caller's job (see `permission` in specs.ts); nothing here runs unless a caller says so.
 */

export interface ToolkitOptions {
  /** The folder the tools work in (a project). Nothing outside it is read or written. */
  root: string;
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

async function existingModel(opts: ToolkitOptions, file: unknown): Promise<string> {
  const full = await resolveIn(opts.root, String(file));
  if (!/\.(glb|gltf)$/i.test(full)) throw new Error('Give a .glb or .gltf file.');
  if (!(await fs.stat(full).then((s) => s.isFile(), () => false))) throw new Error(`There is no file "${String(file)}".`);
  return full;
}

async function runModelScript(input: { name: string; script: string; args?: Record<string, unknown>; maxTriangles?: number; replace?: boolean }, opts: ToolkitOptions): Promise<AssetResult> {
  const dir = opts.modelsDir ?? 'assets/models';
  const glb = await resolveIn(opts.root, path.join(dir, `${input.name}.glb`));
  const script = await resolveIn(opts.root, path.join(dir, `${input.name}.blender.py`));
  if (!input.replace && (await fs.stat(glb).then(() => true, () => false))) throw new Error(`There is already a model called "${input.name}". Say "replace" to make it again.`);
  await fs.mkdir(path.dirname(glb), { recursive: true });
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-model-'));
  try {
    const made = path.join(out, `${input.name}.glb`);
    const run = await blender({ kind: 'tw_model', source: input.script, job: { glb: made, outDir: out, args: input.args ?? {}, maxTriangles: input.maxTriangles } }, opts);
    // lighter versions and the like: whatever else the script wrote as "<name>-something.glb" is kept beside the model
    const extra = new RegExp(`^${input.name}-[A-Za-z0-9_-]{1,40}\\.glb$`);
    const extras: { from: string; to: string }[] = [];
    for (const file of (await fs.readdir(out)).filter((f) => extra.test(f)).sort().slice(0, 8)) {
      const to = await resolveIn(opts.root, path.join(dir, file));
      if (!input.replace && (await fs.stat(to).then(() => true, () => false))) throw new Error(`There is already a file "${file}". Say "replace" to make it again.`);
      extras.push({ from: path.join(out, file), to });
    }
    await fs.copyFile(made, glb);
    for (const e of extras) await fs.copyFile(e.from, e.to);
    await fs.writeFile(script, input.script);
    const report = run.report as ModelReport;
    const printed = run.log.split('\n').filter((l) => l.startsWith('TW:')).join('\n');
    const beside = extras.map((e) => relative(opts.root, e.to));
    const also = beside.length ? `Also kept: ${beside.join(', ')}.` : '';
    return result([`Made ${relative(opts.root, glb)} (its script is ${relative(opts.root, script)}).`, also, formatReport(report), printed].filter(Boolean).join('\n'), {
      files: [relative(opts.root, glb), relative(opts.root, script), ...beside],
      report,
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
      const angles = (value.angles as string[] | undefined) ?? ['front-left', 'left', 'rear-left', 'front'];
      const run = await blender({ kind: 'tw_render', job: { model, outDir, angles, width: value.width ?? 1280, height: value.height ?? 800, clay: value.clay === true, backfaces: value.backfaces === true, closeup: value.closeup } }, opts);
      const { device } = run.report as { device: string };
      const images = angles.map((a) => ({ name: a, path: path.join(outDir, `${a}.png`) }));
      return result(`Rendered ${String(value.model)} on the ${device} from: ${angles.join(', ')}.`, { images });
    }
    default:
      throw new Error(`The tool "${name}" has no implementation.`);
  }
}
