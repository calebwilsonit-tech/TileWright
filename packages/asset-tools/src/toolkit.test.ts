import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, type CliIo } from './cli';
import { resolveIn } from './paths';
import { blenderEnv, type BlenderJob } from './run';
import { ASSET_TOOL_SPECS } from './specs';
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
  if (job.kind === 'tw_model') await fs.writeFile(job.job.glb as string, 'glb');
  return { report: job.kind === 'tw_render' ? { device: 'CPU' } : report, log: 'noise\nTW: built body' };
};
const opts = (): ToolkitOptions => ({ root, run: fake });

describe('the asset tool layer', () => {
  it('says what each tool needs permission for', () => {
    expect(Object.fromEntries(ASSET_TOOL_SPECS.map((t) => [t.name, t.permission]))).toEqual({ blender_status: 'read', install_blender: 'network', run_model_script: 'code', render_model: 'read', check_model: 'read' });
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

  it('lists the tools for outside AIs', async () => {
    const tools = JSON.parse((await call(['tools'], null)).out) as { name: string; input: { type: string } }[];
    expect(tools.map((t) => t.name)).toEqual(ASSET_TOOL_SPECS.map((t) => t.name));
  });
});
