import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createProjectViaUi, launchEditor } from './helpers';

test.setTimeout(120_000);

const shotsDir = process.env.TILEWRIGHT_2D_SHOTS_DIR;
async function saveShot(page: Page, name: string): Promise<void> {
  if (!shotsDir) return;
  fs.mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, name) });
}

test('2D mode parity: floating toolbar, View/Add popovers, collapsible Inspector cards, 2D Scene Tree, and Light-theme studios', async () => {
  const { app, page } = await launchEditor();
  try {
    await createProjectViaUi(page, 'TwoDParity', 'starter-room');

    // Switch explicitly into 2D Iso mode and verify floating 2D toolbar + hint
    await page.getByTestId('btn-mode-2d').click();
    await expect(page.getByTestId('vp2d-tools')).toBeVisible();
    await expect(page.getByTestId('btn-view-2d')).toBeVisible();
    await expect(page.getByTestId('btn-view-2d')).not.toHaveClass(/primary/);
    await expect(page.getByTestId('btn-add-2d')).toBeVisible();
    await expect(page.getByTestId('btn-open-sprites-2d')).toBeVisible();
    await expect(page.getByTestId('vp2d-hint')).toBeVisible();

    // Verify 2D tool pills and valid ToolId dropdown options update active tool
    await page.getByTestId('vp2d-tool-paint').click();
    await expect(page.getByTestId('select-2d-tool')).toHaveValue('paint');
    await page.getByTestId('select-2d-tool').selectOption('eraser');
    await expect(page.getByTestId('vp2d-hint')).toContainText('Erase');
    await page.getByTestId('select-2d-tool').selectOption('blocks');
    await expect(page.getByTestId('vp2d-hint')).toContainText('Blocks');
    await page.getByTestId('vp2d-tool-select').click();

    // Verify 2D View popover toggles overlays cleanly
    await page.getByTestId('btn-view-2d').click();
    await expect(page.getByTestId('popover-view-2d')).toBeVisible();
    await page.getByTestId('vp2d-toggle-collision').check();
    await expect(page.getByTestId('vp2d-toggle-collision')).toBeChecked();
    await saveShot(page, '01-2d-view-popover-dark.png');
    await page.getByTestId('vp2d-toggle-collision').uncheck();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('popover-view-2d')).toBeHidden();

    // Verify 2D + Add popover spawns a 2D Crate and selects it in collapsible tw-card Inspector
    await page.getByTestId('btn-add-2d').click();
    await expect(page.getByTestId('popover-add-2d')).toBeVisible();
    await page.getByTestId('vp2d-add-crate').click();
    await expect(page.getByTestId('insp-name')).toHaveValue('Crate');
    await expect(page.getByTestId('insp-position-2d')).toHaveClass(/tw-card/);
    await expect(page.getByTestId('insp-look-2d')).toHaveClass(/tw-card/);
    await expect(page.getByTestId('insp-sprite')).toHaveClass(/tw-card/);
    await expect(page.getByTestId('insp-collision-2d')).toHaveClass(/tw-card/);
    await saveShot(page, '02-2d-inspector-cards-dark.png');

    // Verify 2D panel ergonomics: Tools readout + aria-pressed, Tiles tw-card + readout, Assets "+ New sprite…"
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: 'tools' })));
    await expect(page.getByTestId('tool-readout')).toBeVisible();
    await page.getByTestId('tool-blocks').focus();
    await expect(page.getByTestId('tool-readout')).toContainText('Blocks');
    await page.getByTestId('tool-blocks').click();
    await expect(page.getByTestId('block-mode-add')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('tool-select').click();

    await page.evaluate(() => document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: 'tiles' })));
    await expect(page.getByTestId('tile-readout')).toBeVisible();
    await expect(page.getByTestId('tile-art')).toHaveClass(/tw-card/);
    await expect(page.getByRole('group', { name: 'Tile art' })).toBeVisible();
    await page.getByTestId('tile-stone').focus();
    await expect(page.getByTestId('tile-readout')).toContainText('stone');

    await page.evaluate(() => document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: 'assets' })));
    await expect(page.getByTestId('asset-new-sprite')).toBeVisible();
    await page.getByTestId('asset-new-sprite').click();
    await expect(page.getByTestId('studio')).toBeVisible();
    await page.evaluate(() => (window as unknown as { __store?: { set: (p: Record<string, unknown>) => void } }).__store?.set({ workspace: 'world' }));

    // Verify 2D Scene Tree tabs WITHIN Tools (no second left column), shows "+ 2D Object", hides 3D Parent selector
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: 'sceneTree' })));
    await expect(page.getByTestId('scene-tree-panel')).toBeVisible();
    await expect(page.getByTestId('btn-add-3d-node')).toHaveText('+ 2D Object');
    await expect(page.locator('.scene-tree-parent')).toHaveCount(0);
    await page.getByTestId('btn-add-3d-node').click();
    await expect(page.getByTestId('scene-tree-add-2d-menu')).toBeVisible();
    await page.getByTestId('tree-add-2d-crate').click();
    await expect(page.getByTestId('btn-mode-2d')).toHaveClass(/primary/);

    // Verify 2D compact 960x600 dock proportions: zero overlap between Viewport and Inspector, reachable + Add / Sprites
    await page.setViewportSize({ width: 960, height: 600 });
    // Dockview keeps the viewport (renderer: 'always') in an overlay that it moves in a later animation frame than the
    // grid, so on a slow renderer the viewport still has its old box just after the resize. Wait for the layout itself.
    await expect(async () => {
      const compactBounds = await page.evaluate(() => {
        const vp = document.querySelector('[data-testid="viewport"]')?.getBoundingClientRect();
        const insp = document.querySelector('[data-testid="inspector"]')?.getBoundingClientRect();
        const add = document.querySelector('[data-testid="btn-add-2d"]')?.getBoundingClientRect();
        const spr = document.querySelector('[data-testid="btn-open-sprites-2d"]')?.getBoundingClientRect();
        if (![vp, insp, add, spr].every((rect) => rect && rect.width > 0 && rect.height > 0)) return null;
        return { vpRight: vp!.right, inspLeft: insp!.left, addRight: add!.right, sprRight: spr!.right };
      });
      if (!compactBounds) throw new Error('The compact layout has missing or hidden elements.');
      expect(compactBounds.vpRight).toBeLessThanOrEqual(compactBounds.inspLeft + 2);
      expect(compactBounds.addRight).toBeLessThanOrEqual(compactBounds.vpRight + 2);
      expect(compactBounds.sprRight).toBeLessThanOrEqual(compactBounds.vpRight + 2);
    }).toPass({ timeout: 5_000 });
    await saveShot(page, '03-2d-compact-960.png');
    await page.setViewportSize({ width: 1280, height: 800 });

    // Switch to Light theme through the real app store so Dockview switches to dockview-theme-light
    await page.evaluate(() => {
      (window as unknown as { __store?: { setTheme: (t: 'light' | 'dark') => void } }).__store?.setTheme('light');
      (window as unknown as { __viewport?: { frameMap: () => void; requestRedraw: () => void } }).__viewport?.frameMap();
      (window as unknown as { __viewport?: { requestRedraw: () => void } }).__viewport?.requestRedraw();
    });
    await page.waitForTimeout(350);
    await expect(page.locator('.dockview-theme-light')).toBeVisible();

    // Verify 2D viewport canvas actually rendered non-black content after resize + theme switch
    const nonBlack2D = await page.evaluate(async () => {
      const b64 = await (window as unknown as { __viewport?: { screenshot: () => Promise<string | null> } }).__viewport?.screenshot();
      return Boolean(b64 && b64.length > 2000);
    });
    expect(nonBlack2D).toBe(true);
    await saveShot(page, '04-2d-world-light.png');

    // Open Sprite Studio via the new 2D toolbar shortcut and verify empty CTA + Light theme background
    await page.getByTestId('btn-open-sprites-2d').click();
    await expect(page.getByTestId('studio')).toBeVisible();
    await expect(page.getByTestId('studio-empty-cta')).toBeVisible();
    const studioBg = await page.locator('.studio-canvas-wrap').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(studioBg).not.toBe('rgb(26, 28, 34)');
    await saveShot(page, '05-sprite-studio-light.png');

    // Switch to UI Designer, create a screen, switch to Screen flow, and verify FlowMap uses Light theme tokens
    await page.evaluate(() => (window as unknown as { __store?: { set: (p: Record<string, unknown>) => void } }).__store?.set({ workspace: 'ui' }));
    await expect(page.locator('.ui-designer')).toBeVisible();
    const nameInput = page.getByPlaceholder('New screen name');
    if (await nameInput.isVisible().catch(() => false)) {
      await nameInput.fill('Title');
      await page.getByRole('button', { name: /\+ New screen/i }).click();
      await page.waitForTimeout(150);
    }
    const flowBtn = page.getByRole('button', { name: /Screen flow/i }).first();
    if (await flowBtn.isVisible().catch(() => false)) {
      await flowBtn.click();
      await expect(page.getByTestId('ui-flow')).toBeVisible();
      await expect(page.getByTestId('ui-flow-screen-Title')).toBeVisible();
      const flowBg = await page.getByTestId('ui-flow').evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(flowBg).not.toBe('rgb(24, 26, 34)');
    }
    await saveShot(page, '06-ui-designer-light.png');

    // Capture a matching 3D Dark screenshot for side-by-side 2D vs 3D visual comparison
    await page.evaluate(() => {
      const s = (window as unknown as { __store?: { setTheme: (t: 'light' | 'dark') => void; set: (p: Record<string, unknown>) => void } }).__store;
      s?.setTheme('dark');
      s?.set({ workspace: 'world' });
    });
    await page.getByTestId('btn-mode-3d').click();
    await expect(page.getByTestId('viewport-3d')).toBeVisible();
    await page.waitForTimeout(400);
    await saveShot(page, '07-3d-editor-dark.png');
  } finally {
    await app.close();
  }
});
