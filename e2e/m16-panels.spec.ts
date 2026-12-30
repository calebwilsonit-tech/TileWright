import { expect, test } from '@playwright/test';
import { createProjectViaUi, launchEditor } from './helpers';

/** A closed panel can always come back: from the status bar's Panels menu or Tools menu; and the layout can be reset. */
test('M16: closed panels come back from the Panels menu, and the layout resets', async () => {
  test.setTimeout(120_000);
  const { page, app, errors } = await launchEditor();
  try {
    await createProjectViaUi(page, 'Panels', 'starter-room');
    const tab = (title: string) => page.locator('.dv-tab', { hasText: new RegExp(`^${title}$`) });
    await expect(tab('Inspector')).toHaveCount(1);
    await expect(tab('Console')).toHaveCount(1);
    // close Inspector and Console by their tabs' close buttons
    for (const title of ['Inspector', 'Console']) {
      await tab(title).hover();
      await tab(title).locator('.dv-default-tab-action').click();
      await expect(tab(title)).toHaveCount(0);
    }
    // the Panels menu shows them unticked; picking one brings it back
    await page.getByTestId('btn-panels').click();
    await expect(page.getByTestId('panels-inspector')).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('panels-viewport')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('panels-inspector').click();
    await expect(tab('Inspector')).toHaveCount(1);
    // Claude (hidden by default) can also be opened from the Panels menu
    await page.getByTestId('btn-panels').click();
    await page.getByTestId('panels-assistant').click();
    await expect(tab('Claude')).toHaveCount(1);
    // close several, then reset: all default panels are back where they started
    for (const title of ['Assets', 'Problems', 'Tools']) {
      await tab(title).hover();
      await tab(title).locator('.dv-default-tab-action').click();
      await expect(tab(title)).toHaveCount(0);
    }
    await page.getByTestId('btn-panels').click();
    await page.getByTestId('panels-reset').click();
    for (const title of ['Tools', 'Tiles', 'Viewport', 'Inspector', 'Assets', 'Console', 'Problems']) {
      await expect(tab(title)).toHaveCount(1);
    }
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
