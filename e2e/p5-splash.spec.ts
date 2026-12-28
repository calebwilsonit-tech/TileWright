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

  // the same game as an older version would have left it: no such flag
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
