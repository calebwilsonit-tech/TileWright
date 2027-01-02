import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { launchEditor, launchElectron, shot } from './helpers';
import { BODY, SOLE, garment, writeWardrobe } from './wardrobe-kit';

/**
 * Clothes in a finished game, with no editor about: the exported program and the page for web browsers know what each garment is for, a
 * saved game brings back what the player wore, and the lighter copies of the player are never seen undressed or off the ground.
 */

const GL = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

interface Node3D { visible: boolean; position: { y: number }; traverse(f: (o: { name: string; geometry?: { attributes: Record<string, unknown> } }) => void): void }
interface Game {
  session: { saveTo(slot: string): Promise<string>; loadFrom(slot: string): Promise<string>; sim: { runtime: { vars: Record<string, unknown> }; world: { withTag(t: string): { id: number; get<T>(c: string): T }[] } } };
  renderer3d: { renderer: { info: { render: { frame: number } } }; resetScene(): void; nodes: Map<number, { group: Node3D; lodHigh?: Node3D; lodMedium?: Node3D; lodLow?: Node3D; outfit?: { waiting: boolean; state: { worn: string[]; missing: unknown[]; busy: boolean } } }> };
}
type Win = { __game: Game; __seen: { tier: string; clothes: number }[]; __buffers: number };

const wears = (page: Page, ...names: string[]) =>
  expect.poll(() => page.evaluate(() => {
    const { session, renderer3d } = (window as unknown as Win).__game;
    const state = renderer3d.nodes.get(session.sim.world.withTag('player')[0]!.id)?.outfit?.state;
    return state && !state.busy ? [...state.missing, ...state.worn] : null;
  }), { timeout: 30_000 }).toEqual(names.map(garment));

type Editor = {
  __viewport3d: { renderer3d: { renderer: { info: { render: { frame: number } } } } };
  __drawn: number[];
  tilewright: { exporter: { onProgress(fn: () => void): () => void } };
};
/** How many pictures the editor's 3D viewport has drawn. */
const drawn = (page: Page) => page.evaluate(() => (window as unknown as Editor).__viewport3d.renderer3d.renderer.info.render.frame);
/** Note that number at every step the export reports: those all arrive while the game is being made. */
const noteDrawnAtEachStep = (page: Page) => page.evaluate(() => {
  const w = window as unknown as Editor;
  w.__drawn = [];
  const stop = w.tilewright.exporter.onProgress(() => {
    w.__drawn.push(w.__viewport3d.renderer3d.renderer.info.render.frame);
  });
  document.addEventListener('tw:export', stop, { once: true });
});

/**
 * Wait for the export to end, writing down what it is doing and which of the editor's processes are busy: a zip that crawls on the
 * build server cannot be seen from the last words on screen alone.
 */
async function exported(app: ElectronApplication, page: Page): Promise<void> {
  const started = Date.now();
  const timer = setInterval(() => {
    void Promise.all([
      page.getByTestId('export-progress').textContent({ timeout: 1_000 }),
      app.evaluate(({ app }) => app.getAppMetrics().map((m) => `${m.type} ${m.cpu.percentCPUUsage.toFixed(0)}%`).join(', ')),
    ]).then(
      ([step, busy]) => console.log(`export after ${Math.round((Date.now() - started) / 1000)} s: ${step} [${busy}]`),
      () => undefined, // it ended while being looked at
    );
  }, 15_000);
  try {
    await expect(page.getByTestId('export-result').or(page.getByTestId('export-failure'))).toBeVisible({ timeout: 240_000 });
  } finally {
    clearInterval(timer);
  }
}

/** Have the player's script do something: "wear coat", "off outer". */
const tell = (page: Page, words: string) => page.evaluate((w) => void ((window as unknown as Win).__game.session.sim.runtime.vars.tell = w), words);

/** The player's clothes on every copy of the model there is, and how high each stands. */
const copies = (page: Page) => page.evaluate(() => {
  const { session, renderer3d } = (window as unknown as Win).__game;
  const node = renderer3d.nodes.get(session.sim.world.withTag('player')[0]!.id)!;
  return [node.lodHigh, node.lodMedium, node.lodLow].map((root, i) => {
    const clothes: string[] = [];
    let body: Node3D | undefined;
    root?.traverse((o) => {
      if (o.geometry && '_edge' in o.geometry.attributes) clothes.push(o.name);
      else if (o.name === 'post') body = (o as unknown as { parent: Node3D }).parent;
    });
    return { copy: i, clothes: clothes.sort(), y: Math.round((body?.position.y ?? NaN) * 1000) / 1000 };
  });
});
const all = (clothes: string[], y: number) => [0, 1, 2].map((copy) => ({ copy, clothes, y }));

const ready = (page: Page) => page.waitForFunction(() => (window as unknown as Partial<Win>).__game !== undefined, undefined, { timeout: 60_000 });

