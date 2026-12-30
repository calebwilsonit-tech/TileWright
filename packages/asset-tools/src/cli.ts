import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { restoreBackup } from './commit';
import { allowedPath, projectDeny } from './guard';
import { blenderStatus } from './install';
import { ASSET_TOOL_SPECS, assetToolSpec, isModelName, renderNames, visibleText } from './specs';
import { planModelScript, runAssetTool, type ToolkitOptions } from './toolkit';

/** The command line front of the asset tools, for people and for outside AIs. Same tools as the built-in assistant. */

export const HELP = `tilewright-assets: make, check and look at 3D models with the engine's Blender.

  local status|install|uninstall       optional Linux generator, Ctrl+C to cancel, install again to resume
  generate <name> --method code|local --kind KIND [--prompt TEXT] [--drawing PATH] [--sheet sheet.json]
                                       [--seed N] [--height M] [--texture 512|1024|2048|4096] [--lods 1,0.4,0.12] [--base]
                                       --base: a Local character in plain underwear, to put clothes on
                                       Say build and skin in the prompt: soft, heavy, lean, athletic, muscular,
                                       very muscular; freckles, moles, scars, tattoos, wrinkled, leathery, scaly
  reduce <source.glb> --name NAME --kind KIND [--use hero|normal|background] [--triangles N] [--lods 1,0.4,0.12]
  status                               is Blender installed?
  install [--allow-download]           download it (about 390 MB, checksum verified)
  run <script.py> [--name N] [--replace] [--arg key=value ...] [--max-triangles N]
                                       run a modelling script and export <name>.glb
  face <name> [--settings face.json] [--replace] [--max-triangles N]
                                       make a realistic human or creature head with 52 face shapes; the settings are listed by "tools"
  guide [--style NAME] [--example NAME]
                                       how to write a character sheet or a style, with every key, slider, style and example
  drawing <picture> [--out DIR]        number the shapes in a drawing, for a character's sheet
  character <name> [--sheet sheet.json] [--style NAME] [--drawing picture] [--adjust slider=value ...] [--replace]
                                       make a character in any style from its sheet; with --replace, what is left out stays as it was
  compare <model.glb> [--drawing picture] [--out DIR]
                                       lay a character over the drawing it was made from
  style <name> --settings style.json [--replace]
                                       keep a style in the project
  garment <name> --kind KIND --body hero.glb [--body ...] [--settings garment.json] [--style NAME] [--drawing picture] [--texture N] [--replace]
                                       make a garment to put on and take off: t-shirt, shirt, trousers, shorts, jacket, boots
  fit <x.garment.json> --body other.glb [--body ...]
                                       make a garment there is fit more bodies
  garments                             list the project's garments
  render <model.glb> [--angles a,b] [--size 1280x800] [--clay] [--backfaces] [--closeup x,y,z,radius] [--poses poses.json] [--clip walk] [--moments 6] [--out DIR]
  check <model.glb> [--max-triangles N] [--json]
  undo <backup-id>                     put back the files the last "run" replaced (it says the id)
  tools                                the tools and their inputs, as JSON
  call <tool> '<json input>'           run a tool by name

Common: --project DIR (default: here). The tools only read and write inside it (the script and --out too), and leave alone what
project.json keeps from AIs. --models DIR (default assets/models).

A modelling script can do anything your user account can. "run" asks before it runs one; where nobody can be asked (no terminal)
it refuses unless --allow-run is given. An AI must only pass --allow-run when the person has allowed it to run scripts.
Downloading Blender is asked about the same way; --allow-download answers it.`;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Ask the person a yes or no question; null when there is nobody to ask. */
  confirm: ((question: string) => Promise<boolean>) | null;
  cwd: string;
  toolkit?: Partial<ToolkitOptions>;
}

/**
 * Where preview pictures go: a folder inside the project, and every picture that will be written in it has to be allowed too
 * (not kept from AIs by the project, and not a link leading elsewhere).
 */
