import { expect, test, type Locator } from '@playwright/test';
import { createProjectViaUi, launchEditor } from './helpers';

/** Measure effective background luminance and WCAG contrast ratio of an element against its painted background. */
async function measureReadability(locator: Locator): Promise<{ bgLum: number; fgLum: number; contrast: number; fg: string; bg: string }> {
  return locator.evaluate((el) => {
    const parse = (s: string): [number, number, number, number] => {
      const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
      if (!m) return [0, 0, 0, 0];
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    };
    const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
    };
    const lum = ([r, g, b]: [number, number, number]): number => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
    };

    const chain: Element[] = [];
    for (let cur: Element | null = el; cur; cur = cur.parentElement) chain.push(cur);
    chain.reverse();
    let effBg: [number, number, number] = [255, 255, 255];
    for (const node of chain) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c[3] > 0) effBg = composite(c, effBg);
    }
    const fgRgba = parse(getComputedStyle(el).color);
    const effFg = composite(fgRgba, effBg);
    const bgLum = lum(effBg);
    const fgLum = lum(effFg);
    const contrast = (Math.max(bgLum, fgLum) + 0.05) / (Math.min(bgLum, fgLum) + 0.05);
    return {
      bgLum,
      fgLum,
      contrast,
      fg: getComputedStyle(el).color,
      bg: `rgb(${effBg.map((n) => Math.round(n)).join(', ')})`,
    };
  });
}

