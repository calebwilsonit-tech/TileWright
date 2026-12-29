import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fitFor, readGarment, type GarmentData, type GarmentFit } from '../../runtime/src/render3d/garment';
import { commitFiles, type Write } from './commit';
import { GARMENT_SPECS, garmentSettings, type GarmentKind } from './garment-specs';
import type { BlenderJob, RunResult } from './run';
import type { AssetResult, ToolkitOptions } from './toolkit';

/** The work of make_garment, fit_garment and list_garments. */

export const GARMENTS_DIR = 'assets/garments';

type Json = Record<string, unknown>;

/** What toolkit.ts lends: its own rules for paths, styles and drawings. */
export interface GarmentHelp {
  blender: (job: BlenderJob, opts: ToolkitOptions) => Promise<RunResult>;
  projectPath: (file: string) => Promise<string>;
  model: (file: string) => Promise<string>;
  drawing: (file: string) => Promise<string>;
  style: (name: string) => Promise<Json>;
  /** The drawn style a character was made in, by the recipe beside it. */
  styleOf: (model: string) => Promise<Json | undefined>;
}

interface Made {
  garments: { name: string; layer: number; slot: string; lift: number; regions: string[]; style: string; joints: GarmentFit['joints']; files: { file: string; triangles: number; texture: number }[] }[];
}

interface Recipe extends Json {
  kind: GarmentKind;
  style?: string | Json;
  drawing?: string;
  seed?: number;
  textureSize?: number;
}

const answer = (text: string, more: Partial<AssetResult> = {}): AssetResult => ({ text, images: [], files: [], ...more });
const slashed = (p: string): string => p.split(path.sep).join('/');
const fileOf = (name: string): string => `${GARMENTS_DIR}/${name}.garment.json`;

class Damaged extends Error {}

async function read(help: GarmentHelp, file: string): Promise<GarmentData | null> {
  const text = await fs.readFile(await help.projectPath(file), 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw new Error(`${file} cannot be read (${e.code ?? e.message}).`);
  });
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch { /* said below */ }
  const g = readGarment(raw);
  if (!g) throw new Damaged(`${file} is not a readable garment.`);
  return g;
}

/** Make it for these bodies, one after the other, and write everything at once when all of them went well. */
async function fitTo(name: string, told: Recipe, bodies: string[], before: GarmentData | null, opts: ToolkitOptions, help: GarmentHelp): Promise<AssetResult> {
  const root = await fs.realpath(path.resolve(opts.root));
  // a file may be named by its full path; what is kept says where it is in the project, or the garment would be of use on this computer only
  const within = (full: string): string => slashed(path.relative(root, full));
  const drawn = told.drawing ? await help.drawing(told.drawing) : undefined;
  const recipe: Recipe = drawn ? { ...told, drawing: within(drawn) } : told;
  const { kind, style, drawing: _, seed, textureSize, ...settings } = recipe;
  const wanted = new Map<string, string>();
  for (const b of bodies) {
    const full = await help.model(b);
    wanted.set(within(full), full);
  }
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-garment-'));
  try {
    const fits = [...(before?.fits ?? [])];
    const writes: Write[] = [];
    const lines: string[] = [];
    let last: Made['garments'][number] | undefined;
    const said = typeof style === 'string' ? await help.style(style) : style;
    for (const [body, full] of wanted) {
      const plain = path.basename(body).replace(/\.glb$/i, '').replace(/[^A-Za-z0-9_-]/g, '_');
      const own = fits.find((f) => f.body === body);
      // two bodies of one file name in different folders
      let file = own ? path.posix.basename(own.model).replace(/\.glb$/i, '') : `${name}.${plain}`;
      for (let i = 2; !own && fits.some((f) => path.posix.basename(f.model) === `${file}.glb`); i++) file = `${name}.${plain}-${i}`;
      const run = await help.blender({
        kind: 'tw_garment',
        job: { body: full, folder: out, size: textureSize, style: said ?? null, wearer: said ? null : ((await help.styleOf(body)) ?? null), drawing: drawn ?? null, garments: [{ name: file, kind, seed, options: settings }] },
      }, { ...opts, timeoutMs: opts.timeoutMs ?? 1_200_000 });
      const made = (run.report as Made).garments[0]!;
      last = made;
      for (const f of made.files) writes.push({ to: await help.projectPath(`${GARMENTS_DIR}/${f.file}`), from: path.join(out, f.file) });
      const fit: GarmentFit = { body, model: `${GARMENTS_DIR}/${file}.glb`, joints: made.joints, levels: made.files.length - 1, lift: made.lift, regions: made.regions };
      if (own) fits[fits.indexOf(own)] = fit;
      else fits.push(fit);
      lines.push(`${body}: ${made.files.map((f) => f.triangles).join(' / ')} triangles, covers ${made.regions.join(', ') || 'little'}; ${made.style}.`);
    }
    const data: GarmentData = { garment: 1, name: before?.name ?? name, kind, layer: last!.layer, slot: last!.slot, fits, recipe };
    writes.push({ to: await help.projectPath(fileOf(name)), text: `${JSON.stringify(data, null, 2)}\n` });
    const committed = await commitFiles(opts.root, writes, name);
    return answer([`Made ${fileOf(name)}, a ${kind} for the slot "${last!.slot}".`, ...lines, `Put it on: add "${fileOf(name)}" to the outfit of the object's mesh.`].join('\n'), {
      files: writes.map((w) => slashed(path.relative(root, w.to))),
      backup: committed.id,
    });
  } finally {
    await fs.rm(out, { recursive: true, force: true });
  }
}

