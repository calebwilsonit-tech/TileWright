import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cli, type CliIo } from './cli';
import { commitFiles, restoreBackup } from './commit';
import type { BlenderJob } from './run';
import { isModelName, visibleText } from './specs';
import { planModelScript, runAssetTool, type ToolkitOptions } from './toolkit';

/** Regression tests for what a review found: kept files, overwriting, the command line's walls, the installed link, device names. */

let root: string;
let outside: string;
let jobs: BlenderJob[];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-safety-'));
  outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-safety-outside-'));
  jobs = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

const report = { objects: [], materials: [], totals: { triangles: 12 }, warnings: [] };
const fake: NonNullable<ToolkitOptions['run']> = async (job) => {
  jobs.push(job);
  if (job.kind === 'tw_model') await fs.writeFile(job.job.glb as string, 'new glb');
  return { report: job.kind === 'tw_render' ? { device: 'CPU' } : report, log: '' };
};
const opts = (): ToolkitOptions => ({ root, run: fake, previewDir: path.join(root, 'previews') });

const put = async (rel: string, text: string | Buffer): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await fs.writeFile(path.join(root, rel), text);
};
const read = (rel: string): Promise<string> => fs.readFile(path.join(root, rel), 'utf8');
const listed = async (rel: string): Promise<string[]> => (await fs.readdir(path.join(root, rel))).sort();

/** A GLB holding nothing but its JSON chunk. */
function glb(json: unknown): Buffer {
  const text = Buffer.from(JSON.stringify(json));
  const chunk = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, ' ')]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + chunk.length, 8);
  head.writeUInt32LE(chunk.length, 12);
  head.write('JSON', 16);
  return Buffer.concat([head, chunk]);
}

