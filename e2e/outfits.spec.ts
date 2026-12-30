import { expect, test, type Page } from '@playwright/test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { blenderStatus } from '../packages/asset-tools/src/install';
import { launchEditor, root, shot } from './helpers';
import { MCP_FLAGS, approve, call, connect, parse, waitForSession, words } from './mcp-client';

/**
 * Clothes, all the way: a drawn character is made, an outside AI has a T-shirt sewn for them and puts it on, the person makes a jacket and
 * swaps in the Inspector, and a script changes the jacket while the game runs. In the real Blender; skipped where it is not installed.
 */

/** A plain body to dress: a short, round old captain from a drawn style, without his coat. */
function sheet(): Record<string, unknown> {
  const s = JSON.parse(fs.readFileSync(path.join(root, 'packages/asset-tools/py/face/drawn/examples/ferry-captain.json'), 'utf8')) as { palette: Record<string, string>; neck: { colour: string }; body: { torso: { colour: string }; arms: Record<string, unknown>; legs: { colour: string; end: { colour: string } }; pieces?: unknown } };
  Object.assign(s.palette, { vest: '#d8cfb8' });
  s.neck.colour = 'skin';
  s.body.torso.colour = 'vest';
  s.body.arms = { ...s.body.arms, colour: 'skin', cuff: false };
  s.body.legs.colour = s.body.legs.end.colour = 'vest';
  delete s.body.pieces;
  return s;
}

interface Seen {
  worn: string[];
  missing: unknown[];
  busy: boolean;
  meshes: number;
  toon: boolean;
  /** Triangles of the body that are drawn. */
  body: number;
}

/** What the engine shows of the character's clothes. */
const seen = (page: Page): Promise<Seen | null> =>
  page.evaluate(() => {
    type Obj = { isSkinnedMesh?: boolean; geometry?: { index?: { count: number }; drawRange: { count: number }; attributes: Record<string, unknown> }; material?: { type: string; name: string }; traverse(f: (o: Obj) => void): void };
    const r = (window as unknown as { __viewport3d: { renderer3d: { nodes: Map<number, { lodHigh?: Obj; outfit?: { state: { worn: string[]; missing: unknown[]; busy: boolean } } }> } } }).__viewport3d.renderer3d;
    for (const n of r.nodes.values()) {
      if (!n.outfit || !n.lodHigh) continue;
      const out = { ...structuredClone(n.outfit.state), meshes: 0, toon: false, body: 0 };
      n.lodHigh.traverse((o) => {
        if (!o.isSkinnedMesh || !o.geometry || o.material?.name === 'ink line') return;
        if ('_edge' in o.geometry.attributes) {
          out.meshes++;
          out.toon ||= o.material?.type === 'MeshToonMaterial';
        } else out.body += Math.min(o.geometry.index?.count ?? 0, o.geometry.drawRange.count) / 3;
      });
      return out;
    }
    return null;
  });

const wears = (page: Page, ...names: string[]) =>
  expect.poll(async () => {
    const s = await seen(page);
    return s && !s.busy && s.missing.length === 0 ? s.worn.map((w) => path.basename(w, '.garment.json')) : null;
  }, { timeout: 30_000 }).toEqual(names);

