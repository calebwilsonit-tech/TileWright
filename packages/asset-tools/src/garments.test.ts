import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readGarment } from '../../runtime/src/render3d/garment';
import { cli, type CliIo } from './cli';
import type { BlenderJob } from './run';
import { runAssetTool, type ToolkitOptions } from './toolkit';

/** An empty GLB: "glTF", 2, its length, and "{}  " as its JSON. */
const GLB = Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 24, 0, 0, 0, 4, 0, 0, 0, 0x4a, 0x53, 0x4f, 0x4e, 0x7b, 0x7d, 0x20, 0x20]);

let root: string;
let jobs: BlenderJob[];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-garments-test-'));
  jobs = [];
  await fs.mkdir(path.join(root, 'assets/models'), { recursive: true });
  for (const n of ['man', 'woman']) await fs.writeFile(path.join(root, `assets/models/${n}.glb`), GLB);
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

/** Stands in for Blender: writes the files a garment is made of. */
const fake: NonNullable<ToolkitOptions['run']> = async (job) => {
  jobs.push(job);
  if (job.kind === 'tw_face') {
    await fs.writeFile(job.job.glb as string, GLB);
    return { report: { objects: [], materials: [], totals: { triangles: 12 }, warnings: [] }, log: '' };
  }
  const { folder, garments } = job.job as { folder: string; garments: { name: string; kind: string }[] };
  const [{ name, kind }] = garments as [{ name: string; kind: string }];
  if (kind === 'shorts') throw new Error('The cloth would not come to rest on this body.');
  const files = ['', '-lod1', '-lod2'].map((s, i) => ({ file: `${name}${s}.glb`, triangles: 6000 >> i, texture: 2048 >> i }));
  for (const f of files) await fs.writeFile(path.join(folder, f.file), `${kind} ${jobs.length}`);
  return { report: { garments: [{ name, layer: 30, slot: 'top', lift: 0, regions: ['torso'], style: 'realistic', joints: { hips: [0, 900, 0] }, files }] }, log: '' };
};
const run = (tool: string, input: unknown) => runAssetTool(tool, input, { root, run: fake });
const man = 'assets/models/man.glb', woman = 'assets/models/woman.glb', tee = 'assets/garments/tee.garment.json';
const kept = async (file = tee): Promise<{ fits: { body: string; model: string }[]; recipe: Record<string, unknown> }> => JSON.parse(await fs.readFile(path.join(root, file), 'utf8'));

