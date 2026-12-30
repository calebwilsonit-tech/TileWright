import { expect, test, type Page } from '@playwright/test';
import { launchEditor, shot } from './helpers';
import { MockAnthropic, type MockBlock } from './mock-anthropic';

const KEY = 'sk-ant-api03-TESTKEY-0123456789abcdef';
const tool = (id: string, name: string, input: unknown): MockBlock => ({ type: 'tool_use', id, name, input });

/** createProjectViaUi waits for the 2D view, which a 3D project never opens. */
async function create3D(page: Page, name: string, template: string): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill(name);
  await page.getByTestId(`template-${template}`).locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.getByTestId('editor-shell').waitFor();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
}

/** The environment and the first 3D shape's material, as saved in the scene. */
const look = (page: Page) =>
  page.evaluate(() => {
    const doc = window.__store!.doc!;
    const shape = doc.entities.find((e) => 'mesh3d' in e.components)!;
    return { name: shape.name, env: doc.env3d, material: (shape.components['mesh3d'] as { material: Record<string, unknown> }).material };
  });

test('M17: Claude reads the 3D look and makes the scene realistic, as one approved change that one undo takes back (the API is mocked)', async () => {
  test.setTimeout(240_000);
  const mock = await MockAnthropic.start();
  // software WebGL2, for a machine without a graphics card
  const { app, page, errors } = await launchEditor(undefined, { TILEWRIGHT_ASSISTANT_BASE_URL: mock.url }, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);
  await create3D(page, 'Look Game', 'world-3d-mocap');
  await page.locator('.dv-tab', { hasText: 'Claude' }).click();
  await page.getByTestId('key-input').fill(KEY);
  await page.getByTestId('key-save').click();
  await expect(page.getByTestId('key-saved')).toBeVisible();
  const before = await look(page);

  mock.enqueue(
    { content: [tool('r1', 'get_3d_look', {})] },
    { content: [tool('r2', 'make_realistic', { environment: { exposure: 0.9, postProcess: { bloomStrength: 0.8 } }, objects: [{ target: before.name, surface: 'rock', roughness: 0.95, metalness: 0 }] })] },
    { content: [{ type: 'text', text: 'Done.' }] },
  );
  await page.getByTestId('assistant-input').fill('Make this scene look realistic.');
  await page.getByTestId('assistant-send').click();

  // a card with what will change; nothing has changed yet
  await expect(page.getByTestId('proposal')).toContainText('ambient occlusion', { timeout: 30_000 });
  await expect(page.getByTestId('proposal')).toContainText(before.name);
  expect(await look(page)).toEqual(before);

  await page.getByTestId('proposal-apply').click();
  await expect(page.getByTestId('assistant-working')).toHaveCount(0, { timeout: 20_000 });
  const after = await look(page);
  expect(after.env).toMatchObject({ toneMapping: 'aces', exposure: 0.9, ambientOcclusion: { enabled: true }, volumetricFog: { enabled: true }, postProcess: { enabled: true, bloomStrength: 0.8, bloomThreshold: 1 } });
  expect(after.material).toMatchObject({ surface: 'rock', roughness: 0.95, metalness: 0 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: shot('m17-assistant-realistic.png') });

  await page.getByTestId('btn-undo').click(); // one step takes all of it back
  expect(await look(page)).toEqual(before);
  expect(errors).toEqual([]);
  await app.close();
  await mock.close();
});