test('clothes are made, put on, swapped and taken off by an outside AI, in the Inspector and in a running game', async () => {
  test.skip(!(await blenderStatus()).installed, 'Blender is not installed here.');
  test.setTimeout(600_000);
  const { app, page, base, errors, workDir } = await launchEditor(undefined, {}, MCP_FLAGS);
  let mcp: Client | undefined;
  try {
    await page.getByTestId('btn-new-project').click();
    await page.getByTestId('project-name-input').fill('Wardrobe');
    await page.getByTestId('template-world-3d-mocap').locator('..').click();
    await page.getByTestId('btn-create-project').click();
    await page.getByTestId('editor-shell').waitFor();
    await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
    const dir = path.join(workDir, 'Wardrobe');
    await page.evaluate(async ([d, s]) => {
      await (window as unknown as { tilewright: { assets: { run(d: string, t: string, i: unknown): Promise<unknown> } } }).tilewright.assets.run(d as string, 'make_character', { name: 'captain', sheet: s });
      await window.__store!.loadMocapAssets();
    }, [dir, sheet()] as const);

    // ---- an outside AI sews a T-shirt and puts it on them ----
    const session = await waitForSession(app, path.join(base, 'userdata'));
    await expect.poll(() => fs.existsSync(session)).toBe(true);
    const client = mcp = await connect(['--session', session]);
    await approve(client, page, 'create_3d_node', {
      name: 'Captain', transform: { x: 12, y: 0, z: 14 }, mesh: { shape: 'gltf', modelAsset: 'assets/models/captain.glb', modelOwnSize: true, modelClip: 'idle' },
    }, 'Create 3D node "Captain"');
    await wears(page);
    const bare = (await seen(page))!;
    expect(bare).toMatchObject({ meshes: 0, missing: [] });
    const made = await approve(client, page, 'make_garment', { name: 'tee', kind: 't-shirt', bodies: ['assets/models/captain.glb'], colour: '#b5483a', textureSize: 512 }, 'Make the t-shirt "tee"');
    expect(words(made)).toContain('Made assets/garments/tee.garment.json');
    expect(words(await call(client, 'list_garments'))).toContain('Fits assets/models/captain.glb');
    await approve(client, page, 'update_3d_node', { target: 'Captain', mesh: { outfit: ['assets/garments/tee.garment.json'] } }, 'Edit 3D node "Captain"');
    await wears(page, 'tee');
    const dressed = (await seen(page))!;
    expect(dressed.meshes).toBe(1);
    expect(dressed.toon, 'drawn as its wearer is').toBe(true);
    expect(dressed.body, 'what the shirt hides is not drawn').toBeLessThan(bare.body);

    // ---- the person: a jacket made and put on in the Inspector, the shirt off, and Undo ----
    await page.evaluate(() => window.__store!.select([window.__store!.doc!.entities.find((e) => e.name === 'Captain')!.id]));
    await page.locator('.dv-tab', { hasText: 'Inspector' }).click();
    const panel = page.getByTestId('outfit');
    await expect(panel.getByTestId('outfit-top')).toHaveValue('assets/garments/tee.garment.json');
    await panel.getByTestId('garment-kind').selectOption('jacket');
    await panel.getByTestId('garment-make').click();
    await expect(panel.getByTestId('outfit-outer')).toHaveValue('assets/garments/jacket.garment.json', { timeout: 240_000 });
    await wears(page, 'tee', 'jacket');
    await panel.getByTestId('outfit-top').selectOption('');
    await wears(page, 'jacket');
    await page.evaluate(() => window.__store!.doc!.history.undo());
    await wears(page, 'tee', 'jacket');
    await page.getByTestId('viewport-3d').screenshot({ path: shot('outfit-editor.png') });

    // ---- a script changes clothes while the game runs ----
    fs.mkdirSync(path.join(dir, 'assets/scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets/scripts/Dresser.script.ts'), `export default defineScript({
  name: 'Dresser',
  update(me, game) {
    if (game.time > 1 && game.time < 3 && me.outfit.length > 1) me.takeOff('outer');
    if (game.time > 6 && me.outfit.length < 2) me.wear('jacket');
  },
});
`);
    await page.evaluate(() => (window.__store as unknown as { loadScripts(): Promise<void> }).loadScripts());
    await page.getByTestId('add-behavior').selectOption('script_Dresser');
    await page.getByTestId('add-behavior-ok').click();
    await expect(page.getByTestId('behavior-script_Dresser')).toBeVisible();
    await approve(client, page, 'start_play', {}, 'Play the open scene');
    await wears(page, 'tee');
    await wears(page, 'tee', 'jacket');
    expect((await seen(page))!.meshes).toBe(2);
    await page.getByTestId('btn-stop').click();
    await wears(page, 'tee', 'jacket');

    // ---- and everything off ----
    await approve(client, page, 'update_3d_node', { target: 'Captain', mesh: { outfit: [] } }, 'Edit 3D node "Captain"');
    await wears(page);
    expect((await seen(page))!).toMatchObject({ meshes: 0, body: bare.body });
    expect(parse(await call(client, 'list_3d_nodes', { target: 'Captain' })).mesh.outfit).toEqual([]);
    expect(errors.filter((e) => !/GPU stall|Autofill/.test(e))).toEqual([]);
  } finally {
    await mcp?.close();
    await app.close();
  }
});
