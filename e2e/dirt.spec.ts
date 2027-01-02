import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { launchEditor, shot } from './helpers';
import type { Renderer3D } from '@tilewright/runtime';

/** Dynamic dirt (docs/dirt.md) in the real app: a model with a dirt mask in the Desert Rally, which has sand to drive on. */

const launch3D = () => launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);

function png(size: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.set(pixel(x, y), y * (1 + size * 3) + 1 + x * 3);
  const chunk = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A white box, 2 by 1.8 by 3 metres, standing on its origin, whose material has a dirt mask: dust everywhere, mud in blotches. */
function dirtBox(): Buffer {
  const [w, h, d] = [1, 1.8, 1.5];
  const faces: [number[], number[][]][] = [
    [[0, 0, 1], [[-w, 0, d], [w, 0, d], [w, h, d], [-w, h, d]]],
    [[0, 0, -1], [[w, 0, -d], [-w, 0, -d], [-w, h, -d], [w, h, -d]]],
    [[1, 0, 0], [[w, 0, d], [w, 0, -d], [w, h, -d], [w, h, d]]],
    [[-1, 0, 0], [[-w, 0, -d], [-w, 0, d], [-w, h, d], [-w, h, -d]]],
    [[0, 1, 0], [[-w, h, d], [w, h, d], [w, h, -d], [-w, h, -d]]],
    [[0, -1, 0], [[-w, 0, -d], [w, 0, -d], [w, 0, d], [-w, 0, d]]],
  ];
  const position = new Float32Array(faces.flatMap(([, p]) => p.flat()));
  const normal = new Float32Array(faces.flatMap(([n]) => [n, n, n, n].flat()));
  const uv = new Float32Array(faces.flatMap(() => [0, 1, 1, 1, 1, 0, 0, 0]));
  const index = new Uint16Array(faces.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((i) => i + f * 4)));
  const mask = png(64, (x, y) => [255, (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? 220 : 60, 128]);
  const parts: Buffer[] = [...[position, normal, uv, index].map((a) => Buffer.from(a.buffer)), mask];
  const views: { buffer: number; byteOffset: number; byteLength: number }[] = [];
  let binary = Buffer.alloc(0);
  for (const part of parts) {
    views.push({ buffer: 0, byteOffset: binary.length, byteLength: part.length });
    binary = Buffer.concat([binary, part, Buffer.alloc((4 - (part.length % 4)) % 4)]);
  }
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'body' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'paint', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.82, 0.85, 1], metallicFactor: 0, roughnessFactor: 0.7 }, extras: { tilewrightDirt: { version: 1, mask: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 4, mimeType: 'image/png' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-w, 0, -d], max: [w, h, d] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 24, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: binary.length }],
  };
  let text = JSON.stringify(json);
  text += ' '.repeat((4 - (text.length % 4)) % 4);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + text.length + binary.length, 8);
  head.writeUInt32LE(text.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(binary.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, Buffer.from(text), binHead, binary]);
}

const SCRIPT = `export default defineScript({
  name: 'Mudder',
  update(me, game) {
    if (typeof game.vars.setDirt === 'number' && game.vars.setDirt >= 0) {
      me.dirt = game.vars.setDirt;
      game.vars.setDirt = -1;
    }
    if (game.vars.storm !== game.vars.stormWas) {
      game.vars.stormWas = game.vars.storm;
      game.look3d(game.vars.storm ? { rain: { enabled: true } } : null);
    }
    // Read the API and its backing component in the same tick. The vehicle can
    // still pick up a little dirt between ticks even with the handbrake on.
    game.vars.readDirt = me.dirt;
    game.vars.componentDirt = me.get<{ amount: number }>('dirt3d')?.amount ?? -1;
  },
});
`;

/** The middle of the screen, where the chase camera holds the back of the car: drawn now and read back at once, from inside the page. */
const install = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__grab = (box: [number, number, number, number]): number[] => {
      const view = (window as unknown as { __viewport3d: { renderer3d: Renderer3D } }).__viewport3d.renderer3d;
      const { sim } = window.__play!;
      view.syncWorld(sim.world, 0, true);
      view.render();
      const c = document.createElement('canvas');
      c.width = c.height = 48;
      const g = c.getContext('2d')!;
      g.drawImage(view.canvas, box[0] * view.canvas.width, box[1] * view.canvas.height, box[2] * view.canvas.width, box[3] * view.canvas.height, 0, 0, 48, 48);
      const car = sim.world.withTag('player')[0]!;
      const drawn = (view as unknown as { nodes: Map<number, { group: Pick<Renderer3D['scene'], 'position'> }> }).nodes.get(car.id)?.group;
      const centre = drawn?.position.clone();
      if (centre) centre.y += 0.9;
      w.__dirtGrab = {
        tick: sim.tick, amount: car.get<{ amount: number }>('dirt3d')?.amount,
        speed: car.get<{ speed: number }>('state:vehicle3d')?.speed,
        projectedCar: centre?.project(view.activeCamera).toArray(),
        camera: view.activeCamera.position.toArray(), canvas: [view.canvas.width, view.canvas.height],
      };
      return [...g.getImageData(0, 0, 48, 48).data];
    };
  });

