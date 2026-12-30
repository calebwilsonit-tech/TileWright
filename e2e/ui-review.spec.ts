import { expect, test, type Locator, type Page } from '@playwright/test';
import { clickMenu, createProjectViaUi, launchEditor } from './helpers';

test.setTimeout(120_000);

async function inspect(page: Page, name: string) {
  await page.getByTestId('scene-tree-panel').getByText(name, { exact: true }).and(page.locator('span')).click();
  await expect(page.getByTestId('insp-name')).toHaveValue(name);
}

async function enter(field: Locator, value: string) {
  await field.fill(value);
  await field.press('Enter');
  await expect(field).toHaveValue(value);
}

async function fits(page: Page) {
  const info = await page.getByTestId('inspector').evaluate((panel) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const clipped = [...panel.querySelectorAll<HTMLInputElement>('input[type=number]')].filter((field) => {
      if (!field.getClientRects().length) return false;
      const css = getComputedStyle(field);
      ctx.font = css.font;
      return field.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) < ctx.measureText('-123.45').width;
    }).map((el) => el.parentElement?.textContent);
    const right = panel.getBoundingClientRect().left + panel.clientWidth;
    const outside = [...panel.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > right + 1);
    return { clipped, overflow: panel.scrollWidth - panel.clientWidth, outside: outside.slice(0, 4).map((el) => el.outerHTML.slice(0, 100)) };
  });
  expect(info).toEqual({ clipped: [], overflow: 0, outside: [] });
}

