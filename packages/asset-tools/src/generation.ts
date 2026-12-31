import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { baseBodyProblem } from './base-body';
import { commitFiles, type Write } from './commit';
import { allowedPath, projectDeny } from './guard';
import { localHome, worker } from './local';
import { faceFields, type Recipe } from './recipe';
import type { BlenderJob, RunResult } from './run';
import type { ToolkitOptions, AssetResult } from './toolkit';

interface Request {
  name: string;
  kind: string;
  method?: 'code' | 'local';
  model?: string;
  prompt?: string;
  sheet?: Record<string, unknown>;
  drawing?: string;
  seed?: number;
  height?: number;
  triangles?: number;
  use?: string;
  lods?: number[];
  texture?: number;
  base?: boolean;
}

interface Reduction {
  before: number;
  budget: number;
  lods: { triangles: number; meanErrorPercent: number; outlineMatchMean: number; file: string }[];
}

/** What gen3d/check_person.py read back from the finished file. */
export interface Person {
  triangles: number;
  bones: number;
  shapes: number;
  clips: string[];
  mouthPoses: number;
  mouthPokes: number;
  wrong: string[];
  face: Record<string, number>;
}

type Blender = (job: BlenderJob, opts: ToolkitOptions) => Promise<RunResult>;

/** Always stage new files away from the project. A failed or cancelled job publishes nothing. */
export async function generate(request: Request, opts: ToolkitOptions, blender: Blender): Promise<AssetResult> {
  const { name, kind, method, prompt, seed, height, triangles, use, texture } = request;
  const dir = opts.modelsDir ?? 'assets/models';
  const local = method === 'local';
  const character = kind === 'character';
  const lods = request.lods ?? (method === 'code' ? [1] : [1, 0.4, 0.12]);
  if (lods[0] !== 1 || lods.some((k, i) => i > 0 && k >= lods[i - 1]!)) throw new Error('LOD ratios must start with 1 and decrease, e.g. [1, 0.4, 0.12].');
  if (request.sheet && (method !== 'code' || !character || !request.sheet.body)) {
    throw new Error('Give a full character sheet with a body for the Code method.');
  }
  if (method && !prompt && !request.drawing && !request.sheet) throw new Error('Give a prompt, a project drawing, or both.');
  if (method === 'code' && !character && kind !== 'vegetation' && (kind !== 'prop' || (prompt && !/\b(vase|bottle|pot|planter|vessel)\b/i.test(prompt)))) {
    throw new Error('Code supports humanoids, vegetation (trees and shrubs), and turned props (vase, bottle, pot, planter or a drawing profile). For other forms use Local or run_model_script.');
  }
  const problem = request.base && baseBodyProblem(request);
  if (problem) throw new Error(problem);
  const check = async (file: string) => allowedPath(opts.root, file, [...(opts.deny ?? []), ...(await projectDeny(opts.root))]);
  const drawing = request.drawing ? await check(request.drawing) : undefined;
  if (drawing && !/\.(png|jpe?g|webp)$/i.test(drawing)) throw new Error('Give a PNG, JPEG or WebP drawing in the project.');
  if (drawing && !(await fs.stat(drawing).catch(() => null))?.isFile()) throw new Error('Drawing file missing.');
  const destination = async (file: string) => {
    const to = await check(path.join(dir, file));
    if (await fs.lstat(to).catch(() => null)) throw new Error(file + ' already exists. Choose another output name.');
    return to;
  };
  for (const [index] of lods.entries()) await destination(name + (index ? '-lod' + index : '') + '.glb');
  if (local && character) await destination(name + '.recipe.json');
  const out = await fs.mkdtemp(path.join(local ? localHome(opts) : os.tmpdir(), 'tw-generate-'));
  const file = (part: string) => path.join(out, part);
  const run = (kind: BlenderJob['kind'], job: Record<string, unknown>) => blender({ kind, job }, { ...opts, timeoutMs: opts.timeoutMs ?? 3600_000 });
  try {
    let person: Person | undefined;
    const source = request.model ?? file('form.glb');
    const common = { name, kind, prompt, drawing, seed, height, outDir: out };
    const reduce = async (model: string, label: string, levels: number[], budget?: number) => {
      opts.onProgress?.('Reducing triangles and baking each level from the source…');
      const python = local ? path.join(localHome(opts), 'venv/bin/python') : undefined;
      const data = await run('slim_blender', { model, name: label, out, kind, use, triangles: budget, lods: levels, texture: texture ?? 1024, python });
      return data.report as Reduction;
    };
    if (local) {
      const job = file('job.json');
      await fs.writeFile(job, JSON.stringify(character ? { ...common, base: request.base, texture, out: file('person'), glb: source } : { ...common, out: source }));
      if (character) person = await makePerson(job, file('person'), source, opts, run);
      else {
        await worker(['pipeline.py', job], opts);
        if (kind === 'vegetation') {
          opts.onProgress?.('Upgrading canopy with layered botanical leaf cards…');
          const upgraded = file('foliage.glb');
          await run('tw_foliage', { model: source, glb: upgraded, prompt: prompt ?? '', seed: seed ?? 1, ...(height !== undefined ? { height } : {}) });
          await fs.rename(upgraded, source);
        }
      }
    } else if (method === 'code') {
      opts.onProgress?.('Building the procedural model…');
      if (request.sheet) {
        await run('tw_face', { glb: source, outDir: out, drawing, args: { sheet: request.sheet, textureSize: texture ?? 1024 } });
      } else await run('tw_generate', { ...common, glb: source });
    }
    const bake = !method || (local && !character) || triangles !== undefined || use !== undefined;
    const levels = bake ? lods : lods.slice(1);
    const report = levels.length ? await reduce(source, name, levels, triangles) : undefined;
    const writes: Write[] = [];
    const files: string[] = [];
    for (let i = 0; i < lods.length; i++) {
      const output = name + (i ? '-lod' + i : '') + '.glb';
      const from = !bake && !i ? source : file(name + '-lod' + (bake ? i : i - 1) + '.glb');
      writes.push({ from, to: await destination(output) });
      files.push(path.join(dir, output).split(path.sep).join('/'));
    }
    if (report) {
      const output = name + '-slim.json';
      const clean = { ...report, model: request.model ? path.basename(source) : name + '.glb', lods: report.lods.map((level, i) => ({ ...level, level: i + (bake ? 0 : 1), file: files[i + (bake ? 0 : 1)] })) };
      writes.push({ to: await destination(output), text: JSON.stringify(clean, null, 2) });
      files.push(path.join(dir, output).split(path.sep).join('/'));
    }
    // the face sliders work on the file as it was made; a reduced one has other corners
    if (person && !bake) {
      const output = name + '.recipe.json';
      writes.push({ to: await destination(output), text: JSON.stringify(personRecipe(request, person), null, 2) + '\n' });
      files.push(path.join(dir, output).split(path.sep).join('/'));
    }
    if (lods.length > 1) await markLevels(writes[0]!.from!, lods.length - 1);
    opts.signal?.throwIfAborted();
    const backup = (await commitFiles(opts.root, writes, name)).id;
    const summary = report ? ' Source ' + report.before + ' triangles. Baked levels ' + report.lods.map(l => l.triangles).join(', ') + '.' : '';
    const warnings = report?.lods.flatMap((level, index) => {
      const target = Math.round(report.budget * levels[index]!);
      return level.triangles > target ? ['LOD ' + (index + (bake ? 0 : 1)) + ' exceeds its target of ' + target + ' triangles.'] : [];
    }) ?? [];
    const about = person ? ` ${person.triangles} triangles, ${person.bones} bones, ${person.shapes} face shapes, clips ${person.clips.join(', ')}; the tongue or teeth poke through in ${person.mouthPokes} of ${person.mouthPoses} mouth poses.${bake ? '' : ' Turn its face sliders with edit_model.'}` : '';
    return { files, images: [], backup, text: ['Made ' + files.join(', ') + '.' + about + summary, ...warnings].join(' ') };
  } finally {
    await fs.rm(out, { recursive: true, force: true });
  }
}

