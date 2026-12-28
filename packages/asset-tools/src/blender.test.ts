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
});
