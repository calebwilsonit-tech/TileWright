import { expect, test, type Page } from '@playwright/test';
import { launchEditor, shot } from './helpers';

/** The 3D view needs WebGL2, which a machine without a graphics card only has in software. */
const launch3D = () => launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);

/** createProjectViaUi waits for the 2D view, which a 3D project never opens. */
async function create3D(page: Page, name: string, template: string): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill(name);
  await page.getByTestId(`template-${template}`).locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.getByTestId('editor-shell').waitFor();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
}

const env = () => window.__store!.doc!.env3d;

test('Make it realistic turns the look on as one undo step', async () => {
  test.setTimeout(120_000);
  const { app, page, errors } = await launch3D();
  await create3D(page, 'Plain', 'world-3d-mocap');
  const before = await page.evaluate(env);
  const card = page.getByTestId('insp-realism3d');
  await card.locator('summary').click();
  await page.getByTestId('btn-realistic').click();
  expect(await page.evaluate(env)).toMatchObject({ toneMapping: 'aces', ambientOcclusion: { enabled: true }, volumetricFog: { enabled: true }, postProcess: { enabled: true } });
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__store!.doc!.undo());
  expect(await page.evaluate(env)).toEqual(before);
  expect(errors).toEqual([]);
  await app.close();
});

test('the desert rally opens, plays and drives without a shader error', async () => {
  test.setTimeout(120_000);
  const { app, page, errors } = await launch3D();
  await create3D(page, 'Rally', 'desert-rally');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: shot('p5-realism-editor.png'), animations: 'disabled', timeout: 60_000 });
  await page.evaluate(() => window.__store!.set({ selection: ['e2'] }));
  await expect(page.getByTestId('insp-realism-material')).toContainText('rust');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-stop').waitFor();
  await page.waitForFunction(() => window.__play !== undefined);
  const carZ = () => page.evaluate(() => (window.__play!.sim.world.withTag('player')[0]!.get('transform3d') as { z: number }).z);
  const start = await carZ();
  await page.keyboard.down('w');
  await expect.poll(carZ, { timeout: 40_000 }).toBeLessThan(start - 1);
  await page.keyboard.up('w');
  // draw a frame and read it back at once: a blank or one-colour picture has almost no distinct colours
  const colours = await page.evaluate(() => {
    const r = (window as unknown as { __viewport3d: { renderer3d: { render(): void; canvas: HTMLCanvasElement } } }).__viewport3d.renderer3d;
    r.render();
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    g.drawImage(r.canvas, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!);
    return seen.size;
  });
  expect(colours).toBeGreaterThan(500);
  expect(errors).toEqual([]);
  await app.close();
});