describe('files the project keeps from AIs', () => {
  beforeEach(async () => {
    await put('project.json', JSON.stringify({ assistantDeny: ['private/**'] }));
    await put('private/m.glb', glb({}));
    await put('private/photo.png', 'png');
  });

  it('are not rendered or checked, whatever way they are named', async () => {
    for (const model of ['private/m.glb', './private/m.glb', 'private\\m.glb', path.join(root, 'private/m.glb'), 'PRIVATE/m.glb']) {
      for (const tool of ['render_model', 'check_model']) await expect(runAssetTool(tool, { model }, opts()), `${tool} ${model}`).rejects.toThrow(/kept from the assistant|no file/);
    }
    await expect(runAssetTool('check_model', { model: 'open/../private/m.glb' }, opts())).rejects.toThrow(/not allowed/);
    expect(jobs).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('are not reached through a link', async () => {
    await fs.symlink(path.join(root, 'private'), path.join(root, 'open'));
    await expect(runAssetTool('render_model', { model: 'open/m.glb' }, opts())).rejects.toThrow(/kept from the assistant/);
    expect(jobs).toEqual([]);
  });

  it('are not pulled in by a model that points at them', async () => {
    await put('assets/a.glb', glb({ images: [{ uri: '../private/photo.png' }] }));
    await put('assets/b.gltf', JSON.stringify({ buffers: [{ uri: '..%2Fprivate%2Fphoto.png' }] }));
    await put('assets/c.glb', glb({ images: [{ uri: `file://${root}/private/photo.png` }] }));
    await put('assets/d.gltf', JSON.stringify({ images: [{ uri: path.join(outside, 'x.png') }] }));
    // a name that says GLB over text Blender would read as glTF
    await put('assets/e.glb', JSON.stringify({ images: [{ uri: '../private/photo.png' }] }));
    for (const model of ['a.glb', 'b.gltf', 'c.glb', 'd.gltf', 'e.glb']) await expect(runAssetTool('render_model', { model: `assets/${model}` }, opts()), model).rejects.toThrow(/model (uses|points)/);
    expect(jobs).toEqual([]);
    await put('assets/ok.glb', glb({ images: [{ uri: 'data:image/png;base64,AAAA' }, { uri: 'skin.png' }] }));
    await expect(runAssetTool('render_model', { model: 'assets/ok.glb' }, opts())).resolves.toBeTruthy();
  });

  it('count what the editor adds, and stop everything when the list cannot be read', async () => {
    await put('assets/a.glb', glb({}));
    await expect(runAssetTool('check_model', { model: 'assets/a.glb' }, { ...opts(), deny: ['assets/**'] })).rejects.toThrow(/kept from/);
    await put('project.json', '{ damaged');
    await expect(runAssetTool('check_model', { model: 'assets/a.glb' }, opts())).rejects.toThrow(/damaged/);
    expect(jobs).toEqual([]);
  });

  it('are not written over by a model script', async () => {
    await expect(runAssetTool('run_model_script', { name: 'm', script: 'x', replace: true }, { ...opts(), deny: ['assets/models/m.*'] })).rejects.toThrow(/kept from/);
    expect(jobs).toEqual([]);
  });
});

describe('replacing a model', () => {
  const make = (more: object = {}, options: ToolkitOptions = opts()) => runAssetTool('run_model_script', { name: 'crate', script: 'new script', ...more }, options);

  it('asks for "replace" when only the script is there', async () => {
    await put('assets/models/crate.blender.py', 'mine, not to be lost');
    await expect(make()).rejects.toThrow(/already a model.*crate\.blender\.py/);
    expect(await read('assets/models/crate.blender.py')).toBe('mine, not to be lost');
    expect(jobs).toEqual([]);
  });

  it('does not ask for "replace" to write the same script again', async () => {
    await put('assets/models/crate.blender.py', 'new script');
    expect((await planModelScript('crate', opts(), 'new script')).files[1]).toMatchObject({ exists: true, same: true });
    await expect(make()).resolves.toBeTruthy();
    await expect(make()).rejects.toThrow(/already a model.*crate\.glb\)/);
  });

  it('keeps what it replaced, and puts it back on request', async () => {
    await put('assets/models/crate.glb', 'old glb');
    await put('assets/models/crate.blender.py', 'old script');
    const res = await make({ replace: true });
    expect(res.text).toContain(`asset-backups/${res.backup}`);
    expect(await read('assets/models/crate.glb')).toBe('new glb');
    await restoreBackup(root, res.backup!);
    expect(await read('assets/models/crate.glb')).toBe('old glb');
    expect(await read('assets/models/crate.blender.py')).toBe('old script');
    await expect(restoreBackup(root, res.backup!)).rejects.toThrow(/not there/);
  });

  it('undoes a new model by taking it away, but not once it has been edited', async () => {
    const res = await make();
    await put('assets/models/crate.blender.py', 'edited by hand since');
    await expect(restoreBackup(root, res.backup!)).rejects.toThrow(/has changed/);
    expect(await listed('assets/models')).toEqual(['crate.blender.py', 'crate.glb']);
    await put('assets/models/crate.blender.py', 'new script');
    await restoreBackup(root, res.backup!);
    expect(await listed('assets/models')).toEqual([]);
    await expect(restoreBackup(root, '../../etc')).rejects.toThrow(/no such backup/);
  });

  it('changes nothing when the script cannot be written', async () => {
    await put('assets/models/crate.glb', 'old glb');
    await fs.mkdir(path.join(root, 'assets/models/crate.blender.py'));
    await expect(make({ replace: true })).rejects.toThrow(/Nothing was changed/);
    expect(await read('assets/models/crate.glb')).toBe('old glb');
    expect(await listed('assets/models')).toEqual(['crate.blender.py', 'crate.glb']);
  });

  it('puts the files back when one of them cannot be moved into place', async () => {
    await put('a.glb', 'old a');
    await put('b.py', 'old b');
    const rename = fs.rename.bind(fs);
    let calls = 0;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (++calls === 2) throw new Error('disk full');
      await rename(from, to);
    });
    await expect(commitFiles(root, [{ to: path.join(root, 'a.glb'), text: 'new a' }, { to: path.join(root, 'b.py'), text: 'new b' }], 'x')).rejects.toThrow(/Nothing was changed.*disk full/);
    expect(await read('a.glb')).toBe('old a');
    expect(await read('b.py')).toBe('old b');
    expect((await fs.readdir(root)).filter((f) => f.includes('tw-new'))).toEqual([]);
  });

  it('says what a script would write before it runs', async () => {
    await put('assets/models/crate.blender.py', 'x');
    await put('assets/models/crate-lod1.glb', 'x');
    expect(await planModelScript('crate', opts())).toEqual({
      files: [
        { path: 'assets/models/crate.glb', exists: false },
        { path: 'assets/models/crate.blender.py', exists: true },
      ],
      others: ['assets/models/crate-lod1.glb'],
    });
  });

  it('runs only scripts that read the way they are written', async () => {
    await expect(make({ script: '# coding: utf-7\n# +AAo-import os' })).rejects.toThrow(/encoding "utf-7"/);
    await expect(make({ script: '#!/usr/bin/python\n# -*- coding: utf-8 -*-\n' })).resolves.toBeTruthy();
    expect(visibleText('a\u202Eb\rc\u200B\td\u{E0041}')).toBe('a⟨U+202E⟩b\nc⟨U+200B⟩\td⟨U+E0041⟩');
  });
});

