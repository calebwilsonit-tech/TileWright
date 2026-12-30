import { generate } from './generation';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { characterTool } from './character-tools';
import { garmentTool, type GarmentHelp } from './garment-tools';
import { blenderStatus, installBlender, type Env, type InstallOptions } from './install';
import { localStatus, manageLocal, type LocalOptions } from './local';
import { runBlender, scriptsDir, type BlenderJob, type RunResult } from './run';
import { CHARACTER_SLIDERS, DEFAULT_ANGLES, assetToolSpec, renderNames } from './specs';
import { faceFields, readRecipe, recipeFile, sheetFields, type RecipeField } from './recipe';
import { commitFiles, type Write } from './commit';
import { allowedPath, checkReferences, projectDeny } from './guard';
import { projectRelative } from './paths';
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
  local?: LocalOptions;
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

export const result = (text: string, more: Partial<AssetResult> = {}): AssetResult => ({ text, images: [], files: [], ...more });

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
  return runBlender(job, { executable: await executable(opts), env: opts.env, signal: opts.signal, timeoutMs: opts.timeoutMs, onProgress: opts.onProgress });
}

const denied = async (opts: ToolkitOptions): Promise<string[]> => [...(opts.deny ?? []), ...(await projectDeny(opts.root))];

const projectPath = async (opts: ToolkitOptions, file: string) => allowedPath(opts.root, file, await denied(opts));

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

type Json = Record<string, unknown>;

const isFile = (file: string): Promise<boolean> => fs.stat(file).then((s) => s.isFile(), () => false);
const readJson = async (file: string): Promise<Json> => JSON.parse(await fs.readFile(file, 'utf8')) as Json;

interface RecipeModel {
  name: string;
  maxTriangles?: number;
  replace?: boolean;
}

/** What a model was made from by this tool, by the recipe beside it; null when there is none. */
async function madeFrom(file: string, tool: string): Promise<Json | null> {
  const recipe = (await isFile(file)) ? readRecipe(await fs.readFile(file, 'utf8')) : null;
  if (recipe?.tool !== tool) return null;
  const { name: _, ...input } = recipe.input;
  return input;
}

/** Build with the engine's own recipe and keep what it was made from beside the model. Only data goes in, so unlike a script there is nothing to ask about. */
async function fromRecipe(input: RecipeModel, tool: 'make_face' | 'make_character', prepare: (before: Json | null) => Promise<{ job: Json; keep: Json; fields: RecipeField[] }>, opts: ToolkitOptions): Promise<AssetResult> {
  const { name, maxTriangles, replace } = input;
  const dir = opts.modelsDir ?? 'assets/models';
  const glb = await projectPath(opts, path.join(dir, `${name}.glb`));
  const beside = await projectPath(opts, path.join(dir, `${name}.recipe.json`));
  if (!replace && (await isFile(glb))) throw new Error(`There is already a model called "${name}". Say "replace" to make it again.`);
  const { job, keep, fields } = await prepare(await madeFrom(beside, tool));
  await fs.mkdir(path.dirname(glb), { recursive: true });
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-face-'));
  try {
    const made = path.join(out, `${name}.glb`);
    const run = await blender({ kind: 'tw_face', job: { glb: made, outDir: out, maxTriangles, ...job } }, opts);
    await fs.copyFile(made, glb);
    await fs.writeFile(beside, `${JSON.stringify({ tool, input: { name, ...keep }, fields }, null, 2)}\n`);
    const report = run.report as ModelReport;
    const files = await Promise.all([projectRelative(opts.root, glb), projectRelative(opts.root, beside)]);
    return result([`Made ${files[0]} (what it was made from is ${files[1]}).`, formatReport(report)].join('\n'), { files, report });
  } finally {
    await fs.rm(out, { recursive: true, force: true });
  }
}

async function makeFace({ name, maxTriangles, replace, ...recipe }: RecipeModel & { kind?: string }, opts: ToolkitOptions): Promise<AssetResult> {
  const { kind, ...rest } = recipe;
  return fromRecipe({ name, maxTriangles, replace }, 'make_face', async () => ({ fields: faceFields(kind), job: { args: { ...rest, ...(kind ? { style: kind } : {}) } }, keep: recipe }), opts);
}

const STYLES_DIR = 'assets/styles';
const STYLE_FILE = /^(.+)\.style\.json$/;