export async function garmentTool(tool: string, value: Json, opts: ToolkitOptions, help: GarmentHelp): Promise<AssetResult> {
  if (tool === 'list_garments') {
    const names = (await fs.readdir(await help.projectPath(GARMENTS_DIR)).catch(() => [] as string[])).filter((f) => f.endsWith('.garment.json')).sort();
    const lines: string[] = [];
    for (const f of names) {
      const g = await read(help, `${GARMENTS_DIR}/${f}`).catch(() => null);
      lines.push(g ? `${GARMENTS_DIR}/${f}: ${g.kind}, slot ${g.slot}. Fits ${g.fits.map((x) => `${x.body} (covers ${x.regions.join(', ') || 'little'})`).join('; ') || 'nobody'}.` : `${GARMENTS_DIR}/${f}: cannot be read.`);
    }
    return answer(lines.length ? lines.join('\n') : 'There are no garments yet. make_garment makes one.');
  }
  if (tool === 'fit_garment') {
    const file = slashed(path.relative(await fs.realpath(path.resolve(opts.root)), await help.projectPath(String(value.garment))));
    const g = await read(help, file);
    if (!g) throw new Error(`There is no garment "${file}".`);
    const name = path.posix.basename(file).replace(/\.garment\.json$/i, '');
    if (file !== fileOf(name)) throw new Error(`Garments are kept in ${GARMENTS_DIR}.`);
    const { recipe } = g;
    if (!recipe || !Object.hasOwn(recipe, 'kind')) throw new Error(`${file} does not say what it was made from, so it cannot be made for another body.`);
    if (!GARMENT_SPECS[0]!.schema.safeParse({ ...recipe, name, bodies: value.bodies }).success) throw new Error(`What ${file} says it was made from is not valid.`);
    return fitTo(name, { ...cleaned(recipe), ...(value.textureSize ? { textureSize: value.textureSize as number } : {}) }, value.bodies as string[], g, opts, help);
  }
  const { name, bodies, replace, ...rest } = value as { name: string; bodies: string[]; replace?: boolean } & Json;
  // before Blender's long work: what is wrong with the file is said now, and only a damaged one may be made again over
  const before = await read(help, fileOf(name)).catch((e: unknown) => {
    if (!(e instanceof Damaged)) throw e;
    if (!replace) throw new Error(`${e.message} Say "replace" to make it again.`);
    return null;
  });
  if (before && !replace) throw new Error(`There is already a garment called "${name}". Say "replace" to make it again, or make it fit another body with fit_garment.`);
  // made again it is another garment: fits for bodies that are not named now would still be the old one
  return fitTo(name, cleaned(rest), bodies, null, opts, help);
}

/** Only what a garment can be told: its file may have been changed by hand. */
function cleaned(raw: Json): Recipe {
  const out: Json = {};
  for (const [key, schema] of Object.entries(garmentSettings)) {
    const v = schema.safeParse(raw[key]);
    if (v.success && v.data !== undefined) out[key] = v.data;
  }
  for (const key of ['kind', 'style', 'drawing', 'seed', 'textureSize']) if (raw[key] !== undefined) out[key] = raw[key];
  return out as Recipe;
}

export { fitFor };
