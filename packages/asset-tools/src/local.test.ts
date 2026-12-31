import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAssetTool, type ToolkitOptions } from './toolkit';
import { cli } from './cli';
import { localHome, workerDiagnostics } from './local';
import { ASSET_KINDS } from './specs';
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

it('keeps worker errors after a carriage-return progress redraw, across chunks, without dropping error lines', () => {
  const log = workerDiagnostics();
  log.write(Buffer.from('\x1b[2KLoading:  78%|██████  | 78/100 [00:06<00:01, 12it/s]\rLoading: 100%|'));
  const error = Buffer.from('██████████| 100/100 [00:08<00:00, 12it/s]\rComfyUI failed: VaeDecodeShapeTrellis: CUDA allocation failed — out of memory\n');
  const split = error.indexOf(Buffer.from('—')) + 1;
  log.write(error.subarray(0, split));
  log.write(error.subarray(split));
  // Byte-unit tqdm bars and unknown-total tqdm bars are noise, while errors glued after a bar or containing pipes are kept.
  log.write(Buffer.from('model.safetensors:  45%|████▌     | 1.2G/2.7G [00:08<00:10, 150MB/s]\rFetching: 12it [00:03, 3.5it/s]\r'));
  log.write(Buffer.from('100%|██████████| 4/4 [00:01<00:00, 2.0it/s]RuntimeError: bad tensor shape\n'));
  log.write(Buffer.from('ValueError: 50%|pipe| 1/2 [details]\n'));
  expect(log.finish()).toBe([
    'ComfyUI failed: VaeDecodeShapeTrellis: CUDA allocation failed — out of memory',
    'RuntimeError: bad tensor shape',
    'ValueError: 50%|pipe| 1/2 [details]',
  ].join('\n'));
});

it('routes vehicle generation through the object pipeline and publishes the reduced levels', async () => {
  const opts = options();
  opts.local!.ask = async () => true;
  await runAssetTool('install_local_3d', {}, opts);
  opts.local!.worker = async ([script, job]) => {
    expect(script).toBe('pipeline.py');
    const spec = JSON.parse(await fs.readFile(job!, 'utf8')) as { out: string };
    expect(spec).toMatchObject({ kind: 'vehicle', prompt: 'bronze pickup', seed: 13 });
    await fs.writeFile(spec.out, 'vehicle');
  };
  opts.run = async ({ kind, job }) => {
    expect(kind).toBe('slim_blender');
    expect(await fs.readFile(String(job.model), 'utf8')).toBe('vehicle');
    expect(job.lods).toEqual([1]);
    await fs.writeFile(path.join(String(job.out), 'pickup-lod0.glb'), 'level');
    return { report: { before: 100, budget: 40, lods: [{ triangles: 40 }] }, log: '' };
  };
  const io = { cwd: root, out: vi.fn(), err: vi.fn(), confirm: null, toolkit: opts };
  expect(await cli(['generate', 'pickup', '--method', 'local', '--kind', 'vehicle', '--seed', '13', '--lods', '1', '--prompt', 'bronze pickup'], io)).toBe(0);
  expect(await fs.readFile(path.join(root, 'assets/models/pickup.glb'), 'utf8')).toBe('level');
});

