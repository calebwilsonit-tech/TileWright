import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { blenderStatus } from './install';
import { CHARACTER_STYLES } from './recipe';
import { runAssetTool } from './toolkit';

/** The real thing: only where the managed Blender (or TILEWRIGHT_BLENDER) is there. Nothing is downloaded by a test. */
const installed = (await blenderStatus()).installed;

/** What a GLB says it holds. */
async function glb(file: string): Promise<{ animations?: { name: string }[]; skins?: { joints: number[] }[]; nodes: { name: string }[] }> {
  const bytes = await fs.readFile(file);
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
}

/** A character with a body has its clips and the one skeleton, whatever it looks like. */
async function whole(file: string, what: string, bones = 55): Promise<void> {
  const { animations, skins, nodes } = await glb(file);
  expect(animations?.map((a) => a.name).sort(), what).toEqual(['idle', 'run', 'walk']);
  const joints = new Set(skins!.flatMap((s) => s.joints.map((j) => nodes[j]!.name)));
  expect(joints.size, what).toBe(bones);
  for (const name of ['hips', 'upperChest', 'head', 'jaw', 'leftEye']) expect(joints, what).toContain(name);
}

/** Runs the jobs, a few Blenders at a time. */
async function abreast<T>(jobs: T[], run: (job: T) => Promise<void>): Promise<void> {
  const queue = [...jobs];
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await run(job);
  }));
}

describe.skipIf(!installed)('with a real Blender', () => {
  it('runs a script, exports a GLB, measures it and renders it', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-real-'));
    try {
      const script = `
import bpy
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
bpy.context.object.name = "crate"
print("TW: hello")
`;
      const made = await runAssetTool('run_model_script', { name: 'crate', script }, { root });
      expect(made.text).toContain('TW: hello');
      expect(made.report!.totals.triangles).toBe(12);
      expect(made.report!.objects[0]).toMatchObject({ name: 'crate', origin: [0, 0.5, 0], openEdges: 0, nonManifoldEdges: 0 });
      // one untouched cube is called out, and it has no material yet
      expect(made.report!.warnings.join(' ')).toMatch(/primitives/);
      expect(made.report!.warnings.join(' ')).toMatch(/no material/);

      const checked = await runAssetTool('check_model', { model: 'assets/models/crate.glb', maxTriangles: 4 }, { root });
      expect(checked.report!.warnings.join(' ')).toMatch(/over the budget/);

      const shot = await runAssetTool('render_model', { model: 'assets/models/crate.glb', angles: ['front-left'], width: 160, height: 160, backfaces: true, closeup: { at: [0, 0.5, 0], radius: 1 } }, { root, previewDir: path.join(root, 'previews') });
      expect((await fs.stat(shot.images[0]!.path)).size).toBeGreaterThan(1000);

      await expect(runAssetTool('run_model_script', { name: 'bad', script: 'raise RuntimeError("boom")' }, { root })).rejects.toThrow(/boom/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 300_000);

  it('makes every example character from its sheet, whole and with all 52 face shapes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-examples-'));
    const from = fileURLToPath(new URL('../py/face/drawn/examples', import.meta.url));
    try {
      await fs.copyFile(path.join(from, 'lamp-keeper.webp'), path.join(root, 'lamp-keeper.webp'));
      const names = (await fs.readdir(from)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
      expect(names.length).toBeGreaterThan(5);
      const make = async (name: string): Promise<void> => {
        const sheet = JSON.parse(await fs.readFile(path.join(from, `${name}.json`), 'utf8')) as object;
        const { report } = await runAssetTool('make_character', { name, sheet, ...('frame' in sheet ? { drawing: `${name}.webp` } : {}) }, { root });
        expect(report!.face, name).toMatchObject({ shapes: 52, wrong: [] });
        expect(report!.warnings.join(' '), name).not.toMatch(/already pulled|no material|no UVs/);
        expect(report!.totals.triangles, name).toBeLessThan(50_000);
        await whole(path.join(root, `assets/models/${name}.glb`), name);
      };
      await abreast(names, make);
      // the model made from the drawing covers the drawing
      const { text } = await runAssetTool('compare_drawing', { model: 'assets/models/lamp-keeper.glb' }, { root, previewDir: path.join(root, 'previews') });
      expect(Number(/"silhouette":([\d.]+)/.exec(text)![1])).toBeGreaterThan(0.95);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 300_000);

  it('gives every kind of hand and foot the same skeleton, and feet that stay on the floor', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-limbs-'));
    try {
      const pairs = [['hand', 'shoe'], ['fingers', 'boot'], ['mitten', 'bare'], ['ball', 'foot'], ['none', 'none']] as const;
      await abreast([...pairs], async ([hand, foot]) => {
        const body = {
          torso: { front: { ellipse: [0, -45, 22, 39] } },
          arms: { path: [[20, -14], [34, -40], [46, -64]], wide: [9, 7, 6], end: { kind: hand } },
          legs: { path: [[11, -80], [12, -108], [12, -136]], wide: [11, 9, 7], end: { kind: foot } },
        };
        const { report } = await runAssetTool('make_character', { name: hand, sheet: { what: 'a test figure', body } }, { root });
        expect(report!.face, `${hand} and ${foot}`).toMatchObject({ shapes: 52, wrong: [] });
        await whole(path.join(root, `assets/models/${hand}.glb`), `${hand} and ${foot}`);
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 300_000);

  it('makes every realistic person and creature, dressed, walking and with nothing wrong', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-people-'));
    try {
      await abreast([...CHARACTER_STYLES], async (style) => {
        const { text } = await runAssetTool('make_humanoid', { name: style, style, textureSize: 512 }, { root });
        expect(text, style).toMatch(/52 face blendshapes.*All checks passed/);
        await whole(path.join(root, `assets/models/${style}.glb`), style);
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 600_000);

  it('refuses a style that says something the recipe does not know, and names the place', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-style-'));
    try {
      await expect(runAssetTool('save_style', { name: 'x', style: { shading: { kind: 'oil' } } }, { root })).rejects.toThrow(/at shading\.kind/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  /** Runs a module of the recipe with Blender's own Python, which has the NumPy it needs. */
  const recipe = async (...args: string[]): Promise<string> => {
    const { executable } = await blenderStatus();
    const home = path.dirname(executable!);
    const windows = process.platform === 'win32';
    const versions = (await fs.readdir(home)).filter((d) => /^\d+\.\d+$/.test(d));
    const bin = path.join(home, versions[0] ?? '', 'python', 'bin');
    const python = (await fs.readdir(bin)).find((f) => (windows ? f === 'python.exe' : /^python3\.\d+$/.test(f)));
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' };
    return (await promisify(execFile)(path.join(bin, python!), ['-m', ...args], { cwd: fileURLToPath(new URL('../py', import.meta.url)), env })).stdout;
  };

  it('keeps the tongue and the teeth behind the lips, in every pose of every head it ships', async () => {
    const out = await recipe('face.mouths');
    expect(out).toContain('the test notices what is wrong: yes');
    // the measured presets, the examples and the drawn styles; a poke would have ended it with an error
    const heads = [...out.matchAll(/^MOUTH (.+): (\d+) of (\d+) poses poke through/gm)];
    expect(heads.length).toBeGreaterThan(15);
    for (const [, name, pokes, poses] of heads) {
      expect(Number(poses), name).toBeGreaterThan(500);
      expect(Number(pokes), name).toBe(0);
    }
  }, 300_000);

  it('still makes the very same goblin', async () => {
    expect(await recipe('face.measured.lock')).toContain('the same');
  }, 300_000);
});