async function changesClothes(page: Page): Promise<void> {
  await wears(page, 'boots', 'tee');
  expect(await page.evaluate(() => (window as unknown as Win).__game.session.sim.runtime.vars.starts)).toBe(1);
  await tell(page, 'wear shirt');
  await wears(page, 'boots', 'shirt');
  // instead of the tee, not over it: only a game that knows both are tops before it has seen the shirt can tell
  expect(await page.evaluate(() => (window as unknown as Win).__game.session.sim.world.withTag('player')[0]!.get<{ outfit: string[] }>('mesh3d').outfit)).toEqual([garment('boots'), garment('shirt')]);
  await tell(page, 'wear coat');
  await wears(page, 'boots', 'shirt', 'coat');
  await tell(page, 'off outer');
  await wears(page, 'boots', 'shirt');
}

test('a finished game: clothes swap by their slot, are saved and loaded, and every copy of the player wears them', async () => {
  test.setTimeout(420_000);
  const { app, page, workDir, errors } = await launchEditor(undefined, {}, GL);
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('Dressed');
  await page.getByTestId('template-world-3d-mocap').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.getByTestId('editor-shell').waitFor();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
  const dir = path.join(workDir, 'Dressed');
  writeWardrobe(dir);
  fs.mkdirSync(path.join(dir, 'assets', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'scripts', 'command.ts'), 'export const command = (text: string) => text.split(" ");');
  fs.writeFileSync(path.join(dir, 'assets', 'scripts', 'Dresser.script.ts'), `import { command } from './command.ts';
export default defineScript({
  name: 'Dresser',
  start(me, game) {
    game.camera.focus(null);
    game.audio.play('equip', 0.25);
    game.particles.burst('hit', me.x, me.y, { count: 1 });
    game.ui.setText('equipment', 'Ready');
    me.mesh3d({ visible: true });
    game.vars.starts = Number(game.vars.starts ?? 0) + 1;
  },
  update(me, game) {
    const [what, which] = command(String(game.vars.tell ?? ''));
    if (!which) return;
    game.vars.tell = '';
    if (what === 'wear') me.wear(which);
    else me.takeOff(which);
  },
});
`);
  await page.evaluate(() => (window.__store as unknown as { loadScripts(): Promise<void> }).loadScripts());
  await page.evaluate(({ body, outfit }) => {
    const doc = window.__store!.doc!;
    doc.updateEntities([doc.entities.find((e) => e.tags.includes('player'))!.id], 'Dress the player', (e) => {
      delete e.components.mocapAvatar;
      // the lighter copies are shown as soon as they are there
      Object.assign(e.components.mesh3d as object, { shape: 'gltf', modelAsset: body, modelOwnSize: true, outfit, lod: { enabled: true, mediumDistance: 0, lowDistance: 0 } });
      e.components.script_Dresser = {};
    });
  }, { body: BODY, outfit: [garment('tee'), garment('boots')] });
  await page.keyboard.press('Control+s');

  const make = async (web: boolean): Promise<string> => {
    await page.getByTestId('btn-export').click();
    await expect(page.getByTestId('export-ready')).toBeVisible({ timeout: 30_000 });
    if (web) await page.getByTestId('export-for-web').check();
    await expect(page.getByTestId('export-ready')).toBeVisible({ timeout: 30_000 });
    await noteDrawnAtEachStep(page);
    await page.getByTestId('export-go').click();
    await exported(app, page);
    if (await page.getByTestId('export-failure').isVisible()) {
      throw new Error(`Export failed: ${(await page.getByTestId('export-failure').textContent())?.trim()}`);
    }
    await expect(page.getByTestId('export-result')).toBeVisible();
    // the scene's wind keeps the viewport drawing; behind the dialog it must stop while the game is made, and start again after
    const steps = await page.evaluate(() => (window as unknown as Editor).__drawn);
    expect(steps.length).toBeGreaterThan(1);
    expect(new Set(steps).size, 'the covered viewport kept drawing while the game was made').toBe(1);
    const after = await drawn(page);
    await expect.poll(() => drawn(page)).toBeGreaterThan(after);
    const exe = (await page.getByTestId('export-exe').textContent())!;
    await page.getByTestId('export-close').click();
    return exe;
  };

  // ---- the program ----
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tilewright-game-'));
  const executablePath = await make(false);
  const folder = path.dirname(await make(true));
  // Release the editor's 3D scene and contexts before running either export.
  await page.evaluate(() => window.__store!.closeProject());
  await page.getByTestId('btn-new-project').waitFor();
  const editor = await app.browserWindow(page);
  await editor.evaluate((win) => win.hide());
  const game = await launchElectron({ executablePath, args: GL, env: { ...process.env, TILEWRIGHT_GAME_TEST: '1', TILEWRIGHT_GAME_USERDATA: userData } });
  const g = await game.firstWindow();
  const failed: string[] = [];
  g.on('pageerror', (e) => failed.push(e.message));
  await ready(g);
  await changesClothes(g);
  await expect.poll(() => copies(g)).toEqual(all(['boots', 'shirt'], SOLE));

  // everybody arrives anew while each picture is looked at: nobody is ever seen without the clothes they have on
  await g.evaluate(() => {
    const w = window as unknown as Win;
    w.__seen = [];
    let lastFrame = w.__game.renderer3d.renderer.info.render.frame;
    const look = (): void => {
      const { session, renderer3d } = w.__game;
      const frame = renderer3d.renderer.info.render.frame;
      if (frame === lastFrame) {
        requestAnimationFrame(look);
        return;
      }
      lastFrame = frame;
      const node = renderer3d.nodes.get(session.sim.world.withTag('player')[0]!.id);
      for (const [tier, root] of Object.entries({ high: node?.lodHigh, medium: node?.lodMedium, low: node?.lodLow })) {
        if (!node?.outfit || !node.group.visible || !root?.visible) continue;
        let clothes = 0;
        root.traverse((o) => void (o.geometry && '_edge' in o.geometry.attributes && clothes++));
        w.__seen.push({ tier, clothes });
      }
      requestAnimationFrame(look);
    };
    w.__game.renderer3d.resetScene();
    requestAnimationFrame(look);
  });
  await expect.poll(() => g.evaluate(() => (window as unknown as Win).__seen.filter((s) => s.tier === 'low').length), { timeout: 30_000 }).toBeGreaterThan(5);
  expect(await g.evaluate(() => (window as unknown as Win).__seen.filter((s) => s.clothes !== 2))).toEqual([]);
  expect(await copies(g)).toEqual(all(['boots', 'shirt'], SOLE)); // on their soles once, not twice
  await g.screenshot({ path: shot('outfit-game.png') });

  // ---- saved, changed, loaded ----
  expect(await g.evaluate(() => (window as unknown as Win).__game.session.saveTo('slot1'))).toContain('Saved');
  await tell(g, 'off feet');
  await wears(g, 'shirt');
  await expect.poll(() => copies(g)).toEqual(all(['shirt'], 0));
  await tell(g, 'off top');
  await wears(g);
  await expect.poll(() => copies(g)).toEqual(all([], 0));
  expect(await g.evaluate(() => (window as unknown as Win).__game.session.loadFrom('slot1'))).toBe('Game loaded.');
  await wears(g, 'boots', 'shirt');

  // ---- and changing clothes all day long fills no memory of the graphics card ----
  await expect.poll(() => copies(g)).toEqual(all(['boots', 'shirt'], SOLE));
  await g.evaluate(() => {
    const w = window as unknown as Win, gl = WebGL2RenderingContext.prototype;
    const { createBuffer, deleteBuffer } = gl;
    w.__buffers = 0;
    gl.createBuffer = function () { w.__buffers++; return createBuffer.call(this); };
    gl.deleteBuffer = function (b) { if (b) w.__buffers--; deleteBuffer.call(this, b); };
  });
  const kept: number[] = [];
  for (let i = 0; i < 4; i++) {
    await tell(g, 'wear coat');
    await expect.poll(() => copies(g), { intervals: [100] }).toEqual(all(['boots', 'coat', 'shirt'], SOLE));
    await tell(g, 'off outer');
    await expect.poll(() => copies(g), { intervals: [100] }).toEqual(all(['boots', 'shirt'], SOLE));
    // Count three distinct draws, even when the GPU is still finishing a previous frame.
    await g.evaluate(() => new Promise<void>((done) => {
      const info = (window as unknown as Win).__game.renderer3d.renderer.info;
      let last = info.render.frame;
      let draws = 0;
      const check = (): void => {
        if (last !== info.render.frame) draws++;
        last = info.render.frame;
        if (draws === 3) done();
        else requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    }));
    kept.push(await g.evaluate(() => (window as unknown as Win).__buffers));
  }
  expect(kept.slice(1)).toEqual([kept[0], kept[0], kept[0]]);
  expect(failed).toEqual([]);
  await game.close();

  // ---- the page for web browsers, from a plain web server ----
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
  const server = http.createServer((req, res) => {
    const file = path.join(folder, ...decodeURIComponent(new URL(req.url!, 'http://x').pathname).split('/').filter((p) => p && p !== '..'));
    const at = fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file;
    if (!fs.existsSync(at)) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': types[path.extname(at)] ?? 'application/octet-stream' }).end(fs.readFileSync(at));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const opened = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }, url) => void new BrowserWindow({ width: 900, height: 600, webPreferences: { partition: 'web-game' } }).loadURL(url), `http://127.0.0.1:${(server.address() as AddressInfo).port}/?test`);
    const w = await opened;
    await ready(w);
    await changesClothes(w);
  } finally {
    server.close();
    server.closeAllConnections();
  }
  expect(errors.filter((e) => !/GPU stall|Autofill/.test(e))).toEqual([]);
  await app.close();
});