it('supports triangle reduction and LOD baking for every asset kind through reduce_model and CLI', async () => {
  const minimalGlb = () => {
    const chunk = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] }));
    const pad = Buffer.alloc((4 - (chunk.length % 4)) % 4, 32);
    const header = Buffer.alloc(20);
    header.write('glTF', 0, 'ascii');
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(20 + chunk.length + pad.length, 8);
    header.writeUInt32LE(chunk.length + pad.length, 12);
    header.write('JSON', 16, 'ascii');
    return Buffer.concat([header, chunk, pad]);
  };
  await fs.mkdir(path.join(root, 'assets/models'), { recursive: true });
  await fs.writeFile(path.join(root, 'assets/models/source.glb'), minimalGlb());
  expect(ASSET_KINDS).toEqual(['character', 'creature', 'vehicle', 'weapon', 'prop', 'vegetation', 'building', 'terrain']);
  for (const kind of ASSET_KINDS) {
    const seen: Record<string, unknown>[] = [];
    const opts = options();
    opts.run = async ({ kind: jobKind, job }) => {
      expect(jobKind).toBe('slim_blender');
      seen.push(job);
      for (let i = 0; i < (job.lods as number[]).length; i++) {
        await fs.writeFile(path.join(String(job.out), `${String(job.name)}-lod${i}.glb`), minimalGlb());
      }
      return { report: { before: 10000, budget: 4000, lods: [{ triangles: 3800 }, { triangles: 1500 }, { triangles: 460 }] }, log: '' };
    };
    const outName = `slim-${kind}`;
    const res = await runAssetTool('reduce_model', { name: outName, kind, model: 'assets/models/source.glb', use: 'normal', lods: [1, 0.4, 0.12] }, opts);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind, use: 'normal', lods: [1, 0.4, 0.12] });
    expect(res.files).toEqual([
      `assets/models/${outName}.glb`,
      `assets/models/${outName}-lod1.glb`,
      `assets/models/${outName}-lod2.glb`,
      `assets/models/${outName}-slim.json`,
    ]);
    const lod0 = await fs.readFile(path.join(root, `assets/models/${outName}.glb`));
    const json = JSON.parse(lod0.subarray(20, 20 + lod0.readUInt32LE(12)).toString('utf8')) as { scenes: { extras?: { tw_lods?: number } }[] };
    expect(json.scenes[0]!.extras?.tw_lods).toBe(2);

    // Also exercise actual CLI `reduce` parsing across every asset kind
    const cliSeen: Record<string, unknown>[] = [];
    const cliOpts = options();
    cliOpts.run = async ({ kind: jobKind, job }) => {
      expect(jobKind).toBe('slim_blender');
      cliSeen.push(job);
      for (let i = 0; i < (job.lods as number[]).length; i++) {
        await fs.writeFile(path.join(String(job.out), `${String(job.name)}-lod${i}.glb`), minimalGlb());
      }
      return { report: { before: 10000, budget: 3500, lods: [{ triangles: 3400 }, { triangles: 1360 }] }, log: '' };
    };
    const cliName = `cli-slim-${kind}`;
    const io = { cwd: root, out: vi.fn(), err: vi.fn(), confirm: null, toolkit: cliOpts };
    expect(await cli(['reduce', 'assets/models/source.glb', '--name', cliName, '--kind', kind, '--use', 'background', '--triangles', '3500', '--lods', '1,0.4'], io), String(io.err.mock.calls)).toBe(0);
    expect(cliSeen).toHaveLength(1);
    expect(cliSeen[0]).toMatchObject({ name: cliName, kind, use: 'background', triangles: 3500, lods: [1, 0.4] });
    expect(existsSync(path.join(root, `assets/models/${cliName}-lod1.glb`))).toBe(true);
  }
});

