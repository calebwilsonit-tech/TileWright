import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { ASSET_TOOL_SPECS, MODEL_NAME, assetToolSpec } from './specs';
import { runAssetTool, type ToolkitOptions } from './toolkit';

/** The command line front of the asset tools, for people and for outside AIs. Same tools as the built-in assistant. */

export const HELP = `tilewright-assets: make, check and look at 3D models with the engine's Blender.

  status                               is Blender installed?
  install                              download it (about 390 MB, checksum verified)
  run <script.py> [--name N] [--replace] [--arg key=value ...] [--max-triangles N]
                                       run a modelling script and export <name>.glb
  face <name> [--settings face.json] [--replace] [--max-triangles N]
                                       make a human head with 52 face shapes; the settings are listed by "tools"
  render <model.glb> [--angles a,b] [--size 1280x800] [--clay] [--backfaces] [--closeup x,y,z,radius] [--out DIR]
  check <model.glb> [--max-triangles N] [--json]
  tools                                the tools and their inputs, as JSON
  call <tool> '<json input>'           run a tool by name

Common: --project DIR (default: here). Files are only read and written inside it. --models DIR (default assets/models).

A modelling script can do anything your user account can. "run" asks before it runs one; where nobody can be asked (no terminal)
it refuses unless --allow-run is given. An AI must only pass --allow-run when the person has allowed it to run scripts.`;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Ask the person a yes or no question; null when there is nobody to ask. */
  confirm: ((question: string) => Promise<boolean>) | null;
  cwd: string;
  toolkit?: Partial<ToolkitOptions>;
}

function parseCloseup(text: string): { at: number[]; radius: number } {
  const [x = NaN, y = NaN, z = NaN, radius = NaN] = text.split(',').map(Number);
  return { at: [x, y, z], radius };
}

export async function cli(argv: string[], io: CliIo): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        project: { type: 'string' },
        models: { type: 'string' },
        name: { type: 'string' },
        replace: { type: 'boolean' },
        arg: { type: 'string', multiple: true },
        angles: { type: 'string' },
        size: { type: 'string' },
        clay: { type: 'boolean' },
        backfaces: { type: 'boolean' },
        closeup: { type: 'string' },
        out: { type: 'string' },
        json: { type: 'boolean' },
        settings: { type: 'string' },
        'max-triangles': { type: 'string' },
        'allow-run': { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
    const [command, target, extra] = positionals;
    if (!command || values.help || command === 'help') {
      io.out(HELP);
      return 0;
    }
    if (command === 'tools') {
      io.out(JSON.stringify(ASSET_TOOL_SPECS.map((t) => ({ name: t.name, permission: t.permission, description: t.description, input: z.toJSONSchema(t.schema, { io: 'input' }) })), null, 2));
      return 0;
    }
    const root = path.resolve(io.cwd, values.project ?? '.');
    const opts: ToolkitOptions = { root, modelsDir: values.models, previewDir: values.out ? path.resolve(io.cwd, values.out) : undefined, onProgress: io.err, ...io.toolkit };
    const maxTriangles = values['max-triangles'] ? Number(values['max-triangles']) : undefined;
    const need = (what: string): string => {
      if (!target) throw new Error(`Give ${what}. See "tilewright-assets help".`);
      return target;
    };

    let name: string;
    let input: Record<string, unknown>;
    if (command === 'status') [name, input] = ['blender_status', {}];
    else if (command === 'install') [name, input] = ['install_blender', {}];
    else if (command === 'run') {
      const file = path.resolve(io.cwd, need('the script'));
      const modelName = values.name ?? path.basename(file).replace(/(\.blender)?\.py$/i, '');
      if (!MODEL_NAME.test(modelName)) throw new Error(`"${modelName}" cannot be a model name; give --name with letters, numbers, - and _.`);
      const args = Object.fromEntries((values.arg ?? []).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
      [name, input] = ['run_model_script', { name: modelName, script: await readFile(file, 'utf8'), args, maxTriangles, replace: values.replace }];
    } else if (command === 'face') {
      const settings = values.settings ? (JSON.parse(await readFile(path.resolve(io.cwd, values.settings), 'utf8')) as Record<string, unknown>) : {};
      [name, input] = ['make_face', { ...settings, name: need('a name for the face'), maxTriangles, replace: values.replace }];
    } else if (command === 'render') {
      const [width, height] = (values.size ?? '1280x800').split('x').map(Number);
      [name, input] = ['render_model', { model: need('the model'), angles: values.angles?.split(','), width, height, clay: values.clay, backfaces: values.backfaces, closeup: values.closeup ? parseCloseup(values.closeup) : undefined }];
    } else if (command === 'check') [name, input] = ['check_model', { model: need('the model'), maxTriangles }];
    else if (command === 'call') [name, input] = [need('the tool'), JSON.parse(extra ?? '{}') as Record<string, unknown>];
    else throw new Error(`There is no command "${command}". See "tilewright-assets help".`);

    // permission: a script is code, so it is asked about here, by name of the command or through "call"
    if (assetToolSpec(name)?.permission === 'code' && !values['allow-run']) {
      const source = String(input.script ?? '');
      if (!io.confirm) throw new Error('Running a modelling script needs the person\'s permission, and there is no terminal to ask in. Pass --allow-run only if they have allowed it.');
      io.err(source);
      if (!(await io.confirm(`Run this script (${source.split('\n').length} lines)? It can do anything your account can. [y/N] `))) throw new Error('Not run.');
    }

    const res = await runAssetTool(name, input, opts);
    if (values.json && res.report) io.out(JSON.stringify(res.report, null, 2));
    else {
      io.out(res.text);
      for (const image of res.images) io.out(image.path);
    }
    return 0;
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

/** True when this file is the program being run (not imported by a test). */
const isMain = process.argv[1] !== undefined && /(?:tilewright-assets|cli)\.mjs$/.test(process.argv[1]);

if (isMain) {
  const confirm = process.stdin.isTTY
    ? async (question: string): Promise<boolean> => {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        try {
          return /^y(es)?$/i.test((await rl.question(question)).trim());
        } finally {
          rl.close();
        }
      }
    : null;
  process.exitCode = await cli(process.argv.slice(2), { out: (l) => console.log(l), err: (l) => console.error(l), confirm, cwd: process.cwd() });
}
