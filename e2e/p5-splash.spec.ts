import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createProjectViaUi, launchEditor } from './helpers';

test('the "Made with Tilewright" card starts on for a new game and off for one made before it', async () => {
  const { app, page, errors } = await launchEditor();
  await createProjectViaUi(page, 'Splash Game', 'starter-room');
  const box = page.getByTestId('export-made-with');
  await page.getByTestId('btn-export').click();
  await expect(box).toBeChecked();
  await page.getByTestId('export-close').click();
  await expect(box).toHaveCount(0);

  // closing saved the choice, and a saved choice is kept whatever the flag says
  const saved = path.join(await page.evaluate(() => window.__store!.state.project!.dir), 'export-settings.json');
  await expect.poll(() => fs.existsSync(saved)).toBe(true);

  // the same game as an older version would have left it: no such flag and no saved choice
  fs.rmSync(saved);
  await page.evaluate(() => {
    const compat = { ...window.__store!.state.project!.project.compat };
    delete compat['madeWithSplash'];
    return window.__store!.updateProjectSettings({ compat });
  });
  await page.getByTestId('btn-export').click();
  await expect(box).not.toBeChecked();
  expect(errors).toEqual([]);
  await app.close();
});
