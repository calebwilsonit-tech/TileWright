import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, type CliIo } from './cli';
import { resolveIn } from './paths';
import { blenderEnv, type BlenderJob } from './run';
import { ASSET_TOOL_SPECS, CHARACTER_SLIDERS, FACE_SETTINGS, SKIN_SETTINGS } from './specs';
import { runAssetTool, type ToolkitOptions } from './toolkit';

let root: string;
let jobs: BlenderJob[];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-toolkit-test-'));
  jobs = [];
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const report = { objects: [], materials: [], totals: { triangles: 12 }, warnings: [] };
/** Stands in for Blender: writes what the job asked for. */
const fake: NonNullable<ToolkitOptions['run']> = async (job) => {
  jobs.push(job);
  if (job.kind === 'tw_model' || job.kind === 'tw_face') if (job.job.glb) await fs.writeFile(job.job.glb as string, '{}');
  if (job.kind === 'tw_drawing') return { report: { silhouette: 0.9, places: [], regions: [] }, log: '' };
  return { report: job.kind === 'tw_render' ? { device: 'CPU' } : report, log: 'noise\nTW: built body' };
};
const opts = (): ToolkitOptions => ({ root, run: fake });

describe('the asset tool layer', () => {
  it('says what each tool needs permission for', () => {
    expect(Object.fromEntries(ASSET_TOOL_SPECS.map((t) => [t.name, t.permission]))).toEqual({ generate_asset: 'write', reduce_model: 'write', local_3d_status: 'read', install_local_3d: 'network', cancel_3d_job: 'write', uninstall_local_3d: 'write', blender_status: 'read', install_blender: 'network', run_model_script: 'code', render_model: 'read', check_model: 'read', make_face: 'write', make_humanoid: 'write', read_model_recipe: 'read', edit_model: 'write', character_guide: 'read', read_drawing: 'read', make_character: 'write', compare_drawing: 'read', save_style: 'write', make_garment: 'write', fit_garment: 'write', list_garments: 'read' });
  });

  it('keeps the model and its script in the project', async () => {
    const res = await runAssetTool('run_model_script', { name: 'barrel', script: 'print(1)' }, opts());
    expect(res.files).toEqual(['assets/models/barrel.glb', 'assets/models/barrel.blender.py']);
    expect(await fs.readFile(path.join(root, 'assets/models/barrel.blender.py'), 'utf8')).toBe('print(1)');
    expect(res.text).toContain('12 triangles');
    expect(res.text).toContain('TW: built body');
    expect(res.text).not.toContain('noise');
    await expect(runAssetTool('run_model_script', { name: 'barrel', script: 'x' }, opts())).rejects.toThrow(/already a model/);
    await expect(runAssetTool('run_model_script', { name: 'barrel', script: 'x', replace: true }, opts())).resolves.toBeTruthy();
  });

  it('makes a face from settings alone and keeps them beside it', async () => {
    const res = await runAssetTool('make_face', { name: 'ada', face: { jawWidth: 0.9 }, skin: { tone: '#a06a4c' }, seed: 3 }, opts());
    expect(res.files).toEqual(['assets/models/ada.glb', 'assets/models/ada.recipe.json']);
    expect(JSON.parse(await fs.readFile(path.join(root, 'assets/models/ada.recipe.json'), 'utf8'))).toMatchObject({ tool: 'make_face', input: { face: { jawWidth: 0.9 }, skin: { tone: '#a06a4c' }, seed: 3 } });
    expect(jobs[0]).toMatchObject({ kind: 'tw_face', job: { args: { face: { jawWidth: 0.9 } } } });
    expect(jobs[0]!.source).toBeUndefined();
    await expect(runAssetTool('make_face', { name: 'ada' }, opts())).rejects.toThrow(/already a model/);
    await expect(runAssetTool('make_face', { name: 'b', face: { jawwidth: 1 } }, opts())).rejects.toThrow(/not valid/);
    await expect(runAssetTool('make_face', { name: 'b', face: { jawWidth: 9 } }, opts())).rejects.toThrow(/not valid/);
    await expect(runAssetTool('make_face', { name: 'b', skin: { tone: 'red' } }, opts())).rejects.toThrow(/not valid/);
  });

  it('starts a face from a kind of head', async () => {
    await runAssetTool('make_face', { name: 'grub', kind: 'goblin' }, opts());
    expect(jobs[0]!.job.args).toEqual({ style: 'goblin' });
    expect(JSON.parse(await fs.readFile(path.join(root, 'assets/models/grub.recipe.json'), 'utf8'))).toMatchObject({ tool: 'make_face', input: { name: 'grub', kind: 'goblin' } });
    await expect(runAssetTool('make_face', { name: 'b', kind: 'toaster' }, opts())).rejects.toThrow(/not valid/);
  });

  it('has a sensible range, a name and a meaning for every slider', () => {
    for (const table of [FACE_SETTINGS, SKIN_SETTINGS, CHARACTER_SLIDERS]) {
      for (const [key, s] of Object.entries(table)) {
        expect(s.label && s.group && s.what, key).toBeTruthy();
        if (s.colour) expect(s.default, key).toMatch(/^#[0-9a-f]{6}$/);
        else {
          expect(s.min!, key).toBeLessThanOrEqual(s.default as number);
          expect(s.max!, key).toBeGreaterThanOrEqual(s.default as number);
          expect(s.step!, key).toBeGreaterThan(0);
        }
      }
    }
  });

  it('makes a character from a sheet, then changes only what is asked', async () => {
    const sheet = { what: 'an owl', style: 'facet' };
    const res = await runAssetTool('make_character', { name: 'owl', sheet, adjust: { eyeSize: 1.2 } }, opts());
    expect(res.files).toEqual(['assets/models/owl.glb', 'assets/models/owl.recipe.json']);
    expect(jobs[0]).toMatchObject({ kind: 'tw_face', job: { args: { sheet, adjust: { eyeSize: 1.2 }, styles: {} } } });
    await expect(runAssetTool('make_character', { name: 'owl', adjust: { headWidth: 1.1 } }, opts())).rejects.toThrow(/already a model/);
    await runAssetTool('make_character', { name: 'owl', adjust: { headWidth: 1.1 }, replace: true }, opts());
    expect(jobs[1]!.job.args).toMatchObject({ sheet, adjust: { eyeSize: 1.2, headWidth: 1.1 } });
    // a slider put back where it was is no longer a setting
    await runAssetTool('make_character', { name: 'owl', adjust: { eyeSize: 1, headWidth: 1 }, replace: true }, opts());
    expect(JSON.parse(await fs.readFile(path.join(root, 'assets/models/owl.recipe.json'), 'utf8')).input).toEqual({ name: 'owl', sheet });
    await expect(runAssetTool('make_character', { name: 'nobody' }, opts())).rejects.toThrow(/character_guide/);
    await expect(runAssetTool('make_character', { name: 'b', sheet, adjust: { eyeSize: 40 } }, opts())).rejects.toThrow(/not valid/);
    await expect(runAssetTool('make_character', { name: 'b', sheet, drawing: '../secret.png' }, opts())).rejects.toThrow(/outside/);
  });

  it('changes any generated character by its settings, as a new version beside the old one', async () => {
    const sheet = { what: 'an owl', style: 'facet', palette: { skin: '#aa7744' }, body: { arms: [] } };
    await runAssetTool('make_character', { name: 'owl', sheet, adjust: { eyeSize: 1.2 } }, opts());
    const { text } = await runAssetTool('read_model_recipe', { model: 'assets/models/owl.glb' }, opts());
    for (const line of ['style = "facet"', 'sheet.palette.skin = "#aa7744"', 'adjust.eyeSize = 1.2', 'adjust.headWidth = 1 ', 'sheet.body.motion.bounce = 1 ']) expect(text).toContain(line);
    const res = await runAssetTool('edit_model', { model: 'assets/models/owl.glb', changes: { 'adjust.headWidth': 0.8, 'sheet.palette.skin': '#336699', style: 'rubber-toy', 'sheet.body.motion.sway': 2 } }, opts());
    expect(res.files).toEqual(['assets/models/owl-v2.glb', 'assets/models/owl-v2.recipe.json']);
    expect(jobs[1]!.job.args).toMatchObject({ style: 'rubber-toy', adjust: { eyeSize: 1.2, headWidth: 0.8 }, sheet: { what: 'an owl', palette: { skin: '#336699' }, body: { motion: { sway: 2 } } } });
    expect(JSON.parse(await fs.readFile(path.join(root, 'assets/models/owl.recipe.json'), 'utf8')).input).toEqual({ name: 'owl', sheet, adjust: { eyeSize: 1.2 } });
    await expect(runAssetTool('edit_model', { model: 'assets/models/owl.glb', changes: { 'adjust.headWidth': 40 } }, opts())).rejects.toThrow(/must be from/);

    await runAssetTool('make_face', { name: 'grub', kind: 'goblin' }, opts());
    expect((await runAssetTool('read_model_recipe', { model: 'assets/models/grub.glb' }, opts())).text).toContain('skin.tone = "#8a9a5c"');
    await runAssetTool('edit_model', { model: 'assets/models/grub.glb', changes: { 'face.noseScale': 1.1 } }, opts());
    expect(jobs.at(-1)!.job.args).toMatchObject({ style: 'goblin', face: { noseScale: 1.1 } });
    // a recipe file is data somebody else may have written: it can only name the recipes that take data
    await fs.writeFile(path.join(root, 'assets/models/owl.recipe.json'), JSON.stringify({ tool: 'run_model_script', input: { name: 'x', script: 'boom' }, fields: [] }));
    await expect(runAssetTool('edit_model', { model: 'assets/models/owl.glb', changes: {} }, opts())).rejects.toThrow(/run that tool/);
  });

  it('keeps a style in the project and gives it to the next character', async () => {
    const style = { what: 'black paper cut-outs', shading: { kind: 'flat' } };
    const res = await runAssetTool('save_style', { name: 'cut-paper', style }, opts());
    expect(res.files).toEqual(['assets/styles/cut-paper.style.json']);
    expect(jobs[0]).toMatchObject({ kind: 'tw_face', job: { onlyRead: true, args: { style } } });
    await expect(runAssetTool('save_style', { name: 'cut-paper', style }, opts())).rejects.toThrow(/already a style/);
    await runAssetTool('make_character', { name: 'fox', sheet: {}, style: 'cut-paper' }, opts());
    expect(jobs[1]!.job.args).toMatchObject({ style: 'cut-paper', styles: { 'cut-paper': style } });
    expect((await runAssetTool('character_guide', { style: 'cut-paper' }, opts())).text).toContain('cut-outs');
  });

  it('returns project-relative paths and edits recipes when the root is an alias', async () => {
    const project = path.join(root, 'project');
    await fs.mkdir(project);
    const alias = path.join(root, 'alias');
    await fs.symlink(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const options = { ...opts(), root: alias };
    const made = await runAssetTool('make_face', { name: 'ada' }, options);
    expect(made.files).toEqual(['assets/models/ada.glb', 'assets/models/ada.recipe.json']);
    const edited = await runAssetTool('edit_model', { model: made.files[0], changes: { 'face.jawWidth': 0.9 } }, options);
    expect(edited.files).toEqual(['assets/models/ada-v2.glb', 'assets/models/ada-v2.recipe.json']);
    expect(JSON.parse(await fs.readFile(path.join(project, edited.files[1]!), 'utf8'))).toMatchObject({ input: { face: { jawWidth: 0.9 } } });
  });

  it('compares with the drawing and the frame the character was made with', async () => {
    const frame = { crown: [50, 10], chin: [50, 90] };
    await fs.writeFile(path.join(root, 'keeper.png'), 'png');
    await runAssetTool('make_character', { name: 'keeper', sheet: { frame }, drawing: 'keeper.png', colours: 9 }, opts());
    const res = await runAssetTool('compare_drawing', { model: 'assets/models/keeper.glb' }, { ...opts(), previewDir: path.join(root, 'p') });
    expect(jobs[1]).toMatchObject({ kind: 'tw_drawing', job: { frame, colours: 9, drawing: await fs.realpath(path.join(root, 'keeper.png')) } });
    expect(res.images.map((i) => i.name)).toEqual(['compare']);
    expect(res.text).toContain('"silhouette":0.9');
    await fs.writeFile(path.join(root, 'other.glb'), '{}');
    await expect(runAssetTool('compare_drawing', { model: 'other.glb' }, opts())).rejects.toThrow(/which drawing/);
  });

  it('gives a guide that names every key, slider and style', async () => {
    const { text } = await runAssetTool('character_guide', {}, opts());
    for (const key of Object.keys(CHARACTER_SLIDERS)) expect(text).toContain(`- ${key}: `);
    for (const word of ['- follows', '- front', '- layers', 'storybook-gouache', 'fox-post', 'compare_drawing', 'poses']) expect(text).toContain(word);
    expect(JSON.parse((await runAssetTool('character_guide', { example: 'fox-post' }, opts())).text)).toHaveProperty('head');
    await expect(runAssetTool('character_guide', { example: 'toString' }, opts())).rejects.toThrow(/There are: /);
  });

  it('names a picture for every pose at every angle', async () => {
    await fs.writeFile(path.join(root, 'a.glb'), '{}');
    const res = await runAssetTool('render_model', { model: 'a.glb', angles: ['front', 'left'], poses: { open: { jawOpen: 1 }, shut: { eyeBlink: 1 } } }, { ...opts(), previewDir: path.join(root, 'p') });
    expect(res.images.map((i) => i.name)).toEqual(['front-open', 'front-shut', 'left-open', 'left-shut']);
    await expect(runAssetTool('render_model', { model: 'a.glb', poses: { '../x': {} } }, opts())).rejects.toThrow(/not valid/);
  });

  it('keeps the lighter versions a script writes beside the model, and nothing else it leaves', async () => {
    const run: ToolkitOptions['run'] = async (job) => {
      const out = job.job.outDir as string;
      await fs.writeFile(job.job.glb as string, 'glb');
      for (const file of ['car-lod1.glb', 'car-lod2.glb', 'other.glb', 'car-notes.txt']) await fs.writeFile(path.join(out, file), file);
      return { report, log: '' };
    };
    const res = await runAssetTool('run_model_script', { name: 'car', script: 'x' }, { root, run });
    expect(res.files).toEqual(['assets/models/car.glb', 'assets/models/car.blender.py', 'assets/models/car-lod1.glb', 'assets/models/car-lod2.glb']);
    expect((await fs.readdir(path.join(root, 'assets/models'))).sort()).toEqual(['car-lod1.glb', 'car-lod2.glb', 'car.blender.py', 'car.glb']);
    await fs.rm(path.join(root, 'assets/models/car.glb'));
    await fs.rm(path.join(root, 'assets/models/car.blender.py'));
    await expect(runAssetTool('run_model_script', { name: 'car', script: 'x' }, { root, run })).rejects.toThrow(/car-lod1/);
  });

  it('refuses names and paths that leave the project', async () => {
    await expect(runAssetTool('run_model_script', { name: '../x', script: 'x' }, opts())).rejects.toThrow(/not valid/);
    await expect(runAssetTool('check_model', { model: '../../etc/passwd.glb' }, opts())).rejects.toThrow(/outside/);
    await expect(runAssetTool('check_model', { model: '/etc/hosts.glb' }, opts())).rejects.toThrow(/outside/);
    await expect(runAssetTool('run_model_script', { name: 'x', script: 'x' }, { ...opts(), modelsDir: '../elsewhere' })).rejects.toThrow(/outside/);
    expect(jobs).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('refuses a link that leads out of the project', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-outside-'));
    await fs.symlink(outside, path.join(root, 'assets'));
    await fs.symlink(path.join(outside, 'nothing'), path.join(root, 'dangling'));
    await expect(resolveIn(root, 'assets/models/a.glb')).rejects.toThrow(/leads outside/);
    await expect(resolveIn(root, 'dangling')).rejects.toThrow(/broken link/);
    await fs.rm(outside, { recursive: true, force: true });
  });

  it('renders the usual four angles unless told otherwise', async () => {
    await fs.writeFile(path.join(root, 'a.glb'), '{}');
    const res = await runAssetTool('render_model', { model: 'a.glb' }, { ...opts(), previewDir: path.join(root, 'p') });
    expect(res.images.map((i) => i.name)).toEqual(['front-left', 'left', 'rear-left', 'front']);
  });

  it('gives Blender no keys or tokens', () => {
    const env = blenderEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'b', GITHUB_TOKEN: 'c', NPM_TOKEN: 'd', SSH_AUTH_SOCK: 'e' }, '/tmp/u');
    expect(Object.keys(env).sort()).toEqual(['BLENDER_USER_RESOURCES', 'HOME', 'PATH']);
  });
});

describe('the command line', () => {
  const call = async (argv: string[], confirm: CliIo['confirm']): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await cli(argv, { out: (l) => out.push(l), err: (l) => err.push(l), confirm, cwd: root, toolkit: { run: fake } });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  beforeEach(async () => {
    await fs.writeFile(path.join(root, 'crate.blender.py'), 'print(1)');
  });

  it('will not run a script where nobody can be asked', async () => {
    const r = await call(['run', 'crate.blender.py'], null);
    expect(r.code).toBe(1);
    expect(r.err).toContain('--allow-run');
    expect(jobs).toEqual([]);
  });

  it('shows the script and takes no for an answer, also through "call"', async () => {
    for (const argv of [['run', 'crate.blender.py'], ['call', 'run_model_script', '{"name":"crate","script":"print(1)"}']]) {
      const r = await call(argv, async () => false);
      expect(r.code).toBe(1);
      expect(r.err).toContain('print(1)');
      expect(r.err).toContain('Not run.');
    }
    expect(jobs).toEqual([]);
  });

  it('runs it when the person agrees or has allowed it', async () => {
    expect((await call(['run', 'crate.blender.py'], async () => true)).code).toBe(0);
    expect((await call(['run', 'crate.blender.py', '--replace', '--allow-run'], null)).out).toContain('assets/models/crate.glb');
    expect(jobs).toHaveLength(2);
  });

  it('makes a face from a settings file without asking: it runs no script of anybody\'s', async () => {
    await fs.writeFile(path.join(root, 'old.json'), '{"face":{"folds":2}}');
    const r = await call(['face', 'elder', '--settings', 'old.json'], null);
    expect(r.err).toBe('');
    expect(r.out).toContain('assets/models/elder.glb');
    expect(jobs[0]!.job.args).toEqual({ face: { folds: 2 } });
  });

  it('makes a character from a sheet, and moves one slider of it afterwards', async () => {
    await fs.writeFile(path.join(root, 'owl.json'), '{"what":"an owl"}');
    expect((await call(['character', 'owl', '--sheet', 'owl.json', '--style', 'facet'], null)).err).toBe('');
    const r = await call(['character', 'owl', '--adjust', 'eyeSize=1.2', '--replace'], null);
    expect(r.err).toBe('');
    expect(jobs[1]!.job.args).toMatchObject({ sheet: { what: 'an owl' }, style: 'facet', adjust: { eyeSize: 1.2 } });
  });

  it('lists the tools for outside AIs', async () => {
    const tools = JSON.parse((await call(['tools'], null)).out) as { name: string; input: { type: string } }[];
    expect(tools.map((t) => t.name)).toEqual(ASSET_TOOL_SPECS.map((t) => t.name));
  });
});