describe('names Windows keeps for devices', () => {
  it('cannot be model names', async () => {
    for (const name of ['CON', 'con', 'nul', 'COM1', 'lpt9', 'Aux', 'PRN']) {
      expect(isModelName(name), name).toBe(false);
      await expect(runAssetTool('run_model_script', { name, script: 'x' }, opts()), name).rejects.toThrow(/not valid[\s\S]*Windows/);
    }
    for (const name of ['console', 'con-crete', 'com10', 'nullable']) expect(isModelName(name), name).toBe(true);
    expect(jobs).toEqual([]);
  });
});

describe('the walls of the command line', () => {
  let project: string;
  beforeEach(async () => {
    project = path.join(root, 'game');
    await put('game/crate.blender.py', 'print(1)');
    await put('game/a.glb', glb({}));
    await fs.writeFile(path.join(outside, 'secret.py'), 'token = 1');
  });
  const call = async (argv: string[], confirm: CliIo['confirm'] = null, toolkit: Partial<ToolkitOptions> = {}): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await cli(argv, { out: (l) => out.push(l), err: (l) => err.push(l), confirm, cwd: root, toolkit: { run: fake, ...toolkit } });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('reads no script outside --project', async () => {
    for (const script of [path.join(outside, 'secret.py'), '../x.py', path.join('game', '..', 'loose.py')]) {
      const r = await call(['run', script, '--name', 'a', '--project', 'game'], async () => true);
      expect(r.code, script).toBe(1);
      expect(r.err, script).toMatch(/outside the project/);
      expect(r.err).not.toContain('token');
    }
    expect(jobs).toEqual([]);
  });

  it('writes no previews outside --project', async () => {
    for (const out of [outside, 'previews', 'game/../previews']) {
      const r = await call(['render', 'a.glb', '--project', 'game', '--out', out]);
      expect(r.err, out).toMatch(/outside the project/);
    }
    expect(jobs).toEqual([]);
    expect((await call(['render', 'a.glb', '--project', 'game', '--out', 'game/previews'])).code).toBe(0);
  });

  it.skipIf(process.platform === 'win32')('writes no preview through a link', async () => {
    await fs.mkdir(path.join(project, 'p'));
    await fs.symlink(path.join(outside, 'target.png'), path.join(project, 'p', 'left.png'));
    const r = await call(['render', 'a.glb', '--project', 'game', '--out', 'game/p']);
    expect(r.err).toContain('is a link');
    expect(jobs).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('writes no picture of a pose or a moment through a link', async () => {
    await fs.mkdir(path.join(project, 'p'));
    await put('game/open.json', JSON.stringify({ open: { jawOpen: 1 } }));
    for (const [name, ...more] of [['front-3', '--clip', 'walk'], ['front-open', '--poses', 'game/open.json'], ['front-open-12', '--poses', 'game/open.json', '--clip', 'walk', '--moments', '12']] as string[][]) {
      const link = path.join(project, 'p', `${name}.png`);
      await fs.symlink(path.join(outside, 'target.png'), link);
      const r = await call(['render', 'a.glb', '--project', 'game', '--out', 'game/p', '--angles', 'front', ...more]);
      expect(r.err, name).toContain(`"${name}.png" in the output folder is a link`);
      await fs.rm(link);
    }
    expect(jobs).toEqual([]);
    // a link that is not written to is none of its business
    await fs.symlink(path.join(outside, 'target.png'), path.join(project, 'p', 'front.png'));
    expect((await call(['render', 'a.glb', '--project', 'game', '--out', 'game/p', '--angles', 'front', '--clip', 'walk'])).code).toBe(0);
  });

  it('shows what a script is given and writes before asking', async () => {
    const r = await call(['run', 'game/crate.blender.py', '--project', 'game', '--arg', 'seed=7'], async () => false);
    expect(r.err).toContain('"seed": "7"');
    expect(r.err).toContain('assets/models/crate.glb (new)');
  });

  it('downloads nothing without the person, by either command', async () => {
    const install = { env: { TILEWRIGHT_BLENDER_DIR: path.join(outside, 'none') } as NodeJS.ProcessEnv, install: { fetch: vi.fn(async () => Promise.reject(new Error('no network in tests'))) as unknown as typeof fetch } };
    for (const argv of [['install'], ['call', 'install_blender']]) {
      const r = await call(argv, null, install);
      expect(r.code).toBe(1);
      expect(r.err).toContain('--allow-download');
      expect((await call(argv, async () => false, install)).err).toContain('Not downloaded.');
    }
    expect(install.install.fetch).not.toHaveBeenCalled();
    expect((await call(['call', 'install_blender', '--allow-download'], null, install)).err).not.toContain('permission');
  });

  it('can undo what "run" replaced', async () => {
    await put('game/assets/models/crate.glb', 'old glb');
    const r = await call(['run', 'game/crate.blender.py', '--project', 'game', '--replace', '--allow-run']);
    const id = /asset-backups\/([A-Za-z0-9_-]+)/.exec(r.out)![1]!;
    expect((await call(['undo', id, '--project', 'game'])).code).toBe(0);
    expect(await read('game/assets/models/crate.glb')).toBe('old glb');
  });
});

describe('the installed command', () => {
  // npm links "bin" without the extension: the program has to run by that name too
  it.skipIf(process.platform === 'win32')('works through a link with no extension', async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pack = path.join(root, 'pack');
    await fs.mkdir(path.join(pack, 'bin'), { recursive: true });
    await fs.mkdir(path.join(root, '.bin'), { recursive: true });
    await fs.copyFile(path.join(here, '..', 'bin', 'tilewright-assets.mjs'), path.join(pack, 'bin', 'tilewright-assets.mjs'));
    await build({ entryPoints: [path.join(here, 'cli.ts')], bundle: true, platform: 'node', format: 'esm', outfile: path.join(pack, 'dist', 'cli.mjs'), logLevel: 'silent' });
    const link = path.join(root, '.bin', 'tilewright-assets');
    await fs.symlink(path.join(pack, 'bin', 'tilewright-assets.mjs'), link);
    const { stdout } = await promisify(execFile)(process.execPath, [link, 'help']);
    expect(stdout).toContain('make, check and look at 3D models');
    await expect(promisify(execFile)(process.execPath, [link, 'nonsense'])).rejects.toMatchObject({ code: 1 });
  });
});

describe('a folder inside a project', () => {
  beforeEach(async () => {
    await put('project.json', JSON.stringify({ assistantDeny: ['private/**'] }));
    await put('private/unreleased.glb', glb({}));
    await put('assets/a.glb', glb({}));
  });

  it('does not lift what the project keeps, when the tools are pointed at it', async () => {
    const inside = { ...opts(), root: path.join(root, 'private') };
    await expect(runAssetTool('check_model', { model: 'unreleased.glb' }, inside)).rejects.toThrow(/kept from the assistant/);
    await expect(runAssetTool('render_model', { model: 'unreleased.glb' }, inside)).rejects.toThrow(/kept from the assistant/);
    await expect(runAssetTool('run_model_script', { name: 'x', script: 'x' }, inside)).rejects.toThrow(/kept from the assistant/);
    // nor with an empty project file of its own put there
    await put('private/project.json', '{}');
    await expect(runAssetTool('check_model', { model: 'unreleased.glb' }, inside)).rejects.toThrow(/kept from the assistant/);
    expect(jobs).toEqual([]);
    await expect(runAssetTool('check_model', { model: 'a.glb' }, { ...opts(), root: path.join(root, 'assets') })).resolves.toBeTruthy();
  });
});

describe('every picture the command line writes', () => {
  const call = async (argv: string[]): Promise<{ code: number; err: string }> => {
    const err: string[] = [];
    const code = await cli(argv, { out: () => undefined, err: (l) => err.push(l), confirm: null, cwd: root, toolkit: { run: fake } });
    return { code, err: err.join('\n') };
  };
  beforeEach(async () => {
    await put('a.glb', glb({}));
    await put('project.json', JSON.stringify({ assistantDeny: ['previews/front.png', 'left.png'] }));
  });

  it('obeys what the project keeps, in a folder of its own and in the project folder itself', async () => {
    for (const argv of [['--out', 'previews', '--angles', 'front'], ['--out', '.', '--angles', 'left'], ['--out', root], ['--out', 'previews']]) {
      const r = await call(['render', 'a.glb', ...argv]);
      expect(r.err, argv.join(' ')).toMatch(/kept from the assistant/);
    }
    expect(jobs).toEqual([]);
  });

  it('obeys it for the pictures of poses and moments too, by the command and by "call"', async () => {
    await put('project.json', JSON.stringify({ assistantDeny: ['previews/front-6.png', 'previews/left-open.png', 'previews/top-open-2.png'] }));
    await put('open.json', JSON.stringify({ open: { jawOpen: 1 } }));
    for (const argv of [['--angles', 'front', '--clip', 'walk'], ['--angles', 'rear,left', '--poses', 'open.json'], ['--angles', 'top', '--poses', 'open.json', '--clip', 'walk', '--moments', '2']]) {
      expect((await call(['render', 'a.glb', '--out', 'previews', ...argv])).err, argv.join(' ')).toMatch(/kept from the assistant/);
    }
    expect((await call(['call', 'render_model', JSON.stringify({ model: 'a.glb', angles: ['front'], clip: 'walk' }), '--out', 'previews'])).err).toMatch(/kept from the assistant/);
    expect(jobs).toEqual([]);
    // the names that are kept are not written by these
    for (const argv of [['--angles', 'front', '--clip', 'walk', '--moments', '5'], ['--angles', 'left'], ['--angles', 'top', '--poses', 'open.json']]) {
      expect((await call(['render', 'a.glb', '--out', 'previews', ...argv])).code, argv.join(' ')).toBe(0);
    }
  });

  it('writes into the project folder itself when nothing there is kept, and not with a damaged project file', async () => {
    expect((await call(['render', 'a.glb', '--out', '.', '--angles', 'rear'])).code).toBe(0);
    await put('project.json', '{ damaged');
    expect((await call(['render', 'a.glb', '--out', '.', '--angles', 'rear'])).err).toContain('damaged');
  });

  it('takes --arg only as key=value', async () => {
    await put('s.blender.py', 'x');
    const r = await call(['run', 's.blender.py', '--arg', 'bareFlag', '--allow-run']);
    expect(r.err).toContain('key=value, not "bareFlag"');
    expect(jobs).toEqual([]);
  });
});

describe('a project reached through a link', () => {
  it.skipIf(process.platform === 'win32')('names the files it made from inside the project', async () => {
    const link = path.join(outside, 'link');
    await fs.symlink(root, link);
    const res = await runAssetTool('run_model_script', { name: 'sym', script: 'x' }, { root: link, run: fake });
    expect(res.files).toEqual(['assets/models/sym.glb', 'assets/models/sym.blender.py']);
    expect(res.text).not.toContain('..');
  });
});