test('UI bug 1: changing accessibility settings does not open command palette, and Escape closes palette from any focus', async () => {
  test.setTimeout(120_000);
  const { app, page, errors } = await launchEditor();
  try {
    await createProjectViaUi(page, 'Palette Bug Check', 'starter-room');

    // Open Layers collision legend so we also verify colour-blind updates still fire
    await page.locator('.dv-tab', { hasText: 'Layers' }).click();
    await page.getByTestId('view-collision').check();
    await expect(page.getByTestId('collision-legend')).toContainText('green walk');

    // Change accessibility settings in the editor
    await page.getByTestId('btn-access').click();
    await expect(page.getByTestId('accessibility-dialog')).toBeVisible();
    await page.getByTestId('acc-zoom').selectOption('1.25');
    await page.getByTestId('acc-colourblind').check();
    await page.getByTestId('acc-close').click();
    await expect(page.getByTestId('accessibility-dialog')).toHaveCount(0);

    // Colour-blind legend updated, and Command Palette did NOT pop open
    await expect(page.getByTestId('collision-legend')).toContainText('light blue walk');
    await expect(page.getByTestId('palette')).toHaveCount(0);

    // Open Command Palette intentionally, move focus off its input, and press Escape
    await page.getByTestId('btn-palette').click();
    await expect(page.getByTestId('palette')).toBeVisible();
    await page.getByTestId('palette-input').evaluate((el) => (el as HTMLElement).blur());
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).not.toBe('palette-input');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('palette')).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('UI bug 2: ModelImporterModal and SceneTreePanel stay readable in Light theme', async () => {
  test.setTimeout(120_000);
  const { app, page, errors } = await launchEditor();
  try {
    await createProjectViaUi(page, 'Light Theme Check', 'world-3d-mocap');

    // Switch to Light theme
    await page.getByTestId('btn-theme').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');

    // Open ModelImporterModal and verify light surfaces + readable contrast across tabs
    await page.getByTestId('btn-open-model-hub').click();
    const modal = page.getByTestId('model-importer-modal');
    await expect(modal).toBeVisible();

    const modalCard = modal.locator('> div').first();
    const cardRead = await measureReadability(modalCard);
    expect(cardRead.bgLum, `modal bg=${cardRead.bg} fg=${cardRead.fg}`).toBeGreaterThan(0.6);
    expect(cardRead.contrast, `modal bg=${cardRead.bg} fg=${cardRead.fg}`).toBeGreaterThanOrEqual(4.5);

    const urlCard = modal.getByTestId('input-model-url').locator('xpath=ancestor::div[2]');
    const urlRead = await measureReadability(urlCard);
    expect(urlRead.bgLum, `url card bg=${urlRead.bg} fg=${urlRead.fg}`).toBeGreaterThan(0.6);
    expect(urlRead.contrast, `url card bg=${urlRead.bg} fg=${urlRead.fg}`).toBeGreaterThanOrEqual(4.5);

    // AI Makers tab: card and tag pill
    await modal.getByRole('button', { name: /AI 3D Model/i }).click();
    const makerTag = modal.getByText('Selfie → Full 3D Avatar (Best for Mocap)');
    await expect(makerTag).toBeVisible();
    const tagRead = await measureReadability(makerTag);
    expect(tagRead.bgLum, `maker tag bg=${tagRead.bg} fg=${tagRead.fg}`).toBeGreaterThan(0.6);
    expect(tagRead.contrast, `maker tag bg=${tagRead.bg} fg=${tagRead.fg}`).toBeGreaterThanOrEqual(4.5);

    // Presets tab: preset button
    await modal.getByRole('button', { name: /Built-in Stylized Avatars/i }).click();
    const presetBtn = modal.locator('button', { hasText: 'Full 52-expression Mocap rig' }).first();
    await expect(presetBtn).toBeVisible();
    const presetRead = await measureReadability(presetBtn);
    expect(presetRead.bgLum, `preset bg=${presetRead.bg} fg=${presetRead.fg}`).toBeGreaterThan(0.6);
    expect(presetRead.contrast, `preset bg=${presetRead.bg} fg=${presetRead.fg}`).toBeGreaterThanOrEqual(4.5);

    await modal.getByRole('button', { name: /Close/i }).click();
    await expect(modal).toHaveCount(0);

    // SceneTreePanel: Prefab popover & MOCAP badge in Light theme
    await page.locator('.dv-tab').getByText('3D Scene Tree', { exact: true }).click();
    const tree = page.getByTestId('scene-tree-panel');
    await expect(tree).toBeVisible();

    const mocapBadge = tree.getByText('MOCAP', { exact: true }).first();
    await expect(mocapBadge).toBeVisible();
    const badgeRead = await measureReadability(mocapBadge);
    expect(badgeRead.contrast, `mocap badge bg=${badgeRead.bg} fg=${badgeRead.fg}`).toBeGreaterThanOrEqual(4.5);

    await page.getByTestId('btn-add-3d-prefab').click();
    const prefabHint = tree.getByText(/No prefabs yet/);
    await expect(prefabHint).toBeVisible();
    const prefabRead = await measureReadability(prefabHint);
    expect(prefabRead.bgLum, `prefab popover bg=${prefabRead.bg} fg=${prefabRead.fg}`).toBeGreaterThan(0.6);
    expect(prefabRead.contrast, `prefab popover bg=${prefabRead.bg} fg=${prefabRead.fg}`).toBeGreaterThanOrEqual(4.5);

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('UI bug 3: 2D tutorial closes across projects and switching to a 3D project activates 3D Scene Tree', async () => {
  test.setTimeout(120_000);
  const { app, page, errors } = await launchEditor();
  try {
    // Start the 2D tutorial from Home
    await expect(page.getByTestId('project-screen')).toBeVisible();
    await page.getByTestId('btn-tutorial').click();
    await page.getByTestId('editor-shell').waitFor();
    await page.waitForFunction(() => window.__viewport !== undefined && window.__viewport.doc !== null);
    await expect(page.getByTestId('tutorial')).toBeVisible();
    await expect(page.getByTestId('tool-select')).toBeVisible();

    // Wait long enough for Dockview's debounced layout save (600ms) to persist the 2D Tools tab
    await page.waitForTimeout(800);

    // Return to Home and create a 3D project
    await page.locator('.brand').click();
    await expect(page.getByTestId('project-screen')).toBeVisible();
    await createProjectViaUi(page, 'Fresh 3D World', 'world-3d-mocap');

    // The 2D tutorial card must NOT stay open on the new 3D project
    await expect(page.getByTestId('tutorial')).toHaveCount(0);

    // The left dock must switch to 3D Scene Tree instead of staying on 2D Tools
    await expect(page.getByTestId('scene-tree-panel')).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('UI bug 4: Code workspace Watch pane shows plain prompt when not playing instead of TypeErrors', async () => {
  test.setTimeout(120_000);
  const { app, page, errors } = await launchEditor();
  try {
    await createProjectViaUi(page, 'Code Watch Check', 'starter-room');

    await page.getByTestId('btn-ws-code').click();
    const watch = page.getByTestId('watch-window');
    await expect(watch).toBeVisible();

    // Wait past the 500ms watch polling interval
    await page.waitForTimeout(1000);

    await expect(watch).toContainText('Start Play to watch values');
    await expect(watch).not.toContainText('Cannot read');
    await expect(watch).not.toContainText('TypeError');

    // Starting Play populates watch values without the idle prompt
    await page.getByTestId('btn-play').click();
    await page.waitForFunction(() => window.__play !== undefined);
    await page.getByTestId('btn-ws-code').click();
    await expect(watch).not.toContainText('Start Play to watch values');
    await expect(page.getByTestId('watch-value-me.x')).toHaveText(/^\d+(\.\d+)?$/, { timeout: 10_000 });

    // Stopping Play returns to the plain idle prompt without TypeErrors
    await page.getByTestId('btn-stop').click();
    await page.waitForTimeout(700);
    await expect(watch).toContainText('Start Play to watch values');
    await expect(watch).not.toContainText('Cannot read');

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