describe('garments', () => {
  it('are made for each body, kept with what they were made from, and listed', async () => {
    expect((await run('list_garments', {})).text).toMatch(/no garments yet/);
    const res = await run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [man, woman, './assets/models/man.glb'], colour: '#aa2222', seed: 4 });
    expect(jobs.map((j) => (j.job.garments as unknown[])[0])).toEqual(['tee.man', 'tee.woman'].map((name) => ({ name, kind: 't-shirt', seed: 4, options: { colour: '#aa2222' } })));
    expect(res.files).toHaveLength(7);
    const data = await kept();
    expect(data).toMatchObject({ garment: 1, name: 'tee', kind: 't-shirt', slot: 'top', layer: 30, recipe: { kind: 't-shirt', colour: '#aa2222', seed: 4 } });
    expect(data.fits.map((f) => [f.body, f.model])).toEqual([[man, 'assets/garments/tee.man.glb'], [woman, 'assets/garments/tee.woman.glb']]);
    expect((await run('list_garments', {})).text).toContain('t-shirt, slot top. Fits assets/models/man.glb (covers torso); assets/models/woman.glb');
    await expect(run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [man] })).rejects.toThrow(/already a garment/);
    // made again it is another garment, which was never made for the woman
    await run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [man], replace: true });
    expect((await kept()).fits).toHaveLength(1);
  });

  it('can be made to fit one more body from what they were made from', async () => {
    await run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [man], sleeves: 0.2 });
    await run('fit_garment', { garment: tee, bodies: [woman, man] });
    expect(jobs.at(-1)!.job.garments).toEqual([{ name: 'tee.man', kind: 't-shirt', seed: undefined, options: { sleeves: 0.2 } }]);
    expect((await kept()).fits.map((f) => f.body)).toEqual([man, woman]);
    await expect(run('fit_garment', { garment: 'assets/garments/none.garment.json', bodies: [man] })).rejects.toThrow(/no garment/);
    // its file is data somebody else may have written
    await fs.writeFile(path.join(root, tee), JSON.stringify({ ...(await kept()), recipe: { kind: 'boom' } }));
    await expect(run('fit_garment', { garment: tee, bodies: [man] })).rejects.toThrow(/not valid/);
  });

  it('are kept without any path of this computer, however their files were named', async () => {
    await fs.mkdir(path.join(root, 'art'));
    await fs.writeFile(path.join(root, 'art', 'tee.png'), 'x');
    await run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [path.join(root, 'assets', 'models', 'man.glb'), man], drawing: path.join(root, 'art', 'tee.png') });
    await run('fit_garment', { garment: path.join(root, 'assets', 'garments', 'tee.garment.json'), bodies: [path.join(root, 'assets', 'models', 'woman.glb')] });
    const text = await fs.readFile(path.join(root, tee), 'utf8');
    expect(text).not.toContain(path.basename(root));
    // and it can be worn: the runtime takes nothing but paths inside the project
    expect(readGarment(JSON.parse(text))!.fits.map((f) => f.body)).toEqual([man, woman]);
    expect((await kept()).recipe.drawing).toBe('art/tee.png');
  });

  it('say what is wrong with their name or their file before Blender is started', async () => {
    for (const name of ['CON', 'nul', 'Com1']) await expect(run('make_garment', { name, kind: 't-shirt', bodies: [man] }), name).rejects.toThrow(/Windows/);
    await fs.mkdir(path.join(root, 'assets/garments'));
    await fs.writeFile(path.join(root, tee), '{ "garment": 1, ');
    await expect(run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [man] })).rejects.toThrow(/not a readable garment.*replace/);
    await fs.mkdir(path.join(root, 'assets/garments/coat.garment.json')); // there, but no file
    await expect(run('make_garment', { name: 'coat', kind: 'jacket', bodies: [man], replace: true })).rejects.toThrow(/cannot be read/);
    expect(jobs).toEqual([]);
    await run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [man], replace: true });
    expect((await kept()).fits).toHaveLength(1);
    await fs.rm(path.join(root, 'assets/garments'), { recursive: true });
    const away = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-garments-away-'));
    try {
      await fs.symlink(away, path.join(root, 'assets/garments'), 'junction');
      await expect(run('make_garment', { name: 'tee', kind: 't-shirt', bodies: [man] })).rejects.toThrow(/outside/);
      expect(jobs).toHaveLength(1);
    } finally {
      await fs.rm(away, { recursive: true, force: true });
    }
  });

  it('are refused where something is wrong, and then nothing is written', async () => {
    await expect(run('make_garment', { name: 'a', kind: 'shorts', bodies: [man] })).rejects.toThrow(/come to rest/);
    await expect(run('make_garment', { name: 'a', kind: 'crown', bodies: [man] })).rejects.toThrow(/not valid/);
    await expect(run('make_garment', { name: '../a', kind: 't-shirt', bodies: [man] })).rejects.toThrow(/not valid/);
    await expect(run('make_garment', { name: 'a', kind: 't-shirt', bodies: ['../b.glb'] })).rejects.toThrow(/outside/);
    await expect(run('make_garment', { name: 'a', kind: 't-shirt', bodies: ['assets/models/none.glb'] })).rejects.toThrow();
    expect(await fs.readdir(path.join(root, 'assets'))).toEqual(['models']);
  });

  it('take after the style their wearer was made in', async () => {
    const sheet = { what: 'an owl', style: 'facet' };
    await run('make_character', { name: 'owl', sheet });
    await run('make_garment', { name: 'tee', kind: 't-shirt', bodies: ['assets/models/owl.glb', man] });
    expect(jobs.slice(-2).map((j) => [j.job.style, j.job.wearer === null])).toEqual([[null, false], [null, true]]);
    await run('make_garment', { name: 'flat', kind: 't-shirt', bodies: [man], style: { shading: { kind: 'flat' } } });
    expect(jobs.at(-1)!.job).toMatchObject({ style: { shading: { kind: 'flat' } }, wearer: null });
  });

  it('can be made from the command line', async () => {
    const said: string[] = [];
    const io: CliIo = { out: (s) => said.push(s), err: (s) => said.push(s), confirm: null, cwd: root, toolkit: { run: fake } };
    expect(await cli(['garment', 'tee', '--kind', 't-shirt', '--body', man, '--body', woman, '--project', root], io)).toBe(0);
    expect((await kept()).fits).toHaveLength(2);
    expect(await cli(['garments', '--project', root], io)).toBe(0);
    expect(said.join('\n')).toContain('slot top');
  });
});
