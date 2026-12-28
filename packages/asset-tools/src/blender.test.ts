import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { blenderStatus } from './install';
import { runAssetTool } from './toolkit';

/** The real thing: only where the managed Blender (or TILEWRIGHT_BLENDER) is there. Nothing is downloaded by a test. */
const installed = (await blenderStatus()).installed;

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