/** A person with a generated face, hair and body on the engine's own skeleton. The worker and Blender take turns; each frees its memory for the other. */
async function makePerson(job: string, folder: string, glb: string, opts: ToolkitOptions, run: (kind: BlenderJob['kind'], job: Record<string, unknown>) => Promise<RunResult>): Promise<Person> {
  await worker(['person.py', 'forms', job], opts);
  opts.onProgress?.('Thinning the generated body and giving it a texture layout and bones');
  await run('tw_person', { step: 'thin', part: path.join(folder, 'body', 'job.json') });
  await worker(['person.py', 'paint', job], opts);
  opts.onProgress?.('Writing the finished character with its clips');
  await run('tw_person', { step: 'finish', stored: path.join(folder, 'stored'), glb });
  await worker(['person.py', 'check', job], opts);
  const person = JSON.parse(await fs.readFile(path.join(folder, 'facts.json'), 'utf8')) as Person;
  if (person.wrong.length) throw new Error('The finished character failed its checks, so nothing was saved: ' + person.wrong.join('; ') + '. Try another seed.');
  return person;
}

/** What it was made from, and the face sliders that can still be turned: edit_model makes a new version from the first one. */
export function personRecipe({ name, kind, method, prompt, drawing, seed, texture, base }: Request, { face }: Person): Recipe {
  const fields = faceFields()
    .filter((field) => field.key.startsWith('face.') && !['face.neck', 'face.neckWidth'].includes(field.key)) // the neck is fitted to the collar
    .map((field) => ({ ...field, default: face[field.key.slice(5)] ?? field.default }));
  return { tool: 'generate_asset', input: { name, kind, method, prompt, drawing, seed, texture, base, model: name + '.glb', face: {} }, fields };
}