async function previewFolder(root: string, dir: string, input: unknown): Promise<string> {
  const deny = await projectDeny(root);
  // the project's own folder is allowed; a path to it may differ in letter case on Windows, which path.relative knows
  const out = path.relative(path.resolve(root), dir) === '' ? await realpath(root) : await allowedPath(root, dir, deny);
  const call = assetToolSpec('render_model')!.schema.safeParse(input);
  // what is not a valid call is refused by the tool before it writes anything
  for (const name of call.success ? renderNames(call.data as Parameters<typeof renderNames>[0]) : []) {
    const file = path.join(out, `${name}.png`);
    if (await lstat(file).then((s) => s.isSymbolicLink(), () => false)) throw new Error(`"${name}.png" in the output folder is a link; pick another folder.`);
    await allowedPath(root, path.join(path.resolve(root), path.relative(await realpath(root), file)), deny);
  }
  return out;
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
        method: { type: 'string' },
        kind: { type: 'string' },
        prompt: { type: 'string' },
        use: { type: 'string' },
        triangles: { type: 'string' },
        lods: { type: 'string' },
        seed: { type: 'string' },
        height: { type: 'string' },
        texture: { type: 'string' },
        sheet: { type: 'string' },
        base: { type: 'boolean' },
        body: { type: 'string', multiple: true },
        style: { type: 'string' },
        example: { type: 'string' },
        drawing: { type: 'string' },
        adjust: { type: 'string', multiple: true },
        poses: { type: 'string' },
        clip: { type: 'string' },
        moments: { type: 'string' },
        'max-triangles': { type: 'string' },
        'allow-run': { type: 'boolean' },
        'allow-download': { type: 'boolean' },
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
    const opts: ToolkitOptions = { root, modelsDir: values.models, onProgress: io.err, ...io.toolkit };
    if (command === 'undo') {
      if (!target) throw new Error('Give the backup id that "run" printed.');
      io.out(`Put back: ${(await restoreBackup(root, target)).join(', ')}`);
      return 0;
    }
    const maxTriangles = values['max-triangles'] ? Number(values['max-triangles']) : undefined;
    const need = (what: string): string => {
      if (!target) throw new Error(`Give ${what}. See "tilewright-assets help".`);
      return target;
    };

    const json = async (file: string | undefined): Promise<Record<string, unknown> | undefined> => (file ? (JSON.parse(await readFile(await allowedPath(root, path.resolve(io.cwd, file), await projectDeny(root)), 'utf8')) as Record<string, unknown>) : undefined);

    let name: string;
    let input: Record<string, unknown>;
    if (command === 'generate' || command === 'reduce') {
      const common = { kind: values.kind, use: values.use, triangles: values.triangles && Number(values.triangles), lods: values.lods?.split(',').map(Number), texture: values.texture && Number(values.texture) };
      [name, input] = command === 'generate'
        ? ['generate_asset', { ...common, name: need('a model name'), method: values.method, prompt: values.prompt, drawing: values.drawing, seed: values.seed && Number(values.seed), height: values.height && Number(values.height), sheet: await json(values.sheet), base: values.base }]
        : ['reduce_model', { ...common, name: values.name, model: need('the source GLB') }];
    } else if (command === 'local') {
      if (!['status', 'install', 'uninstall'].includes(target ?? '')) throw new Error('Use local status, install or uninstall.');
      [name, input] = [target === 'status' ? 'local_3d_status' : target + '_local_3d', {}];
    } else if (command === 'status') [name, input] = ['blender_status', {}];
    else if (command === 'install') [name, input] = ['install_blender', {}];
    else if (command === 'run') {
      const file = path.resolve(io.cwd, need('the script'));
      const modelName = values.name ?? path.basename(file).replace(/(\.blender)?\.py$/i, '');
      if (!isModelName(modelName)) throw new Error(`"${modelName}" cannot be a model name; give --name with letters, numbers, - and _.`);
      const args = Object.fromEntries(
        (values.arg ?? []).map((a) => {
          const at = a.indexOf('=');
          if (at < 1) throw new Error(`--arg takes key=value, not "${a}".`);
          return [a.slice(0, at), a.slice(at + 1)];
        }),
      );
      [name, input] = ['run_model_script', { name: modelName, script: await readFile(await allowedPath(root, file, await projectDeny(root)), 'utf8'), args, maxTriangles, replace: values.replace }];
    } else if (command === 'face') {
      [name, input] = ['make_face', { ...(await json(values.settings)), name: need('a name for the face'), maxTriangles, replace: values.replace }];
    } else if (command === 'character') {
      const adjust = values.adjust?.map((a) => a.split('=')).map(([k, v]) => [k, Number(v)] as const);
      [name, input] = ['make_character', { name: need('a name for the character'), sheet: await json(values.sheet), style: values.style, drawing: values.drawing, adjust: adjust && Object.fromEntries(adjust), maxTriangles, replace: values.replace }];
    } else if (command === 'garment') {
      const { style, drawing, replace } = values;
      [name, input] = ['make_garment', { ...(await json(values.settings)), name: need('a name for the garment'), kind: values.kind, bodies: values.body ?? [], style, drawing, replace, textureSize: values.texture && Number(values.texture), seed: values.seed && Number(values.seed) }];
    } else if (command === 'fit') [name, input] = ['fit_garment', { garment: need('the garment'), bodies: values.body ?? [], textureSize: values.texture && Number(values.texture) }];
    else if (command === 'garments') [name, input] = ['list_garments', {}];
    else if (command === 'guide') [name, input] = ['character_guide', { style: values.style, example: values.example }];
    else if (command === 'drawing') [name, input] = ['read_drawing', { drawing: need('the drawing') }];
    else if (command === 'compare') [name, input] = ['compare_drawing', { model: need('the model'), drawing: values.drawing }];
    else if (command === 'style') [name, input] = ['save_style', { name: need('a name for the style'), style: await json(values.settings), replace: values.replace }];
    else if (command === 'render') {
      const [width, height] = (values.size ?? '1280x800').split('x').map(Number);
      [name, input] = ['render_model', { model: need('the model'), angles: values.angles?.split(','), width, height, clay: values.clay, backfaces: values.backfaces, closeup: values.closeup ? parseCloseup(values.closeup) : undefined, poses: await json(values.poses), clip: values.clip, moments: values.moments ? Number(values.moments) : undefined }];
    } else if (command === 'check') [name, input] = ['check_model', { model: need('the model'), maxTriangles }];
    else if (command === 'call') [name, input] = [need('the tool'), JSON.parse(extra ?? '{}') as Record<string, unknown>];
    else throw new Error(`There is no command "${command}". See "tilewright-assets help".`);

    // permission: a script is code and a download is a download, asked about here by name of the command or through "call"
    const spec = assetToolSpec(name);
    if (spec?.permission === 'code' && !values['allow-run']) {
      if (!io.confirm) throw new Error('Running a modelling script needs the person\'s permission, and there is no terminal to ask in. Pass --allow-run only if they have allowed it.');
      const parsed = spec.schema.safeParse(input);
      // what is not a valid call is refused below without running anything, so there is nothing to agree to
      if (parsed.success) {
        const run = parsed.data as { name: string; script: string; args?: unknown; replace?: boolean };
        input = run;
        const plan = await planModelScript(run.name, opts, run.script);
        const source = visibleText(run.script);
        io.err(source);
        if (run.args && Object.keys(run.args).length) io.err(`TW_ARGS: ${visibleText(JSON.stringify(run.args, null, 2))}`);
        io.err(['It writes:', ...plan.files.map((f) => `  ${f.path} (${f.same ? 'already there, unchanged' : f.exists ? (run.replace ? 'replaces the file there' : 'already there: refused without --replace') : 'new'})`), ...plan.others.map((f) => `  ${f} (${run.replace ? 'replaced if the script makes it again' : 'kept'})`)].join('\n'));
        if (!(await io.confirm(`Run this script (${source.split('\n').length} lines)? It can do anything your account can. [y/N] `))) throw new Error('Not run.');
      }
    }
    if (name === 'install_local_3d' || name === 'uninstall_local_3d') {
      opts.local = { ...opts.local, ask: async (action, terms) => {
        if (!io.confirm) throw new Error('Only a person in an interactive terminal or the editor may confirm local model licences or removal.');
        io.err(terms);
        return io.confirm(action === 'install' ? 'Do you accept all licences including DINOv3 and want to install? [y/N] ' : 'Remove local 3D? [y/N] ');
      } };
    } else if (spec?.permission === 'network' && !values['allow-download'] && !(await blenderStatus(opts.env)).installed) {
      if (!io.confirm) throw new Error('Downloading Blender needs the person\'s permission, and there is no terminal to ask in. Pass --allow-download only if they have allowed it.');
      if (!(await io.confirm('Download Blender (about 390 MB) from download.blender.org? [y/N] '))) throw new Error('Not downloaded.');
    }

    if (values.out && name === 'render_model') opts.previewDir = await previewFolder(root, path.resolve(io.cwd, values.out), input);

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

/** The program: called by bin/tilewright-assets.mjs, however that was started (npm links it without an extension). */
export async function main(): Promise<void> {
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
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.exitCode = await cli(process.argv.slice(2), { toolkit: { signal: stop.signal }, out: (l) => console.log(l), err: (l) => console.error(l), confirm, cwd: process.cwd() });
}
