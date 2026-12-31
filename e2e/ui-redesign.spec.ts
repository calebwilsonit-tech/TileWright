import { expect, test } from '@playwright/test';
import { clickMenu, createProjectViaUi, launchEditor, openPanel } from './helpers';

test('UI redesign 1: Hub Home page has sidebar, short continue banner, honest template cards, real project thumbnails, tutorial card, no M1/M2 links, and working light theme', async () => {
  test.setTimeout(150_000);
  const { app, page, errors } = await launchEditor();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.getByTestId('project-screen')).toBeVisible();

    // Sidebar navigation & no M1/M2 dev links
    for (const id of ['home', 'projects', 'samples', 'learn', 'studios']) {
      await expect(page.getByTestId(`hub-nav-${id}`)).toBeVisible();
    }
    await expect(page.getByTestId('open-sample-m1')).toHaveCount(0);
    await expect(page.getByTestId('open-sample-m2')).toHaveCount(0);
    await expect(page.getByTestId('project-screen')).not.toContainText('M1: walking square');
    await expect(page.getByTestId('project-screen')).not.toContainText('M2: multi-level room');

    // Short continue banner (~quarter of window height)
    const bannerBox = await page.getByTestId('hub-continue-banner').boundingBox();
    expect(bannerBox).not.toBeNull();
    expect(bannerBox!.height).toBeGreaterThan(120);
    expect(bannerBox!.height).toBeLessThanOrEqual(720 * 0.35);

    // Honest template cards mapped to real templates
    for (const tpl of ['world-3d-mocap', 'desert-rally', 'side-scroller-25d', 'starter-room', 'empty']) {
      await expect(page.getByTestId(`hub-template-${tpl}`)).toBeVisible();
    }

    // Sample card with real thumbnail + Tutorial card
    const sampleCard = page.getByTestId('sample-last-storytender');
    await expect(sampleCard).toBeVisible();
    await expect(sampleCard.locator('img')).toHaveCount(1);
    const sampleImgOk = await sampleCard.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    expect(sampleImgOk).toBe(true);
    await expect(page.getByTestId('btn-tutorial')).toBeVisible();

    // Zero emojis on Home screen
    const homeEmojiCount = await page.getByTestId('project-screen').evaluate((el) => ((el as HTMLElement).innerText.match(/\p{Extended_Pictographic}/gu) ?? []).length);
    expect(homeEmojiCount).toBe(0);

    // Light theme works cleanly on Home
    await page.getByTestId('btn-theme').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await page.getByTestId('btn-theme').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

    // Create a 3D project, wait for viewport, return Home -> real thumbnail is captured & displayed in Continue banner and Recent grid!
    await createProjectViaUi(page, 'Thumb Test 3D', 'world-3d-mocap');
    await page.waitForTimeout(500);
    await page.getByTestId('btn-home').click();
    await expect(page.getByTestId('project-screen')).toBeVisible();

    await expect(page.getByTestId('hub-continue-banner')).toContainText('Thumb Test 3D');
    const heroImg = page.getByTestId('hub-continue-banner').locator('img.hub-hero-img');
    await expect(heroImg).toBeVisible();
    expect(await heroImg.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth >= 200)).toBe(true);

    const recentImg = page.getByTestId('recent-item').first().locator('img');
    await expect(recentImg).toBeVisible();
    expect(await recentImg.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth >= 200)).toBe(true);

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('UI redesign 2: Editor has real menu bar, slim toolbar with zero overflow across sizes/zoom, 6 default panels with large viewport, and thumbnail asset browser', async () => {
  test.setTimeout(150_000);
  const { app, page, errors } = await launchEditor();
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await createProjectViaUi(page, 'Editor Layout 3D', 'world-3d-mocap');

    // All 7 top-level menus exist
    for (const m of ['file', 'edit', 'view', 'scene', 'project', 'tools', 'help']) {
      await expect(page.getByTestId(`menu-${m}`)).toBeVisible();
    }

    // Default 3D layout has ~6 panels (Scene Tree, Viewport, Inspector, Assets, Console, Problems)
    const tabCount = await page.locator('.dv-tab').count();
    expect(tabCount).toBe(6);
    await expect(page.getByTestId('assets-panel')).toBeVisible();
    await expect(page.getByTestId('asset-tiles')).toBeVisible();

    // Viewport gets the dominant share of the screen at 1920x1080
    await page.waitForTimeout(250);
    const vpShare = await page.evaluate(() => {
      const r = document.querySelector('[data-testid="viewport-3d"]')?.getBoundingClientRect();
      return r ? (r.width * r.height) / (window.innerWidth * window.innerHeight) : 0;
    });
    expect(vpShare).toBeGreaterThan(0.52);

    // Zero emojis in visible 3D editor chrome
    const editorEmojiCount = await page.getByTestId('editor-shell').evaluate((el) => ((el as HTMLElement).innerText.match(/\p{Extended_Pictographic}/gu) ?? []).length);
    expect(editorEmojiCount).toBe(0);

    // Zero toolbar overflow at 1280x720, 1280x720 @ 125% zoom, and 960x600
    const checkNoOverflow = async (label: string) => {
      const info = await page.evaluate(() => {
        const tb = document.querySelector('[data-testid="toolbar"]') as HTMLElement;
        const play = document.querySelector('[data-testid="btn-play"]') as HTMLElement;
        const exp = document.querySelector('[data-testid="btn-export"]') as HTMLElement;
        const tbR = tb.getBoundingClientRect();
        const playR = play.getBoundingClientRect();
        const expR = exp.getBoundingClientRect();
        return {
          overflow: tb.scrollWidth - tb.clientWidth,
          playVisible: playR.left >= tbR.left - 1 && playR.right <= tbR.right + 1,
          exportVisible: expR.left >= tbR.left - 1 && expR.right <= tbR.right + 1,
        };
      });
      expect(info.overflow, `${label}: toolbar overflow`).toBeLessThanOrEqual(1);
      expect(info.playVisible, `${label}: Play button clipped`).toBe(true);
      expect(info.exportVisible, `${label}: Export button clipped`).toBe(true);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(200);
    await checkNoOverflow('1280x720');

    // 125% zoom at 1280x720
    await clickMenu(page, 'view', 'menu-access');
    await page.getByTestId('acc-zoom').selectOption('1.25');
    await page.getByTestId('acc-close').click();
    await page.waitForTimeout(200);
    await checkNoOverflow('1280x720 @ 125%');

    // Reset zoom to 100% and check 960x600 min window
    await clickMenu(page, 'view', 'menu-access');
    await page.getByTestId('acc-zoom').selectOption('1');
    await page.getByTestId('acc-close').click();
    await page.setViewportSize({ width: 960, height: 600 });
    await page.waitForTimeout(200);
    await checkNoOverflow('960x600');

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('UI redesign 3: Tools menu opens hidden panels full-size over viewport, command palette works, and saved layouts persist cleanly', async () => {
  test.setTimeout(150_000);
  const first = await launchEditor();
  const { page, errors } = first;
  try {
    await createProjectViaUi(page, 'Tools Fullsize', 'world-3d-mocap');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(200);

    const vpBox = await page.getByTestId('viewport-3d').boundingBox();
    expect(vpBox).not.toBeNull();

    // Open Logic graphs from Tools menu -> opens full-size tab in the same group as Viewport!
    await clickMenu(page, 'tools', 'menu-tool-graphs');
    await expect(page.getByTestId('graph-panel')).toBeVisible();
    const graphBox = await page.getByTestId('graph-panel').boundingBox();
    expect(graphBox).not.toBeNull();
    expect(graphBox!.height).toBeGreaterThan(vpBox!.height * 0.8);
    const dockWidths = await page.locator('.dv-groupview').evaluateAll((groups) => groups.map((group) => ({
      tabs: group.querySelector('.dv-tabs-and-actions-container')?.textContent,
      width: group.getBoundingClientRect().width,
    })));
    expect(graphBox!.width, JSON.stringify(dockWidths)).toBeGreaterThan(vpBox!.width * 0.8);

    // Open Event sheets, Story, Data, Mixer, Playbot from Tools menu
    for (const [menuId, panelTestId] of [
      ['menu-tool-events', 'events-panel'],
      ['menu-tool-story', 'story-panel'],
      ['menu-tool-data', 'data-panel'],
      ['menu-tool-mixer', 'mixer-panel'],
      ['menu-tool-playbot', 'playbot-panel'],
    ] as const) {
      await clickMenu(page, 'tools', menuId);
      await expect(page.getByTestId(panelTestId)).toBeVisible();
    }

    // Command palette still opens any panel cleanly
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('Show panel: Viewport');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('viewport-3d')).toBeVisible();

    // Wait for debounced layout save, restart editor, and verify saved layout restores without error
    await page.waitForTimeout(800);
    await first.app.close();

    const second = await launchEditor(first.base);
    try {
      await second.page.getByTestId('recent-item').first().click();
      await second.page.getByTestId('editor-shell').waitFor();
      await expect(second.page.locator('.dv-tab', { hasText: /^Graph$/ })).toHaveCount(1);
      await expect(second.page.getByTestId('viewport-3d')).toBeVisible();
      expect(second.errors).toEqual([]);
    } finally {
      await second.app.close();
    }
    expect(errors).toEqual([]);
  } catch (e) {
    await first.app.close().catch(() => undefined);
    throw e;
  }
});

test('UI redesign 4 & 5: Empty scene shows first-step buttons, and 3D vs 2D projects hide each other’s mode-only controls', async () => {
  test.setTimeout(150_000);
  const { app, page, errors } = await launchEditor();
  try {
    // 1. Empty scene first-step buttons
    await createProjectViaUi(page, 'Empty First Steps', 'empty');
    await expect(page.getByTestId('empty-scene-cta')).toBeVisible();
    await expect(page.getByTestId('empty-add-ground')).toBeVisible();
    await expect(page.getByTestId('empty-add-character')).toBeVisible();
    await expect(page.getByTestId('empty-make-ai')).toBeVisible();

    // 2D mode hides 3D-only controls (no 3D Scene Tree tab, no Characters/Animate toolbar buttons)
    await expect(page.locator('.dv-tab', { hasText: '3D Scene Tree' })).toHaveCount(0);
    await expect(page.getByTestId('btn-ws-mocap')).toHaveCount(0);
    await expect(page.getByTestId('btn-ws-anim3d')).toHaveCount(0);
    await expect(page.getByTestId('btn-ws-sprites')).toBeVisible();
    await expect(page.getByTestId('scene-map-size-2d')).toBeVisible();

    // Click "Add a character" -> spawns character and dismisses empty-scene prompt
    await page.getByTestId('empty-add-character').click();
    await expect(page.getByTestId('empty-scene-cta')).toHaveCount(0);
    expect(await page.evaluate(() => window.__store!.doc!.entities.length)).toBe(1);

    // 2. Switch to a new empty scene in 3D mode and test "Add ground" + 3D hides 2D-only controls
    await clickMenu(page, 'file', 'menu-new-scene');
    await page.getByTestId('new-scene-name').fill('Blank 3D');
    await page.getByTestId('new-scene-ok').click();
    await page.waitForFunction(() => window.__store!.doc!.name === 'Blank 3D');
    await page.getByTestId('btn-mode-3d').click();
    await expect(page.getByTestId('empty-scene-cta')).toBeVisible();

    // 3D mode hides 2D-only controls (no Tools/Tiles tabs, no 2D Map size in Scene Inspector, no 2D cells in status bar)
    await expect(page.locator('.dv-tab', { hasText: /^Tools$/ })).toHaveCount(0);
    await expect(page.locator('.dv-tab', { hasText: /^Tiles$/ })).toHaveCount(0);
    await expect(page.getByTestId('scene-tree-panel')).toBeVisible();
    await expect(page.getByTestId('btn-ws-mocap')).toBeVisible();
    await expect(page.getByTestId('btn-ws-anim3d')).toBeVisible();
    await expect(page.getByTestId('btn-ws-sprites')).toHaveCount(0);
    await expect(page.getByTestId('scene-map-size-2d')).toHaveCount(0);
    await expect(page.getByTestId('statusbar')).not.toContainText('cells');

    // Clicking "Add ground" enables 3D terrain and dismisses empty-scene prompt
    await page.getByTestId('empty-add-ground').click();
    await expect(page.getByTestId('empty-scene-cta')).toHaveCount(0);
    expect(await page.evaluate(() => window.__store!.doc!.env3d?.terrain?.enabled)).toBe(true);

    // Selecting a 3D entity shows Transform 3D without duplicate 2D Position
    await page.evaluate(() => window.__store!.add3DNode('box', { name: 'Crate 3D' }));
    await expect(page.getByTestId('insp-transform3d')).toBeVisible();
    await expect(page.getByTestId('insp-position-2d')).toHaveCount(0);

    // "Make something with AI" in a fresh empty scene opens Claude panel
    await clickMenu(page, 'file', 'menu-new-scene');
    await page.getByTestId('new-scene-name').fill('AI Empty');
    await page.getByTestId('new-scene-ok').click();
    await page.waitForFunction(() => window.__store!.doc!.name === 'AI Empty');
    await expect(page.getByTestId('empty-scene-cta')).toBeVisible();
    await page.getByTestId('empty-make-ai').click();
    await expect(page.getByTestId('empty-scene-cta')).toHaveCount(0);
    await expect(page.locator('.dv-tab', { hasText: 'Claude' })).toBeVisible();

    // Nothing lost: 2D Tools can still be opened on demand via Tools menu or Command Palette if desired
    await openPanel(page, 'Layers');
    await expect(page.getByTestId('layers-panel')).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