it('upgrades local vegetation with botanical leaf cards before LOD baking and supports code-built vegetation', async () => {
  const opts = options();
  opts.local!.ask = async () => true;
  await runAssetTool('install_local_3d', {}, opts);
  const steps: string[] = [];
  opts.local!.worker = async ([script, job]) => {
    steps.push(script!);
    const spec = JSON.parse(await fs.readFile(job!, 'utf8')) as { out: string; kind: string; height?: number };
    expect(spec).toMatchObject({ kind: 'vegetation', height: 6.5 });
    await fs.writeFile(spec.out, 'raw-tree');
  };
  opts.run = async ({ kind, job }) => {
    steps.push(kind);
    if (kind === 'tw_foliage') {
      expect(await fs.readFile(String(job.model), 'utf8')).toBe('raw-tree');
      expect(job.height).toBe(6.5);
      await fs.writeFile(String(job.glb), 'hybrid-tree');
      return { report: { foliage: { species: 'oak', leafCards: 1000 } }, log: '' };
    }
    if (kind === 'tw_generate') {
      expect(job.kind).toBe('vegetation');
      expect(job.height).toBe(1.3);
      await fs.writeFile(String(job.glb), 'code-shrub');
      return { report: {}, log: '' };
    }
    expect(kind).toBe('slim_blender');
    await fs.writeFile(path.join(String(job.out), `${String(job.name)}-lod0.glb`), 'reduced');
    return { report: { before: 7000, budget: 6000, lods: [{ triangles: 5900 }] }, log: '' };
  };
  const io = { cwd: root, out: vi.fn(), err: vi.fn(), confirm: null, toolkit: opts };
  expect(await cli(['generate', 'oak', '--method', 'local', '--kind', 'vegetation', '--height', '6.5', '--lods', '1', '--prompt', 'gnarled oak tree'], io)).toBe(0);
  expect(steps).toEqual(['pipeline.py', 'tw_foliage', 'slim_blender']);
  steps.length = 0;
  expect(await cli(['generate', 'bush', '--method', 'code', '--kind', 'vegetation', '--height', '1.3', '--triangles', '4000', '--lods', '1', '--prompt', 'bushy berry shrub'], io)).toBe(0);
  expect(steps).toEqual(['tw_generate', 'slim_blender']);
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

it.skipIf(process.platform !== 'linux')('refuses in the worker itself what is no base body, dresses everyone human, and words the pictures', () => {
  execFileSync('python3', ['-I', '-B', fileURLToPath(new URL('./person_test.py', import.meta.url))]);
});

it.skipIf(process.platform !== 'linux')('prepares object turnaround views, honors drawing-only input, and handles OOM fallback in system Python', () => {
  execFileSync('python3', ['-I', '-B', fileURLToPath(new URL('./local_pipeline_test.py', import.meta.url))], { stdio: 'pipe' });
});

const gen3d = [process.env.TW_GEN3D, localHome({ root: '' }), path.join(os.homedir(), '.local/share/tilewright-gen3d')]
  .filter((dir): dir is string => !!dir)
  .map((dir) => path.join(dir, 'venv/bin/python'))
  .find((py) => existsSync(py)) ?? path.join(localHome({ root: '' }), 'venv/bin/python');
it.skipIf(!existsSync(gen3d))('joins a bare neck to bare shoulders in one clean ring, and leaves a collar alone (needs the installed Local method)', () => {
  expect(execFileSync(gen3d, ['-I', '-B', fileURLToPath(new URL('./neck_test.py', import.meta.url))], { encoding: 'utf8' })).toContain('neck: ok');
});
it.skipIf(!existsSync(gen3d))('ends the underwear of a base body in clean, even lines, and knows when there is none (needs the installed Local method)', () => {
  expect(execFileSync(gen3d, ['-I', '-B', fileURLToPath(new URL('./wear_test.py', import.meta.url))], { encoding: 'utf8' })).toContain('wear: ok');
});
it.skipIf(!existsSync(gen3d))('takes the overhang, the warts and the slit of a navel off a base body, and leaves its clothes alone (needs the installed Local method)', () => {
  expect(execFileSync(gen3d, ['-I', '-B', fileURLToPath(new URL('./torso_test.py', import.meta.url))], { encoding: 'utf8' })).toContain('torso: ok');
});
it.skipIf(!existsSync(gen3d))('puts freckles, scars, scales and the rest where the words say, and lets the muscles stand out by them (needs the installed Local method)', () => {
  expect(execFileSync(gen3d, ['-I', '-B', fileURLToPath(new URL('./skinmarks_test.py', import.meta.url))], { encoding: 'utf8' })).toContain('skinmarks: ok');
});
it.skipIf(!existsSync(gen3d))('prepares object views, falls back when the graphics memory runs out, and paints only what a view sees (needs the installed Local method)', () => {
  execFileSync(gen3d, ['-I', '-B', fileURLToPath(new URL('./local_pipeline_test.py', import.meta.url))], { stdio: 'pipe', env: { ...process.env, TW_REQUIRE_VISION: '1' } });
});
it.skipIf(!existsSync(gen3d))('draws the example drawing again, pixel for pixel, from the script beside it (needs the installed Local method)', async () => {
  const from = fileURLToPath(new URL('../py/face/drawn/examples/', import.meta.url));
  const again = path.join(root, 'again.webp');
  execFileSync(gen3d, ['-I', '-B', path.join(from, 'lamp-keeper.drawing.py'), again]);
  const compare = 'import sys, numpy as np; from PIL import Image; a, b = (np.asarray(Image.open(p).convert("RGB")) for p in sys.argv[1:]); print(a.shape == b.shape and bool((a == b).all()))';
  expect(execFileSync(gen3d, ['-I', '-c', compare, path.join(from, 'lamp-keeper.webp'), again], { encoding: 'utf8' }).trim()).toBe('True');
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
    expect(spec.drawing).toBe(await fs.realpath(path.join(root, 'reference.png')));
    stop.abort();
    throw new Error('Interrupted');
  };
  await fs.writeFile(path.join(root, 'reference.png'), 'fixture');
  await expect(runAssetTool('generate_asset', { name: 'cup', method: 'local', kind: 'prop', drawing: 'reference.png' }, { ...opts, run: vi.fn(), signal: stop.signal })).rejects.toThrow('Interrupted');
  expect(await fs.readdir(root)).not.toContain('assets');
});

it('exercises install, status and removal through the CLI with a fake terminal', async () => {
  const io = { cwd: root, out: vi.fn(), err: vi.fn(), confirm: vi.fn(async () => true), toolkit: options() };
  expect(await cli(['local', 'install'], io)).toBe(0);
  expect(io.err).toHaveBeenCalledWith(expect.stringContaining('DINOv3 License'));
  expect(await cli(['local', 'status'], io)).toBe(0);
  expect(io.out).toHaveBeenCalledWith(expect.stringContaining('Local 3D installed.'));
  expect(await cli(['local', 'uninstall'], io)).toBe(0);
  expect(io.confirm).toHaveBeenCalledTimes(2);
  expect(await fs.readdir(root)).toEqual([]);
});

it('routes the CLI code method to a drawing sheet and protects pre-existing outputs', async () => {
  const opts = options();
  const sheet = { what: 'an owl', body: { torso: { front: { ellipse: [0, -25, 20, 22] } } } };
  await fs.writeFile(path.join(root, 'owl.json'), JSON.stringify(sheet));
  const run = vi.fn<NonNullable<ToolkitOptions['run']>>(async ({ kind, job }) => {
    expect(kind).toBe('tw_face');
    expect(job.args).toMatchObject({ sheet });
    await fs.writeFile(String(job.glb), 'fake owl');
    return { report: {}, log: '' };
  });
  const io = { cwd: root, out: vi.fn(), err: vi.fn(), confirm: null, toolkit: { ...opts, run } };
  const args = ['generate', 'owl', '--kind', 'character', '--method', 'code', '--sheet', 'owl.json'];
  expect(await cli(args, io)).toBe(0);
  expect(await fs.readFile(path.join(root, 'assets/models/owl.glb'), 'utf8')).toBe('fake owl');
  expect(await cli(args, io)).toBe(1);
  expect(io.err).toHaveBeenCalledWith(expect.stringContaining('already exists'));
  expect(run).toHaveBeenCalledOnce();
});

it('reports when a rig or surface cannot be reduced to the requested target', async () => {
  const opts = options();
  opts.run = async ({ kind, job }) => {
    if (kind === 'tw_generate') await fs.writeFile(String(job.glb), 'source');
    else await fs.writeFile(path.join(String(job.out), 'rig-lod0.glb'), 'reduced');
    return { report: { before: 5000, budget: 1000, lods: [{ triangles: 1150 }] }, log: '' };
  };
  const result = await runAssetTool('generate_asset', { name: 'rig', method: 'code', kind: 'character', prompt: 'an elf', triangles: 1000 }, opts);
  expect(result.text).toContain('Baked levels 1150. LOD 0 exceeds its target of 1000 triangles.');
});

describe('a local character', () => {
  const facts = { triangles: 100319, bones: 55, shapes: 52, clips: ['idle', 'walk', 'run'], mouthPoses: 710, mouthPokes: 0, wrong: [] as string[], face: { jawWidth: 1.04, neck: 1.1 } };
  const input = { name: 'ann', kind: 'character', method: 'local', prompt: 'a woman with short hair, wearing a coat', seed: 7 };
  let done: string[];
  let prompt: string;

  /** The worker's three goes and Blender's jobs, faked: they only leave the files the next one needs. */
  const person = async (given: Partial<typeof facts> = {}): Promise<ToolkitOptions> => {
    const opts = options();
    opts.local!.ask = async () => true;
    await runAssetTool('install_local_3d', {}, opts);
    done = [];
    prompt = input.prompt;
    opts.local!.worker = async ([script, stage, job]) => {
      done.push(`${script} ${stage}`);
      const spec = JSON.parse(await fs.readFile(job!, 'utf8')) as { out: string; prompt: string; seed: number };
      expect(spec).toMatchObject({ prompt, seed: 7 });
      if (stage === 'forms') {
        await fs.mkdir(path.join(spec.out, 'body'), { recursive: true });
        await fs.writeFile(path.join(spec.out, 'body/job.json'), '{}');
      }
      if (stage === 'check') await fs.writeFile(path.join(spec.out, 'facts.json'), JSON.stringify({ ...facts, ...given }));
    };
    opts.run = async ({ kind, job }) => {
      done.push([kind, job.step, job.part && path.basename(path.dirname(String(job.part)))].filter(Boolean).join(' '));
      if (kind === 'slim_blender') {
        for (const i of (job.lods as number[]).keys()) await fs.writeFile(path.join(String(job.out), `${String(job.name)}-lod${i}.glb`), 'level');
        return { report: { before: 1, budget: 1, lods: (job.lods as number[]).map(() => ({ triangles: 1 })) }, log: '' };
      }
      if (job.step === 'reshape') expect(await fs.readFile(String(job.model), 'utf8')).toBe('person');
      if (job.step !== 'thin') await fs.writeFile(String(job.glb), job.step === 'reshape' ? JSON.stringify(job.face) : 'person');
      return { report: { mouthPoses: 710, mouthPokes: 0 }, log: '' };
    };
    return opts;
  };
  const models = (file: string) => path.join(root, 'assets/models', file);

  it('goes through every step in order and keeps its face sliders', async () => {
    const opts = await person();
    const made = await runAssetTool('generate_asset', { ...input, lods: [1] }, opts);
    expect(done).toEqual(['person.py forms', 'tw_person thin body', 'person.py paint', 'tw_person finish', 'person.py check']);
    expect(made.files).toEqual(['assets/models/ann.glb', 'assets/models/ann.recipe.json']);
    expect(made.text).toContain('0 of 710 mouth poses');
    const recipe = (await runAssetTool('read_model_recipe', { model: 'assets/models/ann.glb' }, opts)).text;
    expect(recipe).toContain('face.jawWidth = 1.04');
    expect(recipe).not.toMatch(/face\.neck|skin\.|kind/);

    // a second change starts from the first file again and remembers the first change
    await runAssetTool('edit_model', { model: 'assets/models/ann.glb', changes: { 'face.jawWidth': 1.1 } }, opts);
    const second = await runAssetTool('edit_model', { model: 'assets/models/ann-v2.glb', changes: { 'face.noseScale': 1.05 } }, opts);
    expect(second.files[0]).toBe('assets/models/ann-v3.glb');
    expect(JSON.parse(await fs.readFile(models('ann-v3.glb'), 'utf8'))).toEqual({ jawWidth: 1.1, noseScale: 1.05 });
    await expect(runAssetTool('edit_model', { model: 'assets/models/ann.glb', changes: { 'face.jawWidth': 99 } }, opts)).rejects.toThrow(/must be from/);
    await fs.rm(models('ann.glb'));
    await expect(runAssetTool('edit_model', { model: 'assets/models/ann-v3.glb', changes: { 'face.jawWidth': 1 } }, opts)).rejects.toThrow(/ann\.glb is missing/);
  });

  it('works through the CLI, and has no sliders once reduced', async () => {
    const opts = await person();
    const io = { cwd: root, out: vi.fn(), err: vi.fn(), confirm: null, toolkit: { ...opts, timeoutMs: undefined } };
    const args = ['generate', 'ann', '--kind', 'character', '--method', 'local', '--prompt', input.prompt, '--seed', '7', '--lods', '1'];
    expect(await cli([...args, '--triangles', '20000'], io), String(io.err.mock.calls)).toBe(0);
    expect(done.at(-1)).toBe('slim_blender');
    expect((await fs.readdir(path.join(root, 'assets/models'))).sort()).toEqual(['ann-slim.json', 'ann.glb']);
  });

  it('makes a base body from words only, through the tool and the CLI, and remembers that it is one', async () => {
    const opts = await person();
    const seen: unknown[] = [];
    const worker = opts.local!.worker!;
    opts.local!.worker = async (args, more) => {
      seen.push(JSON.parse(await fs.readFile(args[2]!, 'utf8')).base);
      await worker(args, more);
    };
    await expect(runAssetTool('generate_asset', { ...input, base: true }, opts)).rejects.toThrow(/Leave the clothes out/);
    await expect(runAssetTool('generate_asset', { ...input, prompt: 'a 16 year old man', base: true }, opts)).rejects.toThrow(/adults only/);
    await fs.writeFile(path.join(root, 'photo.png'), 'fixture');
    await expect(runAssetTool('generate_asset', { ...input, prompt: 'a man', drawing: 'photo.png', base: true }, opts)).rejects.toThrow(/words only/);
    expect(seen).toEqual([]);
    prompt = 'a 40 year old woman with short hair';
    const io = { cwd: root, out: vi.fn(), err: vi.fn(), confirm: null, toolkit: { ...opts, timeoutMs: undefined } };
    expect(await cli(['generate', 'ann', '--kind', 'character', '--method', 'local', '--prompt', prompt, '--seed', '7', '--lods', '1', '--base'], io), String(io.err.mock.calls)).toBe(0);
    expect(seen).toEqual([true, true, true]);
    expect(JSON.parse(await fs.readFile(models('ann.recipe.json'), 'utf8')).input).toMatchObject({ prompt, base: true });
  });

  it('saves nothing when a mouth pose pokes through', async () => {
    const opts = await person({ mouthPokes: 3, wrong: ['3 mouth poses poke through'] });
    await expect(runAssetTool('generate_asset', input, opts)).rejects.toThrow(/3 mouth poses poke through.*another seed/);
    expect(await fs.readdir(root)).not.toContain('assets');
  });
});