const grabWithState = (page: Page) => page.evaluate((box) => {
  const w = window as unknown as { __grab(b: number[]): number[]; __dirtGrab: unknown };
  const pixels = w.__grab(box);
  return { pixels, state: w.__dirtGrab };
}, CAR_BACK);

const CAR_BACK: [number, number, number, number] = [0.47, 0.47, 0.06, 0.09];
const grab = (page: Page): Promise<number[]> => page.evaluate((box) => (window as unknown as { __grab(b: number[]): number[] }).__grab(box), CAR_BACK);

/** How different two grabs are: the mean difference of their colour values, 0 to 255. */
const differ = (a: number[], b: number[]): number => a.reduce((n, v, i) => n + (i % 4 === 3 ? 0 : Math.abs(v - b[i]!)), 0) / (a.length * 0.75);
/** How bright, on average: the light car gets darker as dust and mud cover it. */
const bright = (a: number[]): number => a.reduce((n, v, i) => n + (i % 4 === 3 ? 0 : v), 0) / (a.length * 0.75);

const value = (page: Page): Promise<number> => page.evaluate(() => (window.__play!.sim.world.withTag('player')[0]!.get('dirt3d') as { amount: number }).amount);
const setVar = (page: Page, name: string, v: number): Promise<void> => page.evaluate(([n, x]) => void (window.__play!.sim.runtime.vars[n as string] = x as number), [name, v] as const);