/** The styles the project has saved, by name. */
async function projectStyles(opts: ToolkitOptions): Promise<Record<string, Json>> {
  const dir = await projectPath(opts, STYLES_DIR);
  const out: Record<string, Json> = {};
  for (const file of (await fs.readdir(dir).catch(() => [] as string[])).sort()) {
    const name = STYLE_FILE.exec(file)?.[1];
    if (!name) continue;
    out[name] = await readJson(await projectPath(opts, path.join(STYLES_DIR, file))).catch(() => {
      throw new Error(`${STYLES_DIR}/${file} is not readable JSON.`);
    });
  }
  return out;
}

async function existingDrawing(opts: ToolkitOptions, file: unknown): Promise<string> {
  const full = await projectPath(opts, String(file));
  if (!/\.(png|jpe?g|webp|bmp|tiff?)$/i.test(full)) throw new Error('Give a PNG, JPEG, WebP, BMP or TIFF picture.');
  if (!(await isFile(full))) throw new Error(`There is no file "${String(file)}".`);
  return full;
}

interface CharacterInput extends RecipeModel {
  sheet?: Json;
  style?: string | Json;
  adjust?: Record<string, number>;
  drawing?: string;
  colours?: number;
  textureSize?: number;
}

/** A character from a sheet. Made again, it keeps whatever was left out, so that one slider or one corrected outline is all a call needs. */
async function makeCharacter({ name, maxTriangles, replace, ...given }: CharacterInput, opts: ToolkitOptions): Promise<AssetResult> {
  return fromRecipe({ name, maxTriangles, replace }, 'make_character', async (before) => {
    const keep = { ...before, ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) } as Omit<CharacterInput, 'name'>;
    if (!keep.sheet) throw new Error('Give a sheet: character_guide says how to write one.');
    const adjust = Object.fromEntries(Object.entries({ ...(before?.adjust as Record<string, number> | undefined), ...given.adjust }).filter(([k, v]) => v !== CHARACTER_SLIDERS[k]?.default));
    if (Object.keys(adjust).length) keep.adjust = adjust;
    else delete keep.adjust;
    const { sheet, style, textureSize, drawing, colours } = keep;
    const saved = await projectStyles(opts);
    const styles = [...Object.keys(await jsonFolder(path.join(await scriptsDir(opts.env ?? process.env), 'face', 'drawn', 'styles'))), ...Object.keys(saved)];
    return { keep: keep as Json, fields: sheetFields(keep as Json, [...new Set(styles)]), job: { args: { sheet, style, adjust, textureSize: textureSize ?? 1024, styles: saved }, drawing: drawing ? await existingDrawing(opts, drawing) : undefined, colours } };
  }, opts);
}

async function saveStyle({ name, style, replace }: { name: string; style: Json; replace?: boolean }, opts: ToolkitOptions): Promise<AssetResult> {
  const file = await projectPath(opts, path.join(STYLES_DIR, `${name}.style.json`));
  if (!replace && (await isFile(file))) throw new Error(`There is already a style called "${name}". Say "replace" to write it again.`);
  // the recipe itself reads it, so that a mistake is found now and not by the next character
  await blender({ kind: 'tw_face', job: { onlyRead: true, args: { sheet: {}, style, styles: await projectStyles(opts) } } }, opts);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(style, null, 2)}\n`);
  const saved = await projectRelative(opts.root, file);
  return result(`Saved ${saved}. Characters use it with "style": "${name}".`, { files: [saved] });
}

/** What garment-tools.ts needs of this file. */
const garmentHelp = (opts: ToolkitOptions): GarmentHelp => {
  const style = async (name: string): Promise<Json> => {
    const all = { ...(await jsonFolder(path.join(await scriptsDir(opts.env ?? process.env), 'face', 'drawn', 'styles'))), ...(await projectStyles(opts)) };
    if (!Object.hasOwn(all, name)) throw new Error(`There is no style called "${name}". There are: ${Object.keys(all).join(', ')}.`);
    return all[name]!;
  };
  return {
    blender,
    projectPath: (file) => projectPath(opts, file),
    model: (file) => existingModel(opts, file),
    drawing: (file) => existingDrawing(opts, file),
    style,
    styleOf: async (model) => {
      const made = await madeFrom(await projectPath(opts, recipeFile(model)), 'make_character').catch(() => null);
      const said = made?.style ?? (made?.sheet as Json | undefined)?.style;
      return typeof said === 'string' ? style(said).catch(() => undefined) : (said as Json | undefined);
    },
  };
};

/** Every JSON file of a folder, by name. */
async function jsonFolder(dir: string): Promise<Record<string, Json>> {
  const out: Record<string, Json> = {};
  for (const file of (await fs.readdir(dir)).sort()) if (file.endsWith('.json')) out[file.slice(0, -5)] = await readJson(path.join(dir, file));
  return out;
}

/** The guide and the tables, read from the recipe's own files so that they cannot say anything else than what it does. */
async function characterGuide(ask: { style?: string; example?: string }, opts: ToolkitOptions): Promise<AssetResult> {
  const from = path.join(await scriptsDir(opts.env ?? process.env), 'face', 'drawn');
  const styles = { ...(await jsonFolder(path.join(from, 'styles'))), ...(await projectStyles(opts)) };
  const examples = await jsonFolder(path.join(from, 'examples'));
  for (const [kind, name, all] of [['style', ask.style, styles], ['example', ask.example, examples]] as const) {
    if (name === undefined) continue;
    if (!Object.hasOwn(all, name)) throw new Error(`There is no ${kind} called "${name}". There are: ${Object.keys(all).join(', ')}.`);
    return result(JSON.stringify(all[name]));
  }
  const fields = await readJson(path.join(from, 'fields.json'));
  const line = ([key, [kind, what, standard, low, high]]: [string, unknown[]]): string =>
    `- ${key} (${String(kind)}): ${String(what).trim()}${standard === undefined || standard === null ? '' : ` Default ${JSON.stringify(standard)}${low === undefined ? '' : `, ${String(low)} to ${String(high)}`}.`}`;
  return result(
    [
      await fs.readFile(path.join(from, 'guide.md'), 'utf8'),
      '# Every key',
      ...Object.entries(fields).map(([group, keys]) => `## ${group}\n${Object.entries(keys as Record<string, unknown[]>).map(line).join('\n')}`),
      '# Sliders (adjust)',
      ...Object.entries(CHARACTER_SLIDERS).map(([k, s]) => `- ${k}: ${s.what} ${s.min} to ${s.max}, default ${s.default}.`),
      '# Styles there are (character_guide with "style" shows one)',
      ...Object.entries(styles).map(([k, s]) => `- ${k}: ${String(s.what ?? '')}`),
      '# Examples (character_guide with "example" shows one)',
      ...Object.entries(examples).map(([k, s]) => `- ${k}: ${String(s.what ?? '')} Style: ${String(s.style)}.`),
    ].join('\n'),
  );
}

