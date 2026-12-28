import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runAssetTool, type ToolkitOptions } from './toolkit';
import { cli } from './cli';
import manifest from '../py/gen3d/manifest.json' with { type: 'json' };

let root: string;
let home: string;
const worker = vi.fn(async () => {
  for (const file of ['venv/bin/python', 'ComfyUI/main.py']) {
    await fs.mkdir(path.dirname(path.join(home, file)), { recursive: true });
    await fs.writeFile(path.join(home, file), 'fake');
  }
});
const hardware = async () => ({ supported: true, ram: 32, disk: 128, gpu: 8 });
const options = (): ToolkitOptions => ({ root, local: { home, hardware, worker } });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-local-test-'));
  home = path.join(root, 'private');
  worker.mockClear();
});
afterEach(async () => fs.rm(root, { force: true, recursive: true }));

it('pins all model files and uses only safetensors for weights', () => {
  for (const item of manifest.slice(2)) {
    expect(item.url).toMatch(/\/resolve\/[a-f0-9]{40}\//);
    expect(item.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(item.path).toMatch(/\.(safetensors|json|py|md|txt|jinja)$/);
  }
});

it('never takes acceptance from tool arguments or --allow-download', async () => {
  await expect(runAssetTool('install_local_3d', { accept: true }, options())).rejects.toThrow(/not valid/);
  await expect(runAssetTool('install_local_3d', {}, options())).rejects.toThrow(/person/);
  const err = vi.fn();
  expect(await cli(['call', 'install_local_3d', '{}', '--allow-download'], { cwd: root, out: vi.fn(), err, confirm: null, toolkit: options() })).toBe(1);
  expect(err).toHaveBeenCalledWith(expect.stringContaining('interactive terminal'));
  expect(worker).not.toHaveBeenCalled();
});

it('checks hardware, shows the terms, resumes a failed install and removes only the managed directory', async () => {
  const opts = options();
  const ask = vi.fn(async () => true);
  opts.local!.ask = ask;
  opts.local!.hardware = async () => ({ ...await hardware(), gpu: 4, disk: 4, ram: 8 });
  await expect(runAssetTool('install_local_3d', {}, opts)).rejects.toThrow(/VRAM.*RAM.*disk/s);
  expect(ask).not.toHaveBeenCalled();
  opts.local!.hardware = hardware;
  worker.mockRejectedValueOnce(new Error('Interrupted'));
  await expect(runAssetTool('install_local_3d', {}, opts)).rejects.toThrow('Interrupted');
  expect(ask).toHaveBeenCalledWith('install', expect.stringMatching(/DINOv3 License.*espionage.*GNU GENERAL PUBLIC LICENSE/s));
  expect((await runAssetTool('local_3d_status', {}, opts)).text).toContain('Resume');
  await runAssetTool('install_local_3d', {}, opts);
  expect((await runAssetTool('local_3d_status', {}, opts)).text).toContain('Local 3D installed.');
  await runAssetTool('uninstall_local_3d', {}, opts);
  expect(await fs.readdir(root)).toEqual([]);
});

it.skipIf(process.platform !== 'linux')('resumes, restarts and checks downloads with a fake publisher', () => {
  execFileSync('python3', ['-I', '-B', fileURLToPath(new URL('./download_test.py', import.meta.url))]);
});

it('explains the unavailable method and refuses denied inputs before generation', async () => {
  const opts = options();
  const input = { name: 'asset', kind: 'character', method: 'local', prompt: 'green elf' };
  await expect(runAssetTool('generate_asset', input, opts)).rejects.toThrow(/Select Code/);
  const run = vi.fn();
  await expect(runAssetTool('generate_asset', { ...input, method: 'code', drawing: 'private/a.png' }, { ...opts, run, deny: ['private/**'] })).rejects.toThrow(/kept from/);
  await expect(runAssetTool('generate_asset', { ...input, method: 'code', lods: [1, 0.1, 0.9] }, { ...opts, run })).rejects.toThrow(/decrease/);
  expect(run).not.toHaveBeenCalled();
});

it('cancels before committing and never lets an interrupted worker publish models', async () => {
  const opts = options();
  opts.local!.ask = async () => true;
  await runAssetTool('install_local_3d', {}, opts);
  const stop = new AbortController();
  opts.local!.worker = async ([, job]) => {
    const spec = JSON.parse(await fs.readFile(job!, 'utf8'));
    expect(spec.prompt).toBeUndefined();
    expect(spec.drawing).toBe(path.join(root, 'reference.png'));
    stop.abort();
    throw new Error('Interrupted');
  };
  await fs.writeFile(path.join(root, 'reference.png'), 'fixture');
  await expect(runAssetTool('generate_asset', { name: 'cup', method: 'local', kind: 'prop', drawing: 'reference.png' }, { ...opts, run: vi.fn(), signal: stop.signal })).rejects.toThrow('Interrupted');
  expect(await fs.readdir(root)).not.toContain('assets');
});
