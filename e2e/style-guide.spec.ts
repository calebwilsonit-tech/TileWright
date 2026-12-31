import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createProjectViaUi, launchEditor } from './helpers';

test('project style guide validates, saves, reloads and undoes a save', async () => {
  const { app, page, errors } = await launchEditor();
  try {
    await createProjectViaUi(page, 'Style guide project', 'empty');
    const file = path.join(await page.evaluate(() => window.__store!.state.project!.dir), 'style-guide.json');
    const openStyleGuide = async (): Promise<void> => {
      await page.evaluate(() => document.dispatchEvent(new CustomEvent('tw:project-settings')));
      await page.getByRole('tab', { name: 'Style guide' }).click();
    };
    await openStyleGuide();
    await page.getByLabel('Mood', { exact: true }).fill('Warm and quiet');
    const save = page.getByRole('button', { name: 'Save style guide' });
    await page.getByText('Palette', { exact: true }).click();
    const primary = page.getByLabel('Primary colour');
    await primary.fill('warm');
    await expect(page.getByTestId('ps-style-guide').getByRole('alert')).toContainText('hex colour');
    await expect(save).toBeDisabled();
    await primary.fill('#d9a05b');
    await save.click();
    await expect(page.getByText('Style guide saved.')).toBeVisible();
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({
      version: 1, overview: { mood: 'Warm and quiet' }, palette: { primary: '#d9a05b' },
    });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('project-settings')).toHaveCount(0);
    await openStyleGuide();
    await expect(page.getByLabel('Mood', { exact: true })).toHaveValue('Warm and quiet');
    await page.getByLabel('Mood', { exact: true }).fill('Bright');
    await save.click();
    await expect(page.getByText('Style guide saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Undo save' }).click();
    await expect(page.getByText('Style guide restored.')).toBeVisible();
    await expect(page.getByLabel('Mood', { exact: true })).toHaveValue('Warm and quiet');

    // A write from another tool after opening the tab must not be lost.
    const external = {
      version: 1,
      overview: { mood: 'Written by another tool', referenceKeywords: ['Clouds\nWind', 'Stone'], avoid: [] },
      rules: ['Keep the path clear.\nShow the destination.'],
    };
    await fs.writeFile(file, JSON.stringify(external));
    await page.getByLabel('Mood', { exact: true }).fill('Unsaved edit');
    await save.click();
    await expect(page.getByTestId('ps-style-guide').getByRole('alert')).toContainText('changed on disk');
    expect(JSON.parse(await fs.readFile(file, 'utf8')).overview.mood).toBe('Written by another tool');
    await page.getByRole('button', { name: 'Discard and reload' }).click();
    const mood = page.getByLabel('Mood', { exact: true });
    await expect(mood).toHaveValue(external.overview.mood);
    await mood.fill('Bright again');
    await save.click();
    await expect(page.getByText('Style guide saved.')).toBeVisible();
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({
      ...external,
      overview: { ...external.overview, mood: 'Bright again' },
    });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