interface Drawing {
  width: number;
  height: number;
  background: string;
  texture: number;
  palette: { colour: string; area: number; regions: number[] }[];
  regions: { id: number; colour: string; area: number; middle: number[]; box: number[] }[];
  strokes: { id: number; path: number[][]; width: number }[];
  line: { colour: string; width: number } | null;
}

const outFolder = async (opts: ToolkitOptions): Promise<string> => {
  const dir = opts.previewDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'tw-preview-')));
  await fs.mkdir(dir, { recursive: true });
  return dir;
};

async function readDrawing({ drawing, colours }: { drawing: string; colours?: number }, opts: ToolkitOptions): Promise<AssetResult> {
  const outDir = await outFolder(opts);
  const d = (await blender({ kind: 'tw_drawing', job: { drawing: await existingDrawing(opts, drawing), colours, outDir } }, opts)).report as Drawing;
  const point = (p: number[] | undefined): string => (p ?? []).map(Math.round).join(',');
  return result(
    [
      `${drawing} is ${d.width} x ${d.height} pixels; everything here is in pixels from its top left.`,
      `Background ${d.background}. ${d.line ? `Ink lines ${d.line.colour}, ${d.line.width} pixels wide.` : 'No ink outline.'} Texture inside the colours: ${d.texture} (under 1 is flat colour).`,
      `Palette: ${d.palette.map((p) => `${p.colour} ${(p.area * 100).toFixed(1)}% (regions ${p.regions.join(', ')})`).join('; ')}.`,
      'Regions (number, colour, middle, box as left,top,right,bottom, share of the picture):',
      ...d.regions.map((r) => `  ${r.id} ${r.colour} at ${point(r.middle)} box ${point(r.box)} ${(r.area * 100).toFixed(2)}%`),
      d.strokes.length ? 'Strokes (number, from, to, width):' : 'No separate ink strokes.',
      ...d.strokes.map((s) => `  ${s.id} from ${point(s.path[0])} to ${point(s.path.at(-1))}, ${s.width} wide`),
      'The picture shows the numbers. Look at it and decide what each region is.',
    ].join('\n'),
    { images: [{ name: 'regions', path: path.join(outDir, 'regions.png') }] },
  );
}

