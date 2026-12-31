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
      // what tells the engine to draw them the new way, in the lighter copy too
      for (const name of ['traveller', 'traveller-lod1']) {
        const { materials } = await glb(path.join(root, 'assets/models', name + '.glb')) as unknown as { materials: { extras?: Record<string, unknown> }[] };
        const looks = materials.map((m) => m.extras ?? {}).filter((x) => x.tw_subsurface || x.tilewrightShading === 'hair');
        expect(looks.length, name).toBeGreaterThan(0);
        for (const x of looks) expect(x.tw_look, name).toBe(2);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 600_000);

  it('reduces non-character assets (prop, building, vegetation with leaf cards, terrain) into LODs while preserving shape, UVs and materials', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-nonchar-lods-'));
    try {
      // 1. Code-built prop with LODs
      const prop = await runAssetTool('generate_asset', { name: 'vase', method: 'code', kind: 'prop', prompt: 'a blue ceramic vase', triangles: 400, lods: [1, 0.4, 0.12], texture: 512 }, { root });
      expect(prop.files).toEqual(['assets/models/vase.glb', 'assets/models/vase-lod1.glb', 'assets/models/vase-lod2.glb', 'assets/models/vase-slim.json']);
      const vaseSlim = JSON.parse(await fs.readFile(path.join(root, 'assets/models/vase-slim.json'), 'utf8')) as {
        before: number;
        lods: { triangles: number; outlineMatchMean: number }[];
      };
      expect(vaseSlim.before).toBeGreaterThan(vaseSlim.lods[0]!.triangles);
      expect(vaseSlim.lods[0]!.triangles).toBeGreaterThan(vaseSlim.lods[1]!.triangles);
      expect(vaseSlim.lods[1]!.triangles).toBeGreaterThan(vaseSlim.lods[2]!.triangles);
      expect(vaseSlim.lods[0]!.outlineMatchMean).toBeGreaterThan(0.9);
      const vaseCheck = await runAssetTool('check_model', { model: 'assets/models/vase.glb' }, { root });
      expect(vaseCheck.report!.warnings.join(' ')).not.toMatch(/no material|no UVs/);

      // 2. Vegetation: opaque bark trunk + alpha-masked leaf cards reduced cleanly with `leaves` + `collapse and bake`
      const treeScript = `
import bpy, math
bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.18, depth=2.4, location=(0, 0, 1.2))
trunk = bpy.context.active_object
trunk.name = "trunk"
bark = bpy.data.materials.new("bark")
bark.use_nodes = True
bark.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.18, 0.11, 0.06, 1)
trunk.data.materials.append(bark)

# Build 60 separate double-sided alpha-masked leaf cards in a crown
verts, faces, uvs = [], [], []
for i in range(60):
    a = i * 2.39996
    r = 0.35 + (i % 5) * 0.18
    z = 2.0 + (i / 60.0) * 1.4
    cx, cy = math.cos(a) * r, math.sin(a) * r
    dx, dy = -math.sin(a) * 0.25, math.cos(a) * 0.25
    b = len(verts)
    verts += [(cx - dx, cy - dy, z - 0.18), (cx + dx, cy + dy, z - 0.18), (cx + dx, cy + dy, z + 0.18), (cx - dx, cy - dy, z + 0.18)]
    faces.append((b, b + 1, b + 2, b + 3))
    uvs += [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
me = bpy.data.meshes.new("canopy")
me.from_pydata(verts, [], faces)
me.uv_layers.new(name="UVMap").uv.foreach_set("vector", [c for uv in uvs for c in uv])
canopy = bpy.data.objects.new("canopy", me)
bpy.context.scene.collection.objects.link(canopy)
leaf = bpy.data.materials.new("leaf")
leaf.use_nodes = True
leaf.surface_render_method = "DITHERED"
leaf.use_backface_culling = False
t = leaf.node_tree
bsdf = t.nodes["Principled BSDF"]
im = bpy.data.images.new("leaf_tex", 32, 32, alpha=True)
px = []
for y in range(32):
    for x in range(32):
        inside = ((x - 16) / 13.0) ** 2 + ((y - 16) / 10.0) ** 2 <= 1.0
        px += [0.16, 0.42, 0.12, 1.0] if inside else [0.16, 0.42, 0.12, 0.0]
im.pixels.foreach_set(px)
im.pack()
tex = t.nodes.new("ShaderNodeTexImage")
tex.image = im
gt = t.nodes.new("ShaderNodeMath")
gt.operation = "GREATER_THAN"
gt.inputs[1].default_value = 0.5
t.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
t.links.new(tex.outputs["Alpha"], gt.inputs[0])
t.links.new(gt.outputs[0], bsdf.inputs["Alpha"])
me.materials.append(leaf)
`;
      await runAssetTool('run_model_script', { name: 'oak', script: treeScript }, { root });
      await runAssetTool('reduce_model', { name: 'oak-opt', kind: 'vegetation', model: 'assets/models/oak.glb', triangles: 120, lods: [1, 0.4], texture: 512 }, { root });
      const oakSlim = JSON.parse(await fs.readFile(path.join(root, 'assets/models/oak-opt-slim.json'), 'utf8')) as {
        lods: { triangles: number; ways: Record<string, string>; parts: Record<string, number> }[];
      };
      expect(oakSlim.lods[0]!.ways.canopy).toBe('leaves');
      expect(oakSlim.lods[0]!.ways.trunk).toBe('collapse and bake');
      expect(oakSlim.lods[1]!.parts.canopy).toBeGreaterThan(0);
      expect(oakSlim.lods[1]!.parts.canopy).toBeLessThan(oakSlim.lods[0]!.parts.canopy!);

      // 3. Open terrain mesh with no explicit material (proves default material fallback + open-mesh reduction)
      const terrainScript = `
import bpy, math
bpy.ops.mesh.primitive_grid_add(x_subdivisions=24, y_subdivisions=24, size=10, location=(0, 0, 0))
obj = bpy.context.active_object
obj.name = "hill"
for v in obj.data.vertices:
    v.co.z = 1.2 * math.exp(-((v.co.x ** 2 + v.co.y ** 2) / 8.0))
`;
      await runAssetTool('run_model_script', { name: 'hill', script: terrainScript }, { root });
      await runAssetTool('reduce_model', { name: 'hill-opt', kind: 'terrain', model: 'assets/models/hill.glb', triangles: 240, lods: [1, 0.4], texture: 512 }, { root });
      const hillSlim = JSON.parse(await fs.readFile(path.join(root, 'assets/models/hill-opt-slim.json'), 'utf8')) as {
        before: number;
        lods: { triangles: number; outlineMatchMean: number }[];
      };
      expect(hillSlim.before).toBeGreaterThan(800);
      expect(hillSlim.lods[0]!.triangles).toBeLessThanOrEqual(260);
      expect(hillSlim.lods[1]!.triangles).toBeLessThan(hillSlim.lods[0]!.triangles);
      expect(hillSlim.lods[0]!.outlineMatchMean).toBeGreaterThan(0.92);
      const hillCheck = await runAssetTool('check_model', { model: 'assets/models/hill-opt.glb' }, { root });
      expect(hillCheck.report!.warnings.join(' ')).not.toMatch(/no material|no UVs/);

      // 4. Code-built vegetation (procedural tree/shrub with curved alpha-masked leaf cards + normalized height + grounded LOD2)
      const shrub = await runAssetTool('generate_asset', { name: 'berry-shrub', method: 'code', kind: 'vegetation', prompt: 'bushy forest shrub with berries', height: 1.4, triangles: 2400, lods: [1, 0.4, 0.12], texture: 512 }, { root });
      expect(shrub.files).toEqual(['assets/models/berry-shrub.glb', 'assets/models/berry-shrub-lod1.glb', 'assets/models/berry-shrub-lod2.glb', 'assets/models/berry-shrub-slim.json']);
      const shrubSlim = JSON.parse(await fs.readFile(path.join(root, 'assets/models/berry-shrub-slim.json'), 'utf8')) as {
        lods: { triangles: number; ways: Record<string, string>; parts: Record<string, number> }[];
      };
      expect(shrubSlim.lods[0]!.ways.foliage).toBe('leaves');
      expect(shrubSlim.lods[0]!.ways.trunk).toBe('collapse and bake');
      expect(shrubSlim.lods[1]!.triangles).toBeLessThan(shrubSlim.lods[0]!.triangles);
      expect(shrubSlim.lods[2]!.triangles).toBeLessThan(shrubSlim.lods[1]!.triangles);
      const shrubCheck0 = await runAssetTool('check_model', { model: 'assets/models/berry-shrub.glb' }, { root });
      const shrubCheck2 = await runAssetTool('check_model', { model: 'assets/models/berry-shrub-lod2.glb' }, { root });
      // Height normalized to requested 1.4m and both LOD0 + LOD2 grounded without floating warnings
      expect(shrubCheck0.report!.size).toBeDefined();
      expect(Math.abs(shrubCheck0.report!.size![1] - 1.4)).toBeLessThan(0.08);
      expect(shrubCheck0.report!.warnings.join(' ')).not.toMatch(/float|above the ground|below the ground/i);
      expect(shrubCheck2.report!.warnings.join(' ')).not.toMatch(/float|above the ground|below the ground/i);

      // 5. Degenerate vegetation meshes: flat plane (zero canopy height) & isolated wood vertices (zero extracted wood faces)
      const flatScript = `
import bpy
bpy.ops.mesh.primitive_grid_add(x_subdivisions=6, y_subdivisions=6, size=2.0, location=(0, 0, 0))
obj = bpy.context.active_object
obj.name = "flat_veg"
`;
      await runAssetTool('run_model_script', { name: 'flat-veg', script: flatScript }, { root });
      const { executable } = await blenderStatus();
      const flatOut = path.join(root, 'assets/models/flat-veg-upgraded.glb');
      const flatRes = await runBlender(
        { kind: 'tw_foliage', job: { model: path.join(root, 'assets/models/flat-veg.glb'), glb: flatOut, prompt: 'gnarled oak tree', seed: 7 } },
        { executable: executable! },
      );
      const flatFoliage = (flatRes.report as { foliage: { leafCards: number; woodTriangles: number; foliageTriangles: number } }).foliage;
      expect(flatFoliage.leafCards).toBeGreaterThan(0);
      expect(flatFoliage.foliageTriangles).toBeGreaterThan(0);
      expect(flatFoliage.woodTriangles).toBeGreaterThan(0);

      // Isolated wood vertices where every face has >= 2 leaf vertices -> extracted wood mesh is empty and must fall back cleanly
      const emptyWoodScript = `
import bpy, math
verts, faces = [], []
for i in range(20):
    a0, a1 = i * math.tau / 20.0, (i + 0.7) * math.tau / 20.0
    b = len(verts)
    # 1 low wood vertex (z=0) + 2 high green leaf vertices (z=1.5): 33% wood vertices, 0 wood-majority faces
    verts += [(math.cos(a0) * 0.2, math.sin(a0) * 0.2, 0.0), (math.cos(a0), math.sin(a0), 1.5), (math.cos(a1), math.sin(a1), 1.5)]
    faces.append((b, b + 1, b + 2))
me = bpy.data.meshes.new("sparse_wood")
me.from_pydata(verts, [], faces)
col = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
for i, v in enumerate(me.vertices):
    col.data[i].color = (0.08, 0.05, 0.03, 1.0) if v.co.z < 0.2 else (0.04, 0.35, 0.05, 1.0)
obj = bpy.data.objects.new("sparse_wood", me)
bpy.context.scene.collection.objects.link(obj)
`;
      await runAssetTool('run_model_script', { name: 'sparse-wood', script: emptyWoodScript }, { root });
      const sparseOut = path.join(root, 'assets/models/sparse-wood-upgraded.glb');
      const sparseRes = await runBlender(
        { kind: 'tw_foliage', job: { model: path.join(root, 'assets/models/sparse-wood.glb'), glb: sparseOut, prompt: 'oak tree', seed: 9 } },
        { executable: executable! },
      );
      const sparseFoliage = (sparseRes.report as { foliage: { leafCards: number; woodTriangles: number; foliageTriangles: number } }).foliage;
      expect(sparseFoliage.leafCards).toBeGreaterThan(0);
      expect(sparseFoliage.foliageTriangles).toBeGreaterThan(0);
      expect(sparseFoliage.woodTriangles).toBeGreaterThan(0);

      // 6. slim_blender.leaves(): guard zero surviving cards after remove_doubles and stable spatial ordering
      const leavesEdgeScript = `
import bpy, sys, os
sys.path.insert(0, ${JSON.stringify(fileURLToPath(new URL('../py', import.meta.url)))})
import slim_blender

# Case A: degenerate zero-area cards that all collapse under remove_doubles
bpy.ops.wm.read_factory_settings(use_empty=True)
me = bpy.data.meshes.new("zero_cards")
verts = [(0.0, 0.0, 0.0), (1e-9, 0.0, 0.0), (0.0, 1e-9, 0.0), (1.0, 0.0, 0.0)] * 4
faces = [(i * 4, i * 4 + 1, i * 4 + 2) for i in range(4)]
me.from_pydata(verts, [], faces)
obj = bpy.data.objects.new("zero_cards", me)
bpy.context.scene.collection.objects.link(obj)
res = slim_blender.leaves(obj, 1)
assert res is not None, "zero_cards should not crash"

# Case B: multiple cards in the same spatial bin produce deterministic output across runs
def run_same_bin():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    m = bpy.data.meshes.new("bin_cards")
    vs, fs = [], []
    for k in range(20):
        ox = 0.001 * k
        b = len(vs)
        vs += [(ox, 0.0, 0.0), (ox + 0.01, 0.0, 0.0), (ox + 0.01, 0.01, 0.0), (ox, 0.01, 0.0)]
        fs.append((b, b + 1, b + 2, b + 3))
    m.from_pydata(vs, [], fs)
    o = bpy.data.objects.new("bin_cards", m)
    bpy.context.scene.collection.objects.link(o)
    out = slim_blender.leaves(o, 10)
    return sorted(round(v.co.x, 5) for v in out.data.vertices)

a, b = run_same_bin(), run_same_bin()
assert a == b and len(a) > 0, f"unstable leaf card order: {a} != {b}"
print("LEAVES_EDGE_OK")
`;
      const { stdout: leavesOut } = await promisify(execFile)(executable!, ['-b', '--factory-startup', '--python-exit-code', '1', '--python-expr', leavesEdgeScript]);
      expect(leavesOut).toContain('LEAVES_EDGE_OK');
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
          torso: { colour: '#6b7f94', front: { ellipse: [0, -45, 22, 39] } },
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

  it('sews clothes for a drawn body: on its own bones, drawn as it is, whole, and with sleeves that long arms do not lose at the hem', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-wardrobe-'));
    try {
      const sheet = JSON.parse(await fs.readFile(new URL('../py/face/drawn/examples/ferry-captain.json', import.meta.url), 'utf8')) as Record<string, never> & { neck: Record<string, unknown>; body: { torso: Record<string, unknown>; arms: Record<string, unknown>; pieces?: unknown } };
      sheet.neck.colour = 'skin';
      sheet.body.torso.colour = 'skin';
      // arms that reach further down than the jacket does
      sheet.body.arms = { ...sheet.body.arms, colour: 'skin', cuff: false, path: [[29, -14], [48, -50], [56, -94]] };
      delete sheet.body.pieces;
      await runAssetTool('make_character', { name: 'captain', sheet }, { root });
      const body = 'assets/models/captain.glb';
      const { text } = await runAssetTool('make_garment', { name: 'coat', kind: 'jacket', bodies: [body], textureSize: 512 }, { root });
      expect(text).toMatch(/covers .*torso.*toon, as its wearer/);
      const garment = JSON.parse(await fs.readFile(path.join(root, 'assets/garments/coat.garment.json'), 'utf8')) as { slot: string; layer: number; fits: { body: string; levels: number }[] };
      expect(garment).toMatchObject({ slot: 'outer', layer: 40, fits: [{ body, levels: 2 }] });
      for (const level of ['', '-lod1', '-lod2']) {
        const bytes = await fs.readFile(path.join(root, `assets/garments/coat.captain${level}.glb`));
        const long = bytes.readUInt32LE(12), bin = 28 + long;
        const j = JSON.parse(bytes.subarray(20, 20 + long).toString()) as { nodes: { name: string }[]; skins: { joints: number[] }[]; materials: { extras?: Record<string, unknown> }[]; meshes: { primitives: { indices: number; attributes: Record<string, number> }[] }[]; accessors: { bufferView: number; byteOffset?: number; count: number; componentType: number }[]; bufferViews: { byteOffset?: number }[] };
        expect(j.skins[0]!.joints.every((b) => /^(hips|spine|chest|upperChest|neck|head|jaw|(left|right)[A-Z]\w+)$/.test(j.nodes[b]!.name)), level).toBe(true);
        expect(j.materials[0]!.extras).toMatchObject({ tw_shading: 'toon' });
        const from = (a: number): number => bin + (j.bufferViews[j.accessors[a]!.bufferView]!.byteOffset ?? 0) + (j.accessors[a]!.byteOffset ?? 0);
        const { indices, attributes } = j.meshes[0]!.primitives[0]!;
        const at = (i: number, k: number): number => bytes.readFloatLE(from(attributes.POSITION!) + i * 12 + k * 4);
        const number = (a: number, i: number, k: number): number => {
          const type = j.accessors[a]!.componentType, wide = type === 5126 ? 4 : type === 5123 ? 2 : 1, o = from(a) + (i * 4 + k) * wide;
          return wide === 4 ? bytes.readFloatLE(o) : wide === 2 ? bytes.readUInt16LE(o) : bytes[o]!;
        };
        const same = (i: number): string => [0, 1, 2].map((k) => Math.round(at(i, k) * 1e4)).join();
        const { count, componentType } = j.accessors[indices]!;
        const corner = (n: number): number => (componentType === 5125 ? bytes.readUInt32LE(from(indices) + n * 4) : bytes.readUInt16LE(from(indices) + n * 2));
        // the openings: sides of triangles that no other triangle has
        const sides = new Map<string, [string, string]>();
        for (let t = 0; t < count; t += 3) {
          const c = [0, 1, 2].map((k) => same(corner(t + k)));
          for (let k = 0; k < 3; k++) {
            const a = c[k]!, b = c[(k + 1) % 3]!;
            if (a !== b && !sides.delete(`${b} ${a}`)) sides.set(`${a} ${b}`, [a, b]);
          }
        }
        const open = new Map<string, string>();
        const ring = (x: string): string => (open.get(x) === x || !open.has(x) ? x : ring(open.get(x)!));
        for (const [a, b] of sides.values()) {
          for (const x of [a, b]) if (!open.has(x)) open.set(x, x);
          open.set(ring(a), ring(b));
        }
        const rings = new Map<string, number>();
        for (const x of open.keys()) rings.set(ring(x), (rings.get(ring(x)) ?? 0) + 1);
        expect([...rings.values()].filter((n) => n > 5).length, `openings${level}: the front with hem and collar, and two cuffs`).toBe(3);
        const heights = [...open.keys()].map((x) => Number(x.split(',')[1]) / 1e4);
        expect(Math.min(...heights), level).toBeGreaterThan(0);
        // where a sleeve lies against the side, no corner of the one hangs on the bones of the other: it would fly off with the arm
        const arms = new Set(j.skins[0]!.joints.flatMap((b, i) => (/(Arm|Hand)$/.test(j.nodes[b]!.name) ? [i] : [])));
        const byArm = (i: number): number => {
          let arm = 0, all = 0;
          for (let k = 0; k < 4; k++) {
            const w = number(attributes.WEIGHTS_0!, i, k);
            all += w;
            if (arms.has(number(attributes.JOINTS_0!, i, k))) arm += w;
          }
          return arm / all;
        };
        for (let t = 0; t < count && level !== '-lod2'; t += 3) {
          const of = [0, 1, 2].map((k) => byArm(corner(t + k)));
          expect(Math.max(...of) - Math.min(...of), `${level} triangle ${t / 3}`).toBeLessThan(0.98);
        }
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 300_000);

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

  it('finishes a generated head from its stored parts, turns its face sliders afterwards, and keeps hair and hands whole in a lighter level', async () => {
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
# two hands of five round fingers, a part of their own as gen3d/hands.py makes them, each with a wrist that belongs to the arm
turn = np.linspace(0, 2 * np.pi, 8, endpoint=False)
finger = np.stack([np.tile(9 * np.cos(turn), 60), -np.repeat(np.arange(60) * 3.0, 8), np.tile(9 * np.sin(turn), 60)], 1)
fingers = np.concatenate([finger + [side * 200 + 22 * i, -300, 0] for side in (1, -1) for i in range(5)])
quads = [[480 * i + 8 * r + q for r, q in ((a, j), (a, (j + 1) % 8), (a + 1, (j + 1) % 8), (a + 1, j))][::-1] for i in range(10) for a in range(59) for j in range(8)]
hands = Part("hands", fingers, quads, [np.array([[0, 0], [1, 0], [1, 1], [0, 1]])] * len(quads), "hands")
held = np.clip((-fingers[:, 1] - 320) / 10, 0, 1)
for side, sign in (("left", 1), ("right", -1)):
    mine = fingers[:, 0] * sign > 0
    c.bones[f"{side}LowerArm"] = ((sign * 200, -200, 0), (sign * 200, -300, 0), "neck")
    c.bones[f"{side}Hand"] = ((sign * 200, -300, 0), (sign * 200, -480, 0), f"{side}LowerArm")
    hands.weights.update({f"{side}LowerArm": mine * (1 - held), f"{side}Hand": mine * held})
c.parts.append(hands)
c.looks["hands"] = Look(colour=(0.6, 0.4, 0.3), name="hands")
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
      // hands keep a tube for each finger, which their few triangles beside the whole body's would not give them
      expect(slim.lods[0]!.parts.hands).toBeGreaterThan(340);
      expect(slim.lods[0]!.parts.hands).toBeLessThan(4000);
      const far = await glb(path.join(models, 'far.glb'));
      expect(new Set(far.meshes.flatMap((m) => m.extras?.targetNames ?? [])).size).toBe(52);
      await expect(runAssetTool('edit_model', { model: 'assets/models/ann.glb', changes: { 'face.neck': 1.3 } }, { root })).rejects.toThrow(/no setting "face.neck"/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 600_000);

  it('lays the open neck of a thinned body back onto the head, so that no gap shows', async () => {
    const script = fileURLToPath(new URL('shut_test.py', import.meta.url));
    const { stdout } = await promisify(execFile)((await blenderStatus()).executable!, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', script]);
    expect(stdout).toContain('shut: ok');
  }, 120_000);

  it('covers a head with a tenth of its strips of hair, and paints the scalp under them', async () => {
    const found = JSON.parse(await python('-c', `
import json
import numpy as np
import tresses
# 3000 strips lie on half a ball of 100 mm, 5 x 20 mm each; a strip's picture is three strands with gaps between, 30 % hair
r, n = np.random.default_rng(1), 3000
up = np.abs(r.normal(size=(n, 3)) * [1, 1, 1]) * np.where(r.random((n, 3)) < 0.5, -1, 1) * [1, 1, 0] + np.abs(r.normal(size=(n, 3))) * [0, 0, 1]
up /= np.linalg.norm(up, axis=1)[:, None]
down = np.cross(up, np.cross(up, [0, 0, 1.0]))
down /= np.linalg.norm(down, axis=1)[:, None]
side = np.cross(up, down)
v = np.concatenate([[(u + d * k * 0.1) / np.linalg.norm(u + d * k * 0.1) * 100 + s * w for k in (-1, 0, 1) for w in (-2.5, 2.5)] for u, d, s in zip(up, down, side)])
cards = [np.arange(6).reshape(3, 2) + 6 * i for i in range(n)]
cut = np.ones((60, 50, 4), "f4") * [0.3, 0.2, 0.1, 0]
cut[:, [5, 6, 7, 8, 9, 22, 23, 24, 25, 26, 40, 41, 42, 43, 44], 3] = 1
box = np.tile([0.0, 1.0, 0.0, 1.0], (n, 1))
corners, rows, kin, which, grow = tresses.choose(v, cards, np.full(n, 0.3), 1200)
one = tresses.sheet(cut, cut, box, kin[0], 90, 90)
middle = np.array([c.mean((0, 1)) for c in corners])
gap = max(float(np.linalg.norm(middle - v[c].mean((0, 1)), axis=1).min()) for c in cards)
off = max(float(abs(np.linalg.norm(c.reshape(-1, 3), axis=1) - 100).max()) for c in corners)
skin = np.ones((64, 64, 4), "f4") * [0.8, 0.6, 0.5, 1]
places = np.array([[0.25, 0.25], [0.5, 0.25], [0.5, 0.5], [0.25, 0.5]])
painted = tresses.scalp(skin, np.array([[0, 1, 2, 3]]), places, np.zeros(4), np.array([[0, 0], [1, 0], [1, 1], [0, 1.0]]), cut)
here = painted[16:32, 16:32, 0] < 0.7
hole = np.zeros((64, 64), bool)
hole[16:32, 16:32] = True
print(json.dumps({"strips": len(corners), "rows": rows[0].shape[0], "grow": grow, "sets": len(kin), "hair": float((one[30:60, :, 3] > 0.5).mean()), "gap": gap, "off": off, "painted": float(here.mean()), "same": bool((painted == skin).all(2)[~hole].all())}))
`)) as Record<'strips' | 'rows' | 'grow' | 'sets' | 'hair' | 'gap' | 'off' | 'painted', number> & { same: boolean };
    expect(found).toMatchObject({ strips: 600, rows: 2, same: true });
    expect(found.grow).toBeGreaterThan(1.5);
    expect(found.sets).toBeLessThan(found.strips / 3);
    expect(found.hair).toBeGreaterThan(0.42); // two rows of strands where one strip showed 0.3; the ends are ragged
    expect(found.gap).toBeLessThan(16); // none of the old strips lies further than this from one that stayed
    expect(found.off).toBeLessThan(6); // wide ones still lie on the head
    expect(found.painted).toBeGreaterThan(0.2);
  }, 60_000);

  it('reduces a generated body and its sculpted hand, each to its own number of triangles, the hand unfolded in a back and a palm', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-thin-'));
    try {
      // two smooth lumps stand in for the scan and the hand: millimetres, the body upright, the hand along x with its palm towards z
      await python('-c', `
import json, sys
import numpy as np
def lump(name, size, up, n=90):
    a, b = np.meshgrid(np.linspace(0.02, np.pi - 0.02, n), np.linspace(0, 2 * np.pi, n, endpoint=False), indexing="ij")
    v = np.stack([np.cos(a), np.sin(a) * np.cos(b), np.sin(a) * np.sin(b)], -1).reshape(-1, 3)
    v = (v[:, [1, 0, 2]] if up else v) * size
    at = np.arange(n * n).reshape(n, n)
    q = np.stack([at[:-1], at[1:], np.roll(at, -1, 1)[1:], np.roll(at, -1, 1)[:-1]], -1).reshape(-1, 4)[:, ::1 if not up else -1]
    f = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    with open(f"{sys.argv[1]}/{name}.ply", "w") as o:
        o.write(f"ply\\nformat ascii 1.0\\nelement vertex {len(v)}\\nproperty float x\\nproperty float y\\nproperty float z\\nelement face {len(f)}\\nproperty list uchar int vertex_indices\\nend_header\\n")
        np.savetxt(o, v, "%.4f")
        np.savetxt(o, np.c_[np.full(len(f), 3), f], "%d")
lump("scan", [200, 800, 120], True)
lump("hand", [95, 42, 14], False)
to = lambda n: f"{sys.argv[1]}/{n}"
json.dump({"scan": to("scan.ply"), "out": to("low.npz"), "triangles": 3000, "bones": {"hips": [[0, -300, 0], [0, 0, 0], None], "spine": [[0, 0, 0], [0, 500, 0], "hips"]}, "hand": {"scan": to("hand.ply"), "out": to("hand-low.npz"), "triangles": 1200}}, open(to("job.json"), "w"))
`, root);
      const { report } = await runBlender({ kind: 'tw_person', job: { step: 'thin', part: path.join(root, 'job.json') } }, { executable: (await blenderStatus()).executable! });
      const made = JSON.parse(await python('-c', `
import json, sys
import numpy as np
out = {}
for name in ("low", "hand-low"):
    a = np.load(f"{sys.argv[1]}/{name}.npz")
    v, f, t = a["verts"], a["faces"].reshape(-1, 3), a["tex"].reshape(-1, 3, 2)
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    # corners that are one in the mesh and one in the picture hold their triangles in one piece
    _, own = np.unique(np.round(np.c_[f.ravel(), t.reshape(-1, 2) * 1e4]).astype(int), axis=0, return_inverse=True)
    own = own.reshape(-1, 3)
    piece = np.arange(own.max() + 1)
    for _ in range(400):
        low = piece[own].min(1)
        was = piece.copy()
        np.minimum.at(piece, own.ravel(), np.repeat(low, 3))
        if (was == piece).all():
            break
    side = piece[own[:, 0]]
    out[name] = {"triangles": len(f), "size": np.ptp(v, 0).tolist(), "inside": bool(t.min() >= 0 and t.max() <= 1), "pieces": len(set(side.tolist())), "facing": sorted(float(n[side == s][:, 2].sum() / np.abs(n[side == s][:, 2]).sum()) for s in set(side.tolist())), "weights": sorted(k for k in a.files if k.startswith("weight:"))}
print(json.dumps(out))
`, root)) as Record<string, { triangles: number; size: number[]; inside: boolean; pieces: number; facing: number[]; weights: string[] }>;
      expect(made.low).toMatchObject({ triangles: (report as { triangles: number }).triangles, inside: true, weights: ['weight:hips', 'weight:spine'] });
      expect(made.low!.triangles).toBeGreaterThan(2800);
      expect(made.low!.triangles).toBeLessThanOrEqual(3010);
      const hand = made['hand-low']!;
      expect(hand).toMatchObject({ inside: true, pieces: 2, weights: [] });
      expect(Math.abs(hand.triangles - 1200)).toBeLessThan(60);
      expect(hand.facing[0]).toBeLessThan(-0.9);
      expect(hand.facing[1]).toBeGreaterThan(0.9);
      expect(hand.size[0]).toBeGreaterThan(185);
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
