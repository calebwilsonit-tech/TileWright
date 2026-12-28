import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { commitFiles, type Write } from './commit';
import { allowedPath, projectDeny } from './guard';
import { localHome, worker } from './local';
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
}

interface Reduction {
  before: number;
  budget: number;
  lods: { triangles: number; meanErrorPercent: number; outlineMatchMean: number; file: string }[];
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
  if (method === 'code' && !character && (kind !== 'prop' || (prompt && !/\b(vase|bottle|pot|planter|vessel)\b/i.test(prompt)))) {
    throw new Error('Code supports humanoids and turned props (vase, bottle, pot, planter or a drawing profile). For other forms use Local or run_model_script.');
  }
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
  const out = await fs.mkdtemp(path.join(local ? localHome(opts) : os.tmpdir(), 'tw-generate-'));
  const file = (part: string) => path.join(out, part);
  const run = (kind: BlenderJob['kind'], job: Record<string, unknown>) => blender({ kind, job }, { ...opts, timeoutMs: opts.timeoutMs ?? 3600_000 });
  try {
    let source = request.model ?? file('form.glb');
    const common = { name, kind, prompt, drawing, seed, height, outDir: out };
    const reduce = async (model: string, label: string, levels: number[], budget?: number) => {
      opts.onProgress?.('Reducing triangles and baking each level from the source…');
      const python = local ? path.join(localHome(opts), 'venv/bin/python') : undefined;
      const data = await run('slim_blender', { model, name: label, out, kind, use, triangles: budget, lods: levels, texture: texture ?? 1024, python });
      return data.report as Reduction;
    };
    if (local) {
      await fs.writeFile(file('job.json'), JSON.stringify({ ...common, out: source }));
      await worker(['pipeline.py', file('job.json')], opts);
      if (character) {
        await reduce(source, 'body', [1], 44000);
        source = file('rigged.glb');
        opts.onProgress?.('Binding the generated body to the engine skeleton and expressive head…');
        await run('tw_generate', { ...common, glb: source, scan: file('body-lod0.glb') });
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
    if (lods.length > 1) await markLevels(writes[0]!.from!, lods.length - 1);
    opts.signal?.throwIfAborted();
    const backup = (await commitFiles(opts.root, writes, name)).id;
    const summary = report ? ' Source ' + report.before + ' triangles. Baked levels ' + report.lods.map(l => l.triangles).join(', ') + '.' : '';
    const warnings = report?.lods.flatMap((level, index) => {
      const target = Math.round(report.budget * levels[index]!);
      return level.triangles > target ? ['LOD ' + (index + (bake ? 0 : 1)) + ' exceeds its target of ' + target + ' triangles.'] : [];
    }) ?? [];
    return { files, images: [], backup, text: ['Made ' + files.join(', ') + '.' + summary, ...warnings].join(' ') };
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