async function compareDrawing(input: { model: string; drawing?: string; colours?: number; frame?: unknown; view?: unknown; expression?: unknown }, opts: ToolkitOptions): Promise<AssetResult> {
  const model = await existingModel(opts, input.model);
  const from = ((await madeFrom(await projectPath(opts, recipeFile(String(input.model))), 'make_character')) ?? {}) as { sheet?: { frame?: unknown }; drawing?: string; colours?: number };
  const drawing = input.drawing ?? from.drawing;
  const frame = input.frame ?? from.sheet?.frame;
  if (!drawing) throw new Error('Say which drawing: this model was not made from one.');
  if (!frame) throw new Error('Say where the crown and the chin are in the drawing ("frame"): the sheet does not.');
  const outDir = await outFolder(opts);
  const job = { model, drawing: await existingDrawing(opts, drawing), colours: input.colours ?? from.colours, frame, view: input.view, expression: input.expression, outDir };
  const run = await blender({ kind: 'tw_drawing', job }, opts);
  const { places, regions, ...totals } = run.report as { places: unknown[]; regions: unknown[] } & Json;
  const lines = (what: string, list: unknown[]): string[] => [what, ...list.map((x) => `  ${JSON.stringify(x)}`)];
  return result([JSON.stringify(totals), ...lines('Where the outline is off, in hundredths of the head:', places), ...lines('Regions, the worst first:', regions)].join('\n'), {
    images: [{ name: 'compare', path: path.join(outDir, 'compare.png') }],
  });
}

/** Run one tool. The input is checked against the tool's schema first. */
export async function runAssetTool(name: string, input: unknown, opts: ToolkitOptions): Promise<AssetResult> {
  const spec = assetToolSpec(name);
  if (!spec) throw new Error(`There is no asset tool called "${name}".`);
  const parsed = spec.schema.safeParse(input ?? {});
  if (!parsed.success) throw new Error(`The input for ${name} is not valid:\n${z.prettifyError(parsed.error)}`);
  const value = parsed.data as Record<string, unknown>;
  switch (name) {
    case 'generate_asset':
    case 'reduce_model': {
      if (name === 'reduce_model') value.model = await existingModel(opts, value.model);
      if (value.method === 'local') {
        const status = await localStatus(opts);
        if (!status.installed || !status.ready) throw new Error(status.text + '\nNo download started. Select Code to generate without local models.');
      }
      if (!opts.run) await executable(opts);
      return generate(value as unknown as Parameters<typeof generate>[0], opts, blender);
    }
    case 'local_3d_status': {
      const status = await localStatus(opts);
      return result(status.text + ((await blenderStatus(opts.env)).installed || opts.run ? '\nBlender ready.' : '\nInstall Blender for generation and reduction.'));
    }
    case 'install_local_3d':
    case 'uninstall_local_3d':
      return result(await manageLocal(name === 'install_local_3d' ? 'install' : 'uninstall', opts));
    case 'cancel_3d_job':
      return result('No editor job here. In the CLI use Ctrl+C in the running terminal.');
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
    case 'make_face':
      return makeFace(value as unknown as RecipeModel, opts);
    case 'make_character':
      return makeCharacter(value as unknown as CharacterInput, opts);
    case 'save_style':
      return saveStyle(value as Parameters<typeof saveStyle>[0], opts);
    case 'character_guide':
      return characterGuide(value, opts);
    case 'read_drawing':
      return readDrawing(value as Parameters<typeof readDrawing>[0], opts);
    case 'compare_drawing':
      return compareDrawing(value as Parameters<typeof compareDrawing>[0], opts);
    case 'check_model': {
      const model = await existingModel(opts, value.model);
      const run = await blender({ kind: 'tw_check', job: { model, maxTriangles: value.maxTriangles } }, opts);
      const report = run.report as ModelReport;
      return result(formatReport(report), { report });
    }
    case 'render_model': {
      const model = await existingModel(opts, value.model);
      const outDir = await outFolder(opts);
      const angles = (value.angles as string[] | undefined) ?? [...DEFAULT_ANGLES];
      const run = await blender({ kind: 'tw_render', job: { model, outDir, angles, width: value.width ?? 1280, height: value.height ?? 800, clay: value.clay === true, backfaces: value.backfaces === true, closeup: value.closeup, poses: value.poses, clip: value.clip, moments: value.moments } }, opts);
      const { device } = run.report as { device: string };
      const images = renderNames(value).map((name) => ({ name, path: path.join(outDir, `${name}.png`) }));
      return result(`Rendered ${String(value.model)} on the ${device} from: ${angles.join(', ')}.`, { images });
    }
    case 'make_garment':
    case 'fit_garment':
    case 'list_garments':
      return garmentTool(name, value, opts, garmentHelp(opts));
    case 'make_humanoid':
    case 'read_model_recipe':
    case 'edit_model':
      return characterTool(name, value, opts, blender, runAssetTool);
    default:
      throw new Error(`The tool "${name}" has no implementation.`);
  }
}
