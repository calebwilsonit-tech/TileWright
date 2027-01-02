import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProjectViaUi, launchEditor, openPanel } from './helpers';

test('a project GLB can be saved to the personal library and placed in a second project', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tilewright-model-lib-'));
  const { app, page, errors } = await launchEditor(undefined, { TILEWRIGHT_LIBRARY: path.join(temp, 'library') });
  try {
    const file = 'assets/models/rally-car.glb';
    // Reuse the authored rally model without drawing the full rally level while saving it.
    const bytes = await fs.readFile(new URL('../packages/editor/src/renderer/assets/models/rally-car.glb', import.meta.url));
    await createProjectViaUi(page, 'Model Library Source', 'empty');
    const source = await page.evaluate(() => window.__store!.state.project!.dir);
    await fs.mkdir(path.join(source, 'assets/models'), { recursive: true });
    await fs.writeFile(path.join(source, file), bytes);
    await page.evaluate(() => window.__store!.loadMocapAssets());
    await openPanel(page, 'Library');
    await page.getByTestId('library-save-kind').selectOption('model');
    await page.getByTestId('library-pick-rally-car.glb').check();
    const save = page.getByTestId('library-save-go');
    const feedback = page.getByTestId('library-save-message');
    await save.click();
    await expect(feedback).toHaveText('Give it a name.');
    await expect(feedback).toHaveAttribute('role', 'alert');
    await page.getByTestId('library-save-name').fill('Library Rally Car');
    await save.click();
    await expect(feedback).toHaveText('Saved "Library Rally Car" (version 1).');
    await expect(feedback).toHaveAttribute('role', 'status');
    await expect(page.getByTestId('library-item-library-rally-car')).toBeVisible();

    await page.evaluate(() => window.__store!.closeProject());
    await createProjectViaUi(page, 'Model Library Destination', 'world-3d-mocap');
    const destination = await page.evaluate(() => window.__store!.state.project!.dir);
    await openPanel(page, 'Library');
    await page.getByTestId('library-add-library-rally-car').click();
    await expect(page.getByTestId('library-add-contents')).toContainText('3D model rally-car');
    // Deliver two Add events in one turn, before the rendered disabled state can change.
    await page.getByTestId('library-add-confirm').evaluate((button) => {
      for (let i = 0; i < 2; i++) button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    try {
      await expect(page.getByTestId('library-add-result')).toContainText('Added "Library Rally Car"');
    } catch (error) {
      const copiedBytes = await fs.stat(path.join(destination, file)).then((stat) => stat.size, () => null);
      await test.info().attach('model copy when Add failed', {
        body: JSON.stringify({ copiedBytes, expectedBytes: bytes.length }),
        contentType: 'application/json',
      });
      throw error;
    }
    expect(Buffer.compare(await fs.readFile(path.join(destination, file)), bytes)).toBe(0);
    const names = await fs.readdir(path.join(destination, 'assets/models'));
    expect(names.filter((name) => name.startsWith('rally-car'))).toEqual(['rally-car.glb']);

    await openPanel(page, 'Assets');
    await page.getByTestId('asset-model-rally-car.glb').click();
    await expect.poll(() => page.evaluate((asset) => window.__store!.doc!.entities.some(
      (entity) => (entity.components.mesh3d as { modelAsset?: string } | undefined)?.modelAsset === asset,
    ), file)).toBe(true);
    await expect.poll(() => page.evaluate(() => {
      const viewport = (window as unknown as { __viewport3d?: { renderer3d: { scene: { getObjectByName(name: string): unknown } } } }).__viewport3d;
      return !!viewport?.renderer3d.scene.getObjectByName('wheel_fl');
    })).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