test('dirt: added in the Inspector, gathered by driving, set by a script, washed by rain, kept by a save', async () => {
  test.setTimeout(240_000);
  const { app, page, workDir, errors } = await launch3D();
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('Dirt');
  await page.getByTestId('template-desert-rally').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.getByTestId('editor-shell').waitFor();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
  const models = path.join(workDir, 'Dirt', 'assets', 'models');
  fs.mkdirSync(models, { recursive: true });
  fs.writeFileSync(path.join(models, 'dirt-box.glb'), dirtBox());

  // ---- the buggy becomes the model with a mask; the look is kept plain, so that only dirt changes the picture ----
  await page.evaluate(() => {
    const doc = window.__store!.doc!;
    // everything on the buggy, and on its parts (the tyres and spokes hang from the wheel pivots)
    const parts = new Set(['e1']);
    for (let grew = true; grew; ) {
      grew = false;
      for (const e of doc.entities) {
        const parent = (e.components.transform3d as { parent?: string } | undefined)?.parent;
        if (parent && parts.has(parent) && !parts.has(e.id)) {
          parts.add(e.id);
          grew = true;
        }
      }
    }
    parts.delete('e1');
    doc.removeEntities([...parts]);
    doc.updateEntities(['e1'], 'Use the model', (e) => {
      Object.assign(e.components.mesh3d as object, { shape: 'gltf', modelAsset: 'assets/models/dirt-box.glb', modelOwnSize: true });
      // start without Dirt so the test exercises adding it through the Inspector
      delete e.components.dirt3d;
      // its wheels are still there to drive on, with nothing drawn on them
      for (const wheel of (e.components.vehicle3d as { wheels: { node?: unknown }[] }).wheels) delete wheel.node;
    });
    const env = doc.env3d!;
    // flat sand: on a dune the car would roll down it by itself, and gather dirt while the test looks at it
    const terrain = { ...env.terrain!, baseY: 0, heights: new Array<number>((env.terrain!.segments + 1) ** 2).fill(0) };
    doc.setEnv3D({ terrain, water: { ...env.water!, enabled: false }, fogEnabled: false, volumetricFog: { ...env.volumetricFog!, enabled: false }, ambientOcclusion: { ...env.ambientOcclusion!, enabled: false }, postProcess: { ...env.postProcess!, enabled: false } });
    window.__store!.set({ selection: ['e1'] });
  });

  // ---- the Inspector: add the Dirt part, set how far to drive ----
  await page.locator('.dv-tab', { hasText: 'Inspector' }).click();
  await page.getByRole('button', { name: '+ Add 3D Component' }).click();
  await page.getByRole('button', { name: /Dirt \(gets dusty/ }).click();
  await expect(page.getByTestId('insp-dirt3d')).toBeVisible();
  await expect(page.getByTestId('missing-dirt3d')).toHaveCount(0); // it is a part of the engine, not of a plugin
  await expect(page.getByTestId('insp-dirt-amount')).toHaveValue('0');
  const full = page.getByTestId('insp-dirt-full');
  await full.fill('40');
  await full.press('Enter');
  await expect.poll(() => page.evaluate(() => (window.__store!.doc!.entities.find((e) => e.id === 'e1')!.components.dirt3d as { fullAfter: number }).fullAfter)).toBe(40);
  await page.screenshot({ path: shot('dirt-inspector.png'), animations: 'disabled', timeout: 60_000 });

  // ---- a script that reads and sets the value ----
  await page.getByTestId('btn-ws-code').click();
  await page.getByTestId('script-new-name').fill('Mudder');
  await page.getByTestId('script-template').selectOption('empty');
  await page.getByTestId('script-new').click();
  await expect(page.getByTestId('code-editor').locator('.monaco-editor')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('code-editor').locator('.monaco-editor').click();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.evaluate((t) => (window as any).__monaco.editor.getEditors()[0].getModel().setValue(t), SCRIPT);
  const scriptPath = path.join(workDir, 'Dirt', 'assets', 'scripts', 'Mudder.script.ts');
  await expect.poll(() => fs.readFileSync(scriptPath, 'utf8').trim()).toBe(SCRIPT.trim());
  await page.evaluate(() => window.__store!.recompileScripts());
  // the script API's types know `dirt`
  await expect(page.getByTestId('script-problems')).toContainText('No problems in your scripts', { timeout: 30_000 });
  await expect(page.getByTestId('code-editor').locator('.squiggly-error')).toHaveCount(0);
  await page.getByTestId('btn-ws-world').click();
  await page.evaluate(() => window.__store!.set({ selection: ['e1'] }));
  await page.locator('.dv-tab', { hasText: 'Inspector' }).click();
  await page.getByTestId('add-behavior').selectOption('script_Mudder');
  await page.getByTestId('add-behavior-ok').click();
  await page.keyboard.press('Control+s');

  // ---- play: clean, and identical on screen whether or not the car has the part ----
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-stop').waitFor();
  await page.waitForFunction(() => window.__play !== undefined);
  await install(page);
  // the model and its mask arrive when they arrive (slower on a busy machine): wait until full dirt shows at all
  await expect
    .poll(
      async () => {
        const [clean, dirty] = await page.evaluate((box) => {
          const grabbed = (window as unknown as { __grab(b: number[]): number[] }).__grab;
          const part = window.__play!.sim.world.withTag('player')[0]!.get<{ amount: number }>('dirt3d')!;
          const before = grabbed(box);
          part.amount = 1;
          const after = grabbed(box);
          part.amount = 0;
          return [before, after] as const;
        }, CAR_BACK);
        return differ(clean, dirty);
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(25);
  await page.waitForTimeout(3000); // the car lands, the camera settles
  // the few centimetres it moved on landing count; standing still after that does not
  await setVar(page, 'setDirt', 0);
  await expect.poll(() => value(page)).toBe(0);
  await page.waitForTimeout(1500);
  expect(await value(page)).toBe(0);
  const same = await page.evaluate((box) => {
    const grabbed = (window as unknown as { __grab(b: number[]): number[] }).__grab;
    const car = window.__play!.sim.world.withTag('player')[0]!;
    const part = car.get<{ amount: number }>('dirt3d')!;
    const at0 = grabbed(box);
    car.components.delete('dirt3d');
    const without = grabbed(box);
    car.set('dirt3d', part);
    part.amount = 1;
    const at1 = grabbed(box);
    part.amount = 0;
    const back = grabbed(box);
    return { at0, without, at1, back };
  }, CAR_BACK);
  expect(differ(same.at0, same.without)).toBe(0);
  expect(differ(same.back, same.without)).toBe(0);
  expect(differ(same.at1, same.without)).toBeGreaterThan(25);
  await page.screenshot({ path: shot('dirt-clean.png'), animations: 'disabled', timeout: 60_000 });

  // ---- drive: the value rises, the car on screen darkens ----
  const clean = await grab(page);
  await page.keyboard.down('w');
  await expect.poll(() => value(page), { timeout: 60_000 }).toBeGreaterThan(0.5);
  await page.keyboard.up('w');
  // the handbrake stays on from here: a car left to coast goes on gathering dirt
  await page.keyboard.down('Space');
  await expect.poll(() => page.evaluate(() => Math.abs((window.__play!.sim.world.withTag('player')[0]!.get('state:vehicle3d') as { speed: number }).speed)), { timeout: 30_000 }).toBeLessThan(0.2);
  const driven = await grab(page);
  expect(bright(clean) - bright(driven)).toBeGreaterThan(15);
  await page.screenshot({ path: shot('dirt-driven.png'), animations: 'disabled', timeout: 60_000 });

  // ---- the script reads it and sets it ----
  await expect.poll(() => page.evaluate(() => window.__play!.sim.runtime.vars.readDirt)).toBeGreaterThan(0.5);
  await expect.poll(() => page.evaluate(() => {
    const { readDirt, componentDirt } = window.__play!.sim.runtime.vars;
    return typeof readDirt === 'number' && typeof componentDirt === 'number'
      ? Math.abs(readDirt - componentDirt)
      : Infinity;
  })).toBeLessThan(0.001);
  await setVar(page, 'setDirt', 0);
  await expect.poll(() => value(page)).toBe(0);
  const washed = await grabWithState(page);
  await setVar(page, 'setDirt', 0.9);
  await expect.poll(() => value(page)).toBeCloseTo(0.9, 3);
  const caked = await grabWithState(page);
  const darkening = bright(washed.pixels) - bright(caked.pixels);
  if (darkening <= 20) {
    for (const [name, capture] of Object.entries({ washed, caked })) {
      console.log(`Dirt ${name}: ${JSON.stringify({ brightness: bright(capture.pixels), state: capture.state })}`);
      await test.info().attach(`dirt-${name}-crop`, {
        body: png(48, (x, y) => {
          const offset = (y * 48 + x) * 4;
          return [capture.pixels[offset]!, capture.pixels[offset + 1]!, capture.pixels[offset + 2]!];
        }),
        contentType: 'image/png',
      });
    }
  }
  expect(darkening).toBeGreaterThan(20);

  // ---- a saved game keeps it ----
  await page.evaluate(() => window.__play!.session.saveTo('slot1'));
  await setVar(page, 'setDirt', 0.1);
  await expect.poll(() => value(page)).toBeCloseTo(0.1, 3);
  await page.evaluate(() => window.__play!.session.loadFrom('slot1'));
  await expect.poll(() => value(page), { timeout: 20_000 }).toBeCloseTo(0.9, 3);

  // ---- wheel-deep water washes it, though the buggy's body rides above the surface ----
  const water = (enabled: boolean) =>
    page.evaluate((on) => {
      const env = window.__play!.sim.runtime.scratch.get('env3d') as Record<string, unknown>;
      window.__play!.sim.runtime.scratch.set('env3d', { ...env, water: { ...(env.water as object), enabled: on, levelY: 0.2, width: 400, depth: 400 } });
    }, enabled);
  await water(true);
  await expect.poll(() => value(page), { timeout: 30_000 }).toBeLessThan(0.5);
  await water(false);
  await setVar(page, 'setDirt', 0.9);
  await expect.poll(() => value(page)).toBeCloseTo(0.9, 3);

  // ---- rain (turned on by the script) washes it ----
  await setVar(page, 'storm', 1);
  await expect.poll(() => value(page), { timeout: 60_000 }).toBeLessThan(0.6);
  await setVar(page, 'storm', 0);
  await page.waitForTimeout(500);
  const after = await value(page);
  await page.waitForTimeout(700);
  expect(await value(page)).toBeCloseTo(after, 5);
  expect(bright(await grab(page))).toBeGreaterThan(bright(caked.pixels) + 4);

  // ---- a model that is swapped for a plain shape is let go of, with its mask ----
  await page.getByTestId('btn-stop').click();
  const painted = () => page.evaluate(() => (window as unknown as { __viewport3d: { renderer3d: { dirt: { models: Map<number, unknown> } } } }).__viewport3d.renderer3d.dirt.models.size);
  await expect.poll(painted, { timeout: 30_000 }).toBe(1);
  await page.evaluate(() => window.__store!.doc!.updateEntities(['e1'], 'A box again', (e) => Object.assign(e.components.mesh3d as object, { shape: 'box' })));
  await expect.poll(painted).toBe(0);

  expect(errors).toEqual([]);
  await app.close();
});