test('Signed transform and camera axes fit desktop and laptop docks', async () => {
  const { page, app, errors } = await launchEditor();
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await createProjectViaUi(page, 'Signed values', 'world-3d-mocap');
    await inspect(page, 'AI Mocap Hero');
    await fits(page);
    await inspect(page, 'Main Camera 3D');
    const inspector = page.getByTestId('inspector');
    await inspector.getByText('Advanced camera settings').click();
    const fields = inspector.locator('[data-testid=insp-transform3d] input, [data-testid=insp-camera3d] > .insp-grid input');
    await expect(fields).toHaveCount(12);
    for (const field of await fields.all()) await enter(field, '-123.45');
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(350);
    for (const field of await fields.all()) await expect(field).toHaveValue('-123.45');
    await fits(page);
    const radius = inspector.getByLabel('Spring-arm radius (m)');
    await radius.fill('0.01');
    await radius.press('Enter');
    await expect(radius).toHaveValue('0.05');
    await enter(radius, '0.68');
    expect(await page.evaluate(() => window.__store!.doc!.getEntity('e2')!.components.camera3d)).toMatchObject({ springArmRadius: 0.68, offsetX: -123.45, offsetY: -123.45, offsetZ: -123.45 });
    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

for (const start of ['empty', 'world-3d-mocap']) {
  test('Dock proportions and reachable viewport controls starting in ' + start, async () => {
    const { page, app, errors } = await launchEditor();
    try {
      const id = (s: string) => page.getByTestId(s);
      await page.setViewportSize({ width: 1920, height: 1080 });
      await createProjectViaUi(page, 'Dock round trip', start);
      const size = async () => {
        await page.waitForTimeout(250);
        const data = await id('viewport-3d-bar').evaluate((bar) => {
          const viewport = bar.parentElement!.getBoundingClientRect();
          const inspector = document.querySelector('[data-testid=inspector]')!.getBoundingClientRect();
          return { width: viewport.width, share: viewport.width / innerWidth, inspector: inspector.width / innerWidth,
            rows: bar.clientHeight, overflow: bar.scrollWidth - bar.clientWidth };
        });
        expect(data.share, JSON.stringify(data)).toBeGreaterThan(0.53);
        expect(data.inspector).toBeLessThan(0.3);
        expect(data.rows).toBeLessThan(45);
        expect(data.overflow).toBe(0);
        return data.width;
      };
      let zoom = 1;
      for (const [width, height, factor] of [[1920, 1080, 1], [1280, 720, 1], [1280, 720, 1.25], [960, 600, 1]] as const) {
        if (zoom !== factor) {
          await clickMenu(page, 'view', 'menu-access');
          await id('acc-zoom').selectOption(String(factor));
          await id('acc-close').click();
          zoom = factor;
        }
        await page.setViewportSize({ width, height });
        await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(factor);
        const initial = await size();
        const modes = start === 'empty' ? ['3d', '2d'] : ['2d', '3d'];
        for (const mode of modes) {
          await id('btn-mode-' + mode).click();
          await expect(id(mode === '3d' ? 'scene-tree-panel' : 'tool-select')).toBeVisible();
          const w = await size();
          if (mode === modes[1]) expect(Math.abs(w - initial)).toBeLessThan(6);
          if (mode === '3d') {
            if (start === 'empty') await expect(id('empty-scene-cta')).toContainText('terrain you can sculpt');
            if (w < 850) {
              await id('viewport-more').click();
              await expect(id('select-3d-tool')).toBeVisible();
              await id('btn-snap-3d').click();
              await page.keyboard.press('Escape');
              await expect(id('select-3d-tool')).toBeHidden();
            }
            await page.getByTitle('Camera presets, snapping, helpers & performance overlays').click();
            await id('btn-perf-hud').check();
            await id('btn-perf-hud').uncheck();
            await page.keyboard.press('Escape');
            await fits(page);
          }
        }
      }
      expect(errors).toEqual([]);
    } finally { await app.close(); }
  });
}

test('Keyboard navigation, modal focus restoration and Light Home contrast', async () => {
  const { page, app, errors } = await launchEditor();
  try {
    const id = (s: string) => page.getByTestId(s);
    const key = (k: string) => page.keyboard.press(k);
    const tabTo = async (target: Locator) => {
      for (let i = 0; i < 40 && !await target.evaluate((el) => el === document.activeElement); i++) await key('Tab');
      await expect(target).toBeFocused();
    };
    await tabTo(id('btn-theme'));
    await key('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const sample = id('hub-continue-banner').getByRole('button', { name: /Open The Last Storytender/i });
    const ratio = await sample.evaluate((el) => {
      const lum = (rgb: string) => {
        const [r, g, b] = rgb.match(/\d+/g)!.map(Number).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const a = lum(getComputedStyle(el).backgroundColor);
      const b = lum(getComputedStyle(el.querySelector('span')!).color);
      return (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    await tabTo(id('btn-new-project'));
    await key('Enter');
    await expect(id('project-name-input')).toBeFocused();
    await key('Shift+Tab');
    await expect(id('btn-create-project')).toBeFocused();
    await key('Tab');
    await expect(id('project-name-input')).toBeFocused();
    await key('Escape');
    await expect(id('btn-new-project')).toBeFocused();
    await key('Enter');
    await expect(id('project-name-input')).toBeFocused();
    await key('Enter');
    await id('editor-shell').waitFor();
    await tabTo(id('menu-file'));
    await key('Enter');
    await key('ArrowDown');
    await expect(id('menu-new-scene')).toBeFocused();
    await key('ArrowUp');
    await expect(id('menu-close-project')).toBeFocused();
    await key('ArrowRight');
    await expect(id('menu-dropdown-edit').getByRole('menuitem', { name: /Copy/ })).toBeFocused();
    await key('ArrowLeft');
    await expect(id('menu-new-scene')).toBeFocused();
    await key('Enter');
    await expect(id('new-scene-name')).toBeFocused();
    await key('Shift+Tab');
    await expect(id('new-scene-ok')).toBeFocused();
    const gizmo = await page.evaluate(() => window.__store!.state.gizmoMode);
    await key(gizmo === 'rotate' ? 'r' : 'e');
    expect(await page.evaluate(() => window.__store!.state.gizmoMode)).toBe(gizmo);
    await key('Escape');
    await expect(id('menu-file')).toBeFocused();
    await key('ArrowUp');
    await expect(id('menu-close-project')).toBeFocused();
    await key('Escape');
    await expect(id('menu-file')).toBeFocused();
    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

test('Home cards match New game and Learn guides a keyboard-only courtyard run', async () => {
  const { page, app, errors } = await launchEditor();
  try {
    const id = (s: string) => page.getByTestId(s);
    await page.setViewportSize({ width: 1280, height: 720 });
    const images = new Set([await id('sample-last-storytender').locator('img').getAttribute('src')]);
    for (const template of ['world-3d-mocap', 'desert-rally', 'side-scroller-25d', 'starter-room', 'empty']) {
      const card = id('hub-template-' + template);
      await card.click();
      const choice = id('template-' + template);
      await expect(choice).toBeChecked();
      const label = choice.locator('..');
      await expect(label).toBeInViewport({ ratio: 0.98 });
      await expect(id('project-name-input')).toBeFocused();
      await expect(label.locator('strong')).toHaveText(await card.locator('.hub-card-title').innerText());
      if (template !== 'empty') {
        const src = await card.locator('img').getAttribute('src');
        expect(src).toBeTruthy();
        await expect(label.locator('img')).toHaveAttribute('src', src!);
        images.add(src);
      }
      await expect(id('new-project-modal').locator('section h3')).toHaveText(['3D', '2.5D', '2D']);
      await page.keyboard.press('Escape');
    }
    expect(images.size).toBe(5);
    await id('hub-nav-samples').click();
    await expect(id('sample-last-storytender')).toContainText('Open copy');
    await expect(page.getByText('Create from template')).toHaveCount(4);
    await id('hub-nav-learn').click();
    await expect(id('btn-tutorial')).toBeVisible();
    await id('btn-tutorial-3d').click();
    await expect(id('tutorial')).toHaveAttribute('data-step', 'courtyard');
    await page.waitForFunction(() => !!window.__viewport?.doc);
    await page.keyboard.press('F5');
    await expect(id('tutorial')).toHaveAttribute('data-step', 'pad');
    await page.waitForFunction(() => !!window.__play);
    await page.keyboard.down('w');
    try {
      await expect(id('tutorial')).toHaveAttribute('data-step', 'crystal', { timeout: 8000 });
      await page.waitForFunction(() => window.__play!.sim.world.withTag('player')[0]!.require<{ z: number }>('transform3d').z < 7, undefined, { timeout: 6000 });
    } finally { await page.keyboard.up('w'); }
    await page.keyboard.press('Escape');
    await expect(id('tutorial')).toHaveAttribute('data-step', 'wires3d');
    await id('tutorial-next').click();
    await expect(id('tutorial')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

test('Material texture authoring and custom shaders compile before applying', async () => {
  const { page, app, errors } = await launchEditor();
  try {
    await createProjectViaUi(page, 'Shader lab', 'world-3d-mocap');
    await inspect(page, 'Smile Gate');
    const mesh = page.getByTestId('insp-mesh3d');
    const material = () => page.evaluate(() => (window.__store!.doc!.getEntity('e3')!.components.mesh3d as { material: object }).material);
    await mesh.getByText(/Advanced · PBR/).click();
    await enter(mesh.getByLabel('UV Offset X'), '-0.35');
    await enter(mesh.getByLabel('UV Offset Y'), '0.8');
    await enter(mesh.getByLabel('Emissive map'), 'assets/glow.png');
    expect(await material()).toMatchObject({ uvOffsetX: -0.35, uvOffsetY: 0.8, emissiveMapAsset: 'assets/glow.png' });
    await mesh.getByLabel('Shader Preset').selectOption('custom');
    const vs = 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }';
    const fs = 'void main(){ gl_FragColor = vec4(0.2,0.9,0.1,1.0); }';
    await mesh.getByLabel('Load Vertex shader').setInputFiles({ name: 'gate.vert', mimeType: 'text/plain', buffer: Buffer.from(vs) });
    await expect(mesh.getByRole('textbox', { name: 'Vertex shader', exact: true })).toHaveValue(vs);
    await mesh.getByRole('textbox', { name: 'Fragment shader', exact: true }).fill('void main(){ invalid; }');
    await mesh.getByText('Preview GLSL').click();
    await expect(mesh.getByRole('alert')).toContainText('Fragment');
    await expect(mesh.getByText('Apply shader')).toBeDisabled();
    expect(await material()).not.toHaveProperty('customFragmentShader');
    await mesh.getByRole('textbox', { name: 'Fragment shader', exact: true }).fill(fs);
    await mesh.getByText('Preview GLSL').click();
    await expect(mesh.locator('canvas')).toBeVisible();
    await mesh.getByText('Apply shader').click();
    expect(await material()).toMatchObject({ shaderPreset: 'custom', customVertexShader: vs, customFragmentShader: fs });
    await fits(page);
    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

test('Maximize and restore a tool, recall and delete a named layout, switch style and open specialist tools', async () => {
  const { page, app, errors } = await launchEditor();
  try {
    await createProjectViaUi(page, 'Tools', 'world-3d-mocap');
    const id = (s: string) => page.getByTestId(s);
    await clickMenu(page, 'tools', 'menu-tool-graphs');
    const graph = id('graph-panel');
    const original = (await graph.boundingBox())!;
    await page.getByRole('button', { name: 'Maximize Graph', exact: true }).click();
    await expect.poll(async () => (await graph.boundingBox())!.width).toBeGreaterThan(original.width + 200);
    await page.getByRole('button', { name: 'Restore Graph', exact: true }).click();
    await expect.poll(async () => (await graph.boundingBox())!.width).toBe(original.width);
    await clickMenu(page, 'view', 'menu-layouts');
    await page.getByLabel('Layout name').fill('Scripting');
    await page.getByText('Save layout', { exact: true }).click();
    await page.keyboard.press('Escape');
    await clickMenu(page, 'view', 'menu-reset-layout');
    await expect(graph).toHaveCount(0);
    await clickMenu(page, 'view', 'menu-layouts');
    await page.getByText('Recall', { exact: true }).click();
    await expect(graph).toBeVisible();
    await id('btn-panels').click();
    await id('panels-menu').getByRole('menuitem', { name: 'Named layouts…' }).click();
    await page.getByRole('button', { name: 'Delete Scripting' }).click();
    await expect(page.getByText('Recall', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(id('btn-panels')).toBeFocused();
    await clickMenu(page, 'view', 'menu-style');
    await expect(page.locator('html')).toHaveAttribute('data-ui', 'studio');
    await clickMenu(page, 'view', 'menu-style');
    await expect(page.locator('html')).toHaveAttribute('data-ui', 'classic');
    await page.locator('.dv-tab').getByText('Viewport', { exact: true }).click();
    await id('btn-open-model-hub').click();
    const tabs = page.locator('.model-tabs');
    expect(await tabs.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await tabs.locator('button').evaluateAll((buttons) => new Set(buttons.map((b) => b.getBoundingClientRect().top)).size)).toBe(1);
    await page.keyboard.press('Escape');
    await expect(id('btn-open-model-hub')).toBeFocused();
    await id('btn-ws-mocap').click();
    await expect(id('mocap-studio')).toBeVisible();
    expect(await id('mocap-studio').innerText()).not.toMatch(/\p{Extended_Pictographic}/u);
    await expect(id('mocap-studio').locator('button.primary:visible')).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

test('Narrow docks, Mocap left column, Terrain brush, Face3D sliders, Panels separation, and Home Tutorial thumbnail', async () => {
  const { page, app, errors } = await launchEditor();
  try {
    const id = (s: string) => page.getByTestId(s);

    // 1. Home Tutorial card renders a real loaded thumbnail image (naturalWidth > 0)
    const tutorialImg = id('btn-tutorial').locator('img');
    await expect(tutorialImg).toBeVisible();
    expect(await tutorialImg.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

    // 2. Open default 3D project and verify zero horizontal overflow on narrow left docks
    await page.setViewportSize({ width: 1280, height: 720 });
    await createProjectViaUi(page, 'Polish Verify', 'world-3d-mocap');

    // Switch to 2D at 1280x720 -> Tools panel must have ZERO horizontal overflow
    await id('btn-mode-2d').click();
    await expect(id('tools-panel')).toBeVisible();
    await page.waitForTimeout(250);
    const toolsOverflow = await id('tools-panel').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(toolsOverflow).toBeLessThanOrEqual(1);

    // Switch back to 3D and resize to 960x600 -> Scene Tree must have ZERO horizontal overflow & readable node names
    await id('btn-mode-3d').click();
    await expect(id('scene-tree-panel')).toBeVisible();
    await page.setViewportSize({ width: 960, height: 600 });
    await page.waitForTimeout(300);
    const treeMetrics = await id('scene-tree-panel').evaluate((el) => {
      const firstRowName = el.querySelector<HTMLElement>('.scene-tree-name');
      return {
        overflow: el.scrollWidth - el.clientWidth,
        nameWidth: firstRowName ? firstRowName.getBoundingClientRect().width : 0,
        nameText: firstRowName?.textContent ?? '',
      };
    });
    expect(treeMetrics.overflow).toBeLessThanOrEqual(1);
    expect(treeMetrics.nameWidth).toBeGreaterThan(60);
    expect(treeMetrics.nameText).toContain('AI Mocap Hero');

    // 3. Mocap Studio left column at 1280x720 -> ZERO horizontal overflow
    await page.setViewportSize({ width: 1280, height: 720 });
    await id('btn-ws-mocap').click();
    await expect(id('mocap-left-col')).toBeVisible();
    await page.waitForTimeout(250);
    const mocapLeftOverflow = await id('mocap-left-col').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(mocapLeftOverflow).toBeLessThanOrEqual(1);

    // 4. Return to World workspace and verify Terrain brush size & strength controls update state cleanly
    await id('btn-ws-world').click();
    await expect(id('viewport-3d-bar')).toBeVisible();
    if (await id('viewport-more').isVisible()) await id('viewport-more').click();
    await id('select-3d-tool').selectOption('sculpt-raise');
    await expect(id('terrain-brush-bar')).toBeVisible();
    await id('terrain-brush-radius').fill('7.5');
    await id('terrain-brush-strength').fill('1.25');
    expect(await page.evaluate(() => ({
      store: window.__store!.state.terrainBrush,
      vp: (window as unknown as { __viewport3d?: { getBrushParams(): { radius: number; strength: number } } }).__viewport3d?.getBrushParams(),
    }))).toEqual({
      store: { radius: 7.5, strength: 1.25 },
      vp: { radius: 7.5, strength: 1.25 },
    });
    await id('terrain-brush-done').click();
    await expect(id('terrain-brush-bar')).toHaveCount(0);

    // 5. Face3D expression sliders on the humanoid hero update entity face3d.weights cleanly
    await inspect(page, 'AI Mocap Hero');
    const faceCard = id('insp-face3d');
    await expect(faceCard).toBeVisible();
    await faceCard.locator('summary').click();
    await id('face3d-jawOpen').fill('0.75');
    await id('face3d-mouthSmileLeft').fill('0.6');
    expect(await page.evaluate(() => window.__store!.doc!.getEntity('e1')!.components.face3d)).toMatchObject({
      weights: { jawOpen: 0.75, mouthSmileLeft: 0.6 },
    });
    await fits(page);
    await id('face3d-reset').click();
    expect(await page.evaluate(() => window.__store!.doc!.getEntity('e1')!.components.face3d)).toMatchObject({
      weights: {},
    });

    // 6. Panels menu cleanly manages core docked panels + Layouts without duplicating specialist Tools menu editors
    await id('btn-panels').click();
    const panelsMenu = id('panels-menu');
    await expect(panelsMenu).toBeVisible();
    await expect(panelsMenu.getByTestId('panels-sceneTree')).toBeVisible();
    await expect(panelsMenu.getByTestId('panels-events')).toHaveCount(0);
    await expect(panelsMenu.getByTestId('panels-graphs')).toHaveCount(0);
    await expect(panelsMenu.getByTestId('panels-tools')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(panelsMenu).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

test('Each mode remembers its own dragged Inspector width and named layouts survive restarting', async () => {
  const first = await launchEditor();
  const { page } = first;
  const width = (p: Page) => p.getByTestId('inspector').evaluate((el) => el.clientWidth);
  const drag = async (dx: number) => {
    const divider = page.locator('.dv-horizontal > .dv-sash-container > .dv-sash').last();
    const rect = (await divider.boundingBox())!;
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up();
  };
  let three: number;
  let iso: number;
  try {
    await createProjectViaUi(page, 'Custom widths', 'world-3d-mocap');
    const initial = await width(page);
    await drag(-80);
    three = await width(page);
    expect(three).toBeGreaterThan(initial + 65);
    await clickMenu(page, 'view', 'menu-layouts');
    await page.getByLabel('Layout name').fill('Wide Inspector');
    await page.getByText('Save layout', { exact: true }).click();
    await page.keyboard.press('Escape');
    await page.getByTestId('btn-mode-2d').click();
    await expect(page.getByTestId('tools-panel')).toBeVisible();
    await drag(100);
    iso = await width(page);
    expect(iso).toBeLessThan(three - 85);
    await page.getByTestId('btn-mode-3d').click();
    await expect.poll(() => width(page)).toBe(three);
    await clickMenu(page, 'view', 'menu-reset-layout');
    await expect.poll(() => width(page)).toBe(initial);
    // Wait for the editor's debounced settings write, including the inactive 2D mode.
    await expect.poll(() => page.evaluate(async () => {
      const settings = await window.tilewright.settings.get();
      return Object.keys((settings.layout as { modes?: object })?.modes ?? {}).sort();
    })).toEqual(['2d', '3d']);
    expect(first.errors).toEqual([]);
  } finally { await first.app.close(); }

  const second = await launchEditor(first.base);
  try {
    const p = second.page;
    await p.getByTestId('recent-item').first().click();
    await expect(p.getByTestId('scene-tree-panel')).toBeVisible();
    await clickMenu(p, 'view', 'menu-layouts');
    await expect(p.getByText('Wide Inspector', { exact: true })).toBeVisible();
    await p.getByText('Recall', { exact: true }).click();
    await expect.poll(() => width(p)).toBe(three);
    await p.getByTestId('btn-mode-2d').click();
    await expect(p.getByTestId('tools-panel')).toBeVisible();
    await expect.poll(() => width(p)).toBe(iso);
    expect(second.errors).toEqual([]);
  } finally { await second.app.close(); }
});