/** The same generated person with other face settings, as a new model beside it. Always from the first one, so changes do not add up. */
export async function reshapePerson(recipe: Recipe, name: string, opts: ToolkitOptions, blender: Blender): Promise<AssetResult> {
  const dir = opts.modelsDir ?? 'assets/models';
  const check = async (file: string) => allowedPath(opts.root, path.join(dir, file), [...(opts.deny ?? []), ...(await projectDeny(opts.root))]);
  const first = path.basename(String(recipe.input.model));
  const model = await check(first);
  if (!(await fs.stat(model).catch(() => null))?.isFile()) throw new Error(`${first} is missing. Its sliders are turned from that first version, so keep it beside this one.`);
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-reshape-'));
  try {
    const glb = path.join(out, name + '.glb');
    opts.onProgress?.('Turning the face sliders and testing 710 mouth poses…');
    const { report } = await blender({ kind: 'tw_person', job: { step: 'reshape', model, glb, face: recipe.input.face } }, { ...opts, timeoutMs: opts.timeoutMs ?? 1_800_000 });
    const { mouthPokes, mouthPoses } = report as Person;
    opts.signal?.throwIfAborted();
    const files = [name + '.glb', name + '.recipe.json'];
    const text = JSON.stringify({ ...recipe, input: { ...recipe.input, name } }, null, 2) + '\n';
    const backup = (await commitFiles(opts.root, [{ from: glb, to: await check(files[0]!) }, { text, to: await check(files[1]!) }], name)).id;
    const made = files.map((file) => path.join(dir, file).split(path.sep).join('/'));
    return { files: made, images: [], backup, text: `Made ${made.join(', ')} from ${first}. The tongue or teeth poke through in ${mouthPokes} of ${mouthPoses} mouth poses. It has no lighter levels yet: reduce_model bakes them.` };
  } finally {
    await fs.rm(out, { recursive: true, force: true });
  }
}

/** Mark the base scene so loading plain GLBs never triggers speculative requests for missing files. */
export async function markLevels(file: string, count: number): Promise<void> {
  const bytes = await fs.readFile(file);
  if (bytes.toString('ascii', 0, 4) !== 'glTF' || bytes.toString('ascii', 16, 20) !== 'JSON') throw new Error('Expected a binary glTF model.');
  const end = 20 + bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, end));
  const scene = json.scenes[json.scene ?? 0];
  scene.extras = { ...scene.extras, tw_lods: count };
  const chunk = Buffer.from(JSON.stringify(json));
  const pad = Buffer.alloc((4 - chunk.length % 4) % 4, 32);
  const output = Buffer.concat([bytes.subarray(0, 20), chunk, pad, bytes.subarray(end)]);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(chunk.length + pad.length, 12);
  await fs.writeFile(file, output);
}
