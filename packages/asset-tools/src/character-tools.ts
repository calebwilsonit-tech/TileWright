import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { reshapePerson } from './generation';
import { allowedPath, projectDeny } from './guard';

import { CHARACTER_FIELDS, changeRecipe, nextVersion, readRecipe, recipeFile, getValue, type Recipe } from './recipe';
import type { BlenderJob, RunResult } from './run';
import type { AssetResult, ToolkitOptions } from './toolkit';

const projectPath = async (opts: ToolkitOptions, file: string) => allowedPath(opts.root, file, [...(opts.deny ?? []), ...(await projectDeny(opts.root))]);

/** The work of make_humanoid, read_model_recipe and edit_model. */

type Blender = (job: BlenderJob, opts: ToolkitOptions) => Promise<RunResult>;

interface Made {
  facts: { style: string; height: number; triangles: number; bones: number; blendshapes: string[]; clips: string[]; speeds: Record<string, number>; wrong: string[] };
  /** Every setting as it was used, the style's defaults included. */
  settings: Record<string, unknown>;
}

/** The recipes that are only data: nothing a changed file could make them do but another model. */
const REMAKES = ['make_character', 'make_humanoid', 'make_face'];

const answer = (text: string, files: string[] = []): AssetResult => ({ text, images: [], files });
const exists = (file: string): Promise<boolean> => fs.stat(file).then(() => true, () => false);
const relative = (root: string, file: string): string => path.relative(root, file).split(path.sep).join('/');

async function makeCharacter(input: Record<string, unknown>, dir: string, opts: ToolkitOptions, blender: Blender): Promise<AssetResult> {
  const { name, replace, ...settings } = input as { name: string; replace?: boolean } & Record<string, unknown>;
  const glb = await projectPath(opts, path.join(dir, `${name}.glb`));
  const recipePath = await projectPath(opts, path.join(dir, `${name}.recipe.json`));
  if (!replace && (await exists(glb))) throw new Error(`There is already a model called "${name}". Say "replace" to make it again.`);
  await fs.mkdir(path.dirname(glb), { recursive: true });
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-character-'));
  try {
    const made = path.join(out, `${name}.glb`);
    const run = await blender({ kind: 'tw_character', job: { glb: made, outDir: out, spec: settings } }, { ...opts, timeoutMs: opts.timeoutMs ?? 1_800_000 });
    const { facts, settings: used } = run.report as Made;
    await fs.copyFile(made, glb);
    const fields = CHARACTER_FIELDS.map((f) => ({ ...f, default: getValue(used, f.key) as number | string | boolean | undefined }));
    const recipe: Recipe = { tool: 'make_humanoid', input: { name, ...settings }, fields };
    await fs.writeFile(recipePath, `${JSON.stringify(recipe, null, 2)}\n`);
    const size = (await fs.stat(glb)).size;
    return answer(
      `Made ${relative(opts.root, glb)}: ${facts.style}, ${facts.height.toFixed(2)} m, ${facts.triangles} triangles, ${(size / 1048576).toFixed(1)} MB, ${facts.bones} bones, ${facts.blendshapes.length} face blendshapes, clips ${facts.clips.join(', ')} (walks at ${facts.speeds.walk} m/s, runs at ${facts.speeds.run}). ${facts.wrong.length ? `Not right yet: ${facts.wrong.join('; ')}.` : 'All checks passed.'}`,
      [relative(opts.root, glb), relative(opts.root, recipePath)],
    );
  } finally {
    await fs.rm(out, { recursive: true, force: true });
  }
}

async function recipeOf(opts: ToolkitOptions, model: string): Promise<{ recipe: Recipe; file: string }> {
  const file = await projectPath(opts, model);
  const text = await fs.readFile(await projectPath(opts, recipeFile(model)), 'utf8').catch(() => null);
  if (text === null) throw new Error(`"${model}" has no recipe beside it, so it cannot be made again. Only generated models can.`);
  return { recipe: readRecipe(text), file };
}

/** `again`: makes a model with the tool and the input its recipe names. */
export async function characterTool(name: string, value: Record<string, unknown>, opts: ToolkitOptions, blender: Blender, again: (tool: string, input: unknown, opts: ToolkitOptions) => Promise<AssetResult>): Promise<AssetResult> {
  const dir = opts.modelsDir ?? 'assets/models';
  if (name === 'make_humanoid') return makeCharacter(value, dir, opts, blender);
  const model = String(value.model);
  const { recipe, file } = await recipeOf(opts, model);
  if (name === 'read_model_recipe') {
    const lines = recipe.fields.map((f) => {
      const range = f.type === 'number' ? `${f.min}..${f.max}` : f.type === 'choice' ? f.options?.join('|') : f.type;
      return `${f.key} = ${JSON.stringify(getValue(recipe.input, f.key) ?? f.default ?? null)}  (${range}; ${f.label})`;
    });
    return answer(`${model} was made by ${recipe.tool}. Its settings:\n${lines.join('\n')}`);
  }
  const generated = recipe.tool === 'generate_asset';
  // only a recipe the engine's own code can run is made again from here; anything that runs a script goes through its own tool
  if (!REMAKES.includes(recipe.tool) && !generated) throw new Error(`${model} was made by ${recipe.tool}: change its recipe's input and run that tool.`);
  const input = changeRecipe(recipe, value.changes as Record<string, unknown>);
  const folder = path.dirname(file);
  const taken = new Set((await fs.readdir(folder)).map((f) => f.replace(/\.(glb|recipe\.json)$/i, '')));
  const next = nextVersion(path.basename(file).replace(/\.glb$/i, ''), (n) => taken.has(n));
  const there = { ...opts, modelsDir: relative(opts.root, folder) };
  if (generated) return reshapePerson({ ...recipe, input }, next, there, blender);
  return again(recipe.tool, { ...input, name: next, replace: undefined }, there);
}
