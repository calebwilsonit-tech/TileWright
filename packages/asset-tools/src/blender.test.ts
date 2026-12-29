import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { personRecipe, type Person } from './generation';
import { blenderStatus } from './install';
import { CHARACTER_STYLES } from './recipe';
import { runBlender } from './run';
import { runAssetTool } from './toolkit';

/** The real thing: only where the managed Blender (or TILEWRIGHT_BLENDER) is there. Nothing is downloaded by a test. */
const installed = (await blenderStatus()).installed;

/** What a GLB says it holds. */
async function glb(file: string): Promise<{ meshes: { extras?: { targetNames?: string[] } }[]; animations?: { name: string }[]; skins?: { joints: number[] }[]; nodes: { name: string }[] }> {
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
  it('generates and reduces a character with the same rig and expressions at distance', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-lods-'));
    try {
      await runAssetTool('generate_asset', { name: 'traveller', method: 'code', kind: 'character', prompt: 'a traveller in green', lods: [1, 0.4], texture: 512 }, { root });
      const shapes = async (name: string) => {
        const file = path.join(root, 'assets/models', name + '.glb');
        await whole(file, name);
        const names = new Set((await glb(file)).meshes.flatMap(m => m.extras?.targetNames ?? []));
        expect(names.size, name).toBe(52);
        return names;
      };
      expect(await shapes('traveller')).toEqual(await shapes('traveller-lod1'));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 600_000);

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

  it('bakes a seeded dirt mask into the GLB a script exports', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-dirt-'));
    try {
      const script = (seed: number) => `
import bpy, tw_dirt
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.6))
box = bpy.context.object
box.name = "body"
paint = bpy.data.materials.new("paint")
paint.use_nodes = True
box.data.materials.append(paint)
bpy.ops.mesh.primitive_cylinder_add(radius=0.3, depth=0.2, location=(0.6, 0, 0.3), rotation=(0, 1.5708, 0))
wheel = bpy.context.object
wheel.name = "wheel_fl"
rubber = bpy.data.materials.new("rubber")
rubber.use_nodes = True
wheel.data.materials.append(rubber)
masks = tw_dirt.bake([box, wheel], seed=${seed}, size=128)
print("TW: masked", len(masks))
`;
      const build = async (seed: number) => {
        const made = await runAssetTool('run_model_script', { name: 'car', script: script(seed), replace: true }, { root });
        expect(made.text).toContain('TW: masked 2');
        const glb = await fs.readFile(path.join(root, 'assets/models/car.glb'));
        const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8')) as {
          materials: { name: string; extras?: { tilewrightDirt?: { mask: number } } }[];
          textures: { source: number }[];
          images: { bufferView: number; mimeType: string }[];
          bufferViews: { byteOffset: number; byteLength: number }[];
        };
        const bin = 20 + glb.readUInt32LE(12) + 8;
        return json.materials.map((m) => {
          const image = json.images[json.textures[m.extras!.tilewrightDirt!.mask]!.source]!;
          expect(image.mimeType).toBe('image/png');
          const view = json.bufferViews[image.bufferView]!;
          const png = glb.subarray(bin + view.byteOffset, bin + view.byteOffset + view.byteLength);
          expect(png.subarray(1, 4).toString()).toBe('PNG');
          return { name: m.name, png: png.toString('base64') };
        });
      };
      const first = await build(3);
      expect(first.map((m) => m.name).sort()).toEqual(['paint', 'rubber']);
      // the same seed gives the same splashes, another seed gives others
      expect(await build(3)).toEqual(first);
      const other = await build(4);
      expect(other.find((m) => m.name === 'paint')!.png).not.toBe(first.find((m) => m.name === 'paint')!.png);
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
  const python = async (...args: string[]): Promise<string> => {
    const { executable } = await blenderStatus();
    const home = path.dirname(executable!);
    const windows = process.platform === 'win32';
    const versions = (await fs.readdir(home)).filter((d) => /^\d+\.\d+$/.test(d));
    const bin = path.join(home, versions[0] ?? '', 'python', 'bin');
    const program = (await fs.readdir(bin)).find((f) => (windows ? f === 'python.exe' : /^python3\.\d+$/.test(f)));
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' };
    return (await promisify(execFile)(path.join(bin, program!), args, { cwd: fileURLToPath(new URL('../py', import.meta.url)), env })).stdout;
  };
  const recipe = (module: string): Promise<string> => python('-m', module);

  it('finishes a generated head from its stored parts, turns its face sliders afterwards, and keeps the hair whole in a lighter level', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-generated-'));
    try {
      const stored = path.join(root, 'stored');
      // the engine's own head stands in for a generated one: the map onto the "generated" surface leaves everything where it is
      await python('-c', `
import base64, sys
import numpy as np
from face import store
from face.measured.build import build
c = build({"textureSize": 256, "skin": {"hairCount": 0}}, lambda verts, faces, normals: np.ones(len(normals)))
pack = lambda a: base64.b64encode(np.asarray(a, "<f4").tobytes()).decode()
eyes = [[[x * s if i == 0 else x for i, x in enumerate(c.marks["leftEye"])]] * 3 for s in (1, -1)]
eyes = [[a, 12, b, 1, [0, 0, 0]] for a, b, _ in eyes]
carried = {"at": pack([[0, 0, 0], [50, 0, 0], [0, 50, 0], [0, 0, 50]]), "by": pack(np.zeros((8, 3))), "eyes": eyes}
# 900 strips of hair, each with its own place in the picture; every tenth shows nothing
from face.contract import Look, Part
across, n = 30, 900
seat = np.stack([np.arange(n) % across, np.arange(n) // across], 1)
root = np.stack([seat[:, 0] * 5 - 75, np.full(n, 130.0), seat[:, 1] * 5 - 150], 1)
verts = (root[:, None, None] + np.array([[[-2, 0, 9 * k], [2, 0, 9 * k]] for k in range(4)])[None]).reshape(-1, 3)
faces = [[8 * i + 2 * k + j for j in (0, 1, 3, 2)] for i in range(n) for k in range(3)]
tex = [(seat[i] + [[0.1, 0.1 + 0.26 * k], [0.9, 0.1 + 0.26 * k], [0.9, 0.36 + 0.26 * k], [0.1, 0.36 + 0.26 * k]]) / across for i in range(n) for k in range(3)]
alpha = np.kron((np.arange(n).reshape(across, across) % 10 > 0), np.tile([0, 1, 1, 0, 1, 1, 0, 1, 1, 0], (10, 1))).astype("f4")
c.parts.append(Part("hair volume", verts, faces, tex, "hair volume"))
c.looks["hair volume"] = Look(two_sided=True, pictures={"colour": np.full((300, 300, 3), 0.3, "f4"), "alpha": np.repeat(alpha[..., None], 3, 2)}, name="hair volume")
store.save(sys.argv[1], c.parts, c.looks, c.bones, c.marks, c.checks, {**{k: c.made_from[k] for k in ("face", "skin")}, "carried": carried, "size": 1.0, "floor": 0.0}, bottom=c.bottom, stand=c.stand)
`, stored);
      const models = path.join(root, 'assets/models');
      await fs.mkdir(models, { recursive: true });
      await runBlender({ kind: 'tw_person', job: { step: 'finish', stored, glb: path.join(models, 'ann.glb') } }, { executable: (await blenderStatus()).executable! });
      const about = JSON.parse(await fs.readFile(path.join(stored, 'about.json'), 'utf8')) as { made_from: { face: Record<string, number> } };
      const { jawWidth, eyeSpacing, noseScale } = about.made_from.face as { jawWidth: number; eyeSpacing: number; noseScale: number };
      await fs.writeFile(path.join(models, 'ann.recipe.json'), JSON.stringify(personRecipe({ name: 'ann', kind: 'character', method: 'local' }, { face: about.made_from.face } as Person)));
      const { text } = await runAssetTool('edit_model', { model: 'assets/models/ann.glb', changes: { 'face.jawWidth': jawWidth + 0.08, 'face.eyeSpacing': eyeSpacing + 1.5, 'face.noseScale': noseScale + 0.1 } }, { root });
      expect(text).toMatch(/0 of 710 mouth poses/);
      const [was, now] = [await glb(path.join(models, 'ann.glb')), await glb(path.join(models, 'ann-v2.glb'))];
      const shape = (g: typeof was) => ({ skin: g.skins![0]!.joints.length, nodes: g.nodes.map((n) => n.name), meshes: g.meshes.map((m) => m.extras?.targetNames) });
      expect(shape(now)).toEqual(shape(was));
      expect(new Set(now.meshes.flatMap((m) => m.extras?.targetNames ?? [])).size).toBe(52);
      // a slider at its old place changes nothing; at the new one the face did move, by millimetres
      const moved = JSON.parse(await python('-c', `
import json, sys
import numpy as np
from face.reshape import File
a, b = File(sys.argv[1]), File(sys.argv[2])
far = lambda x, y: float(np.linalg.norm(x.astype(float) - y, axis=1).max() * 1000)
print(json.dumps({m["name"]: far(a.get(m["primitives"][0]["attributes"]["POSITION"]), b.get(n["primitives"][0]["attributes"]["POSITION"])) for m, n in zip(a.about["meshes"], b.about["meshes"])}))
`, path.join(models, 'ann.glb'), path.join(models, 'ann-v2.glb'))) as Record<string, number>;
      expect(moved.eyes).toBeCloseTo(1.5, 1);
      expect(moved.face).toBeGreaterThan(2);
      expect(moved.face).toBeLessThan(15);
      expect(moved.lashes).toBeGreaterThan(0.5);
      await runAssetTool('reduce_model', { model: 'assets/models/ann.glb', name: 'far', kind: 'character', triangles: 9000, texture: 512, lods: [1] }, { root });
      const slim = JSON.parse(await fs.readFile(path.join(models, 'far-slim.json'), 'utf8')) as { lods: { ways: Record<string, string>; parts: Record<string, number> }[] };
      expect(slim.lods[0]!.ways['hair volume']).toBe('ribbons');
      expect(slim.lods[0]!.parts['hair volume']).toBeGreaterThan(300);
      expect(slim.lods[0]!.parts['hair volume']! % 2).toBe(0);
      const far = await glb(path.join(models, 'far.glb'));
      expect(new Set(far.meshes.flatMap((m) => m.extras?.targetNames ?? [])).size).toBe(52);
      await expect(runAssetTool('edit_model', { model: 'assets/models/ann.glb', changes: { 'face.neck': 1.3 } }, { root })).rejects.toThrow(/no setting "face.neck"/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 600_000);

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

  it('gives a material the wheels and body share one mask with both on it, and paints tiled UVs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-dirt-shared-'));
    try {
      const script = `
import bpy, numpy as np, tw_dirt

paint = bpy.data.materials.new("paint")
paint.use_nodes = True

def plate(name, left, location):
    bpy.ops.mesh.primitive_plane_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(paint)
    for loop, uv in zip(obj.data.uv_layers.active.uv, [(left, 0.1), (left + 0.3, 0.1), (left + 0.3, 0.9), (left, 0.9)]):
        loop.vector = uv
    return obj

# the body on the left of the picture, a wheel on the right of it
body = plate("body", 0.1, (0, 0, 0.6))
wheel = plate("wheel_fl", 0.6, (1, 0, 0.3))
seen = []
real = tw_dirt.picture
tw_dirt.picture = lambda values: (seen.append(values.copy()), real(values))[1]
tw_dirt.bake([body, wheel], seed=3, size=64)
dust = seen[-1][:, :, 0]
print("TW: body", int((dust[10:54, 10:22] > 0).sum()), "wheel", int((dust[10:54, 42:54] > 0).sum()), "pictures", len(seen))

size = 64
for name, shift in (("shifted", 1.0), ("negative", -2.0), ("plain", 0.0)):
    uv = np.array([[[0.1 + shift, 0.1], [0.9 + shift, 0.1], [0.1 + shift, 0.9]]]) * size
    print("TW:", name, int((tw_dirt.raster(uv, size)[0] >= 0).sum()))
`;
      const made = await runAssetTool('run_model_script', { name: 'shared', script }, { root });
      const [, body, wheel, pictures] = /body (\d+) wheel (\d+) pictures (\d+)/.exec(made.text)!;
      expect(Number(body)).toBeGreaterThan(400);
      expect(Number(wheel)).toBeGreaterThan(400);
      expect(Number(pictures)).toBe(1);
      const covered = (name: string) => Number(new RegExp(`TW: ${name} (\\d+)`).exec(made.text)![1]);
      expect(covered('plain')).toBeGreaterThan(1000);
      expect(covered('shifted')).toBe(covered('plain'));
      expect(covered('negative')).toBe(covered('plain'));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 300_000);
});
