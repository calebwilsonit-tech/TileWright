import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { clickMenu, createProjectViaUi, launchEditor } from './helpers';

test.setTimeout(120_000);

const v4ShotsDir = process.env.TILEWRIGHT_V4_SHOTS_DIR;
async function saveV4Shot(page: Page, name: string): Promise<void> {
  if (!v4ShotsDir) return;
  fs.mkdirSync(v4ShotsDir, { recursive: true });
  await page.screenshot({ path: path.join(v4ShotsDir, name) });
}

// 1x1 bright cyan PNG for testing PBR texture picker thumbnails and relinking
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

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
        const read = () => id('viewport-3d-bar').evaluate((bar) => {
          const viewport = bar.parentElement!.getBoundingClientRect();
          const inspector = document.querySelector('[data-testid=inspector]')!.getBoundingClientRect();
          const dock = bar.closest('main')!.getBoundingClientRect();
          return { width: viewport.width, share: viewport.width / innerWidth, inspector: inspector.width / innerWidth,
            settled: viewport.width > 0 && viewport.left >= dock.left - 1 && viewport.right <= inspector.left + 1 && Math.abs(inspector.right - dock.right) <= 1,
            rows: bar.clientHeight, overflow: bar.scrollWidth - bar.clientWidth };
        });
        // A stable measurement can still belong to the previous window size. Wait for both docks to fit
        // their new container before recording the width used as the round-trip baseline.
        let data = await read();
        let previous = data.settled ? data.width : -1;
        await expect.poll(async () => {
          data = await read();
          const stable = data.settled && Math.abs(data.width - previous) <= 1;
          previous = data.settled ? data.width : -1;
          return stable;
        }, { message: 'Dockview should settle within the resized workspace' }).toBe(true);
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
        await expect.poll(() => page.evaluate(() => Math.abs(innerWidth - Math.round(innerWidth)))).toBe(0);
        await expect.poll(() => page.evaluate((expected) => Math.abs(innerWidth - expected) <= 4, Math.round(width / factor))).toBe(true);
        const initial = await size();
        const modes = start === 'empty' ? ['3d', '2d'] : ['2d', '3d'];
        for (const mode of modes) {
          await id('btn-mode-' + mode).click();
          await expect(id(mode === '3d' ? 'scene-tree-panel' : 'tool-select')).toBeVisible();
          let w = 0;
          await expect(async () => {
            w = await size();
            if (mode === modes[1]) expect(Math.abs(w - initial)).toBeLessThan(6);
          }).toPass({ timeout: 4000 });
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
    await page.evaluate(() => {
      const seen = new Set<string>();
      (window as unknown as { __seenHudStages?: Set<string> }).__seenHudStages = seen;
      const record = () => {
        const st = document.querySelector('[data-testid="play-objective-hud"]')?.getAttribute('data-stage');
        if (st) seen.add(st);
      };
      record();
      const obs = new MutationObserver(record);
      obs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-stage'], childList: true });
      (window as unknown as { __hudObs?: MutationObserver }).__hudObs = obs;
    });
    await page.keyboard.down('w');
    try {
      await expect(id('tutorial')).toHaveAttribute('data-step', 'crystal', { timeout: 8000 });
      await expect(id('play-objective-hud')).toHaveAttribute('data-stage', 'complete', { timeout: 8000 });
      const seenStages = await page.evaluate(() => {
        (window as unknown as { __hudObs?: MutationObserver }).__hudObs?.disconnect();
        return [...((window as unknown as { __seenHudStages?: Set<string> }).__seenHudStages ?? [])];
      });
      expect(seenStages).toContain('gate_open');
      await expect(id('tutorial-crystal-complete')).toBeVisible();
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
    await expect(mesh.getByTestId('shader-editor').getByRole('alert')).toContainText('Fragment');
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

test('B→S Items 1–6: courtyard sync, compact docks, materials/shader, unified workspaces, contrast/a11y, real 3D thumbnails & Discard safety', async () => {
  test.setTimeout(180_000);
  const { page, app, errors, workDir } = await launchEditor();
  const id = (s: string) => page.getByTestId(s);
  const contrastOf = (loc: Locator) =>
    loc.evaluate((el) => {
      const parse = (rgb: string) => {
        const m = rgb.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
        return m.slice(0, 3) as [number, number, number];
      };
      const lum = ([r, g, b]: [number, number, number]) => {
        const [lr, lg, lb] = [r, g, b].map((v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
      };
      const findBg = (node: Element | null): [number, number, number] => {
        let cur: Element | null = node;
        while (cur) {
          const bg = getComputedStyle(cur).backgroundColor;
          const nums = bg.match(/[\d.]+/g)?.map(Number) ?? [];
          if (bg !== 'transparent' && (nums.length < 4 || (nums[3] ?? 1) > 0.05)) {
            return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
          }
          cur = cur.parentElement;
        }
        return [255, 255, 255];
      };
      const fgLum = lum(parse(getComputedStyle(el).color));
      const bgLum = lum(findBg(el));
      return { ratio: (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05), bgLum, fgLum };
    });

  try {
    // --- Item 5 & 6 (Home Light contrast >= 4.5:1 & de-duplicated Home hero) ---
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(id('hub-continue-banner')).not.toContainText('Desert Rally');
    await saveV4Shot(page, 'home-empty-dark-1280.png');
    await id('btn-theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const navContrast = await contrastOf(id('hub-nav-home'));
    expect(navContrast.ratio, JSON.stringify(navContrast)).toBeGreaterThanOrEqual(4.5);
    await saveV4Shot(page, 'home-empty-light-1280.png');
    await id('btn-theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // --- Item 1 (Courtyard lesson: play-only label hidden in Edit, pad sync, step-off latch, premature Esc, crystal completion & restart) ---
    await id('hub-nav-learn').click();
    await id('btn-tutorial-3d').click();
    await expect(id('tutorial')).toHaveAttribute('data-step', 'courtyard');
    await page.waitForFunction(() => !!window.__viewport?.doc);
    await page.waitForTimeout(400);

    // Edit mode hides playOnly gate sign
    const editLabelCount = await page.evaluate(() => {
      const vp = (window as unknown as { __viewport3d?: { renderer3d: { nodes: Map<number, { label?: unknown }> } } }).__viewport3d;
      if (!vp) return -1;
      return [...vp.renderer3d.nodes.values()].filter((n) => Boolean(n.label)).length;
    });
    expect(editLabelCount).toBe(0);
    await saveV4Shot(page, 'courtyard-edit-dark-1280.png');

    // Start Play, step onto pad, step back off pad, verify gate stays latched & premature Esc does NOT advance past crystal
    await page.keyboard.press('F5');
    await expect(id('play-objective-hud')).toHaveAttribute('data-stage', 'pad');
    await page.keyboard.down('w');
    try {
      await expect(id('play-objective-hud')).toHaveAttribute('data-stage', 'gate_open', { timeout: 8000 });
    } finally {
      await page.keyboard.up('w');
    }
    await expect(id('tutorial')).toHaveAttribute('data-step', 'crystal');
    // Step back off pad and wait briefly
    await page.keyboard.down('s');
    await page.waitForTimeout(350);
    await page.keyboard.up('s');
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => window.__play!.sim.world.withTag('gate')[0]!.require<{ y: number }>('transform3d').y)).toBeGreaterThan(2.0);
    await expect(id('play-objective-hud')).toHaveAttribute('data-stage', 'gate_open');

    // Premature Escape before reaching crystal must NOT advance tutorial to wires3d
    await page.keyboard.press('Escape');
    await expect(id('tutorial')).toHaveAttribute('data-step', 'crystal');

    // Restart Play -> resets cleanly to 'pad', then complete through crystal
    await page.keyboard.press('F5');
    await expect(id('play-objective-hud')).toHaveAttribute('data-stage', 'pad');
    await page.keyboard.down('w');
    try {
      await expect(id('play-objective-hud')).toHaveAttribute('data-stage', 'complete', { timeout: 10_000 });
      await expect(id('tutorial-crystal-complete')).toBeVisible();
      await saveV4Shot(page, 'courtyard-play-complete.png');
    } finally {
      await page.keyboard.up('w');
    }
    await page.keyboard.press('Escape');
    await expect(id('tutorial')).toHaveAttribute('data-step', 'wires3d');
    await id('tutorial-next').click();

    // --- Item 3 (Material controls + Undo, missing texture diagnostic in field & Problems, asset picker + relink, expanded Shader Editor) ---
    await inspect(page, 'Smile Gate');
    const mesh = id('insp-mesh3d');
    await enter(mesh.getByLabel('Environment intensity'), '2.2');
    await enter(mesh.getByLabel('Normal strength'), '1.8');
    await mesh.getByLabel('Flat shading').check();
    expect(await page.evaluate(() => (window.__store!.doc!.getEntity('e3')!.components.mesh3d as { material: object }).material)).toMatchObject({
      envMapIntensity: 2.2,
      normalScale: 1.8,
      flatShading: true,
    });
    // Undo flat shading via Edit -> Undo
    await clickMenu(page, 'edit', 'menu-undo');
    expect(await page.evaluate(() => (window.__store!.doc!.getEntity('e3')!.components.mesh3d as { material: { flatShading: boolean } }).material.flatShading)).toBe(false);

    // Add a real texture file to project & test missing texture diagnostic -> picker relink
    const projDir = await page.evaluate(() => window.__store!.state.project!.dir);
    fs.mkdirSync(path.join(projDir, 'assets', 'textures'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'assets', 'textures', 'checker.png'), TINY_PNG_BYTES);

    await mesh.getByText(/Advanced · PBR/).click();
    await enter(mesh.getByLabel('Emissive map'), 'assets/glow.png');
    await expect(id('tex-error-emissiveMapAsset')).toContainText('Missing file: assets/glow.png');
    await expect(id('problem-count')).not.toHaveText('No problems');
    await expect(id('problem-count')).toContainText('problem');
    await saveV4Shot(page, 'material-missing-tex.png');

    // Open project texture picker, verify real thumbnail, click to relink -> problem clears!
    await id('tex-pick-emissiveMapAsset').click();
    const picker = id('tex-picker-emissiveMapAsset');
    await expect(picker).toContainText('checker.png');
    const pickerImg = picker.locator('img').first();
    await expect(pickerImg).toBeVisible();
    await expect.poll(() => pickerImg.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await picker.getByText('checker.png').click();
    await expect(id('tex-error-emissiveMapAsset')).toHaveCount(0);
    await expect(id('problem-count')).toHaveText('No problems');

    // Expanded resizable Custom GLSL Shader Editor with preview + diagnostics together
    await mesh.getByLabel('Shader Preset').selectOption('custom');
    await id('shader-expand').click();
    const modal = id('shader-editor-modal');
    await expect(modal).toBeVisible();
    await modal.getByRole('textbox', { name: 'Fragment shader', exact: true }).fill('void main(){ broken; }');
    await id('shader-modal-preview').click();
    await expect(id('shader-diagnostics')).toContainText('Fragment');
    await modal.getByRole('textbox', { name: 'Fragment shader', exact: true }).fill('void main(){ gl_FragColor = vec4(0.85,0.2,0.9,1.0); }');
    await id('shader-modal-preview').click();
    await expect(id('shader-diagnostics')).toContainText('Compiled cleanly');
    await saveV4Shot(page, 'shader-editor-modal.png');
    await id('shader-modal-apply').click();
    await expect(modal).toHaveCount(0);

    // --- Item 2 & 5 (Compact 960x600 working space, unclipped Tools menu, keyboard Scene Tree readout, task-specific dock collapse, toolbar Layouts) ---
    await page.setViewportSize({ width: 960, height: 600 });
    await page.waitForTimeout(350);
    // 0px horizontal overflow on toolbar
    expect(await id('toolbar').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    // Unclipped Tools menu at 960x600
    await id('menu-tools').click();
    const toolsDrop = id('menu-dropdown-tools');
    await expect(toolsDrop).toBeVisible();
    const toolsMetrics = await toolsDrop.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { bottom: r.bottom, right: r.right, scrollOverflowY: el.scrollHeight - el.clientHeight };
    });
    expect(toolsMetrics.bottom).toBeLessThanOrEqual(600);
    expect(toolsMetrics.right).toBeLessThanOrEqual(960);
    expect(toolsMetrics.scrollOverflowY).toBeLessThanOrEqual(2);
    await saveV4Shot(page, 'tools-menu-960.png');
    await page.keyboard.press('Escape');

    // Keyboard full-name readout for truncated node names in Scene Tree at 960x600
    await page.evaluate(() => {
      window.__store!.doc!.updateEntities(['e4'], 'Long name', (e) => {
        e.name = 'Courtyard Gate Pressure Pad Trigger Volume';
      });
    });
    await id('scene-tree-row-e1').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(id('scene-tree-readout')).toContainText('Courtyard Gate Pressure Pad Trigger Volume');

    // Comfortable 2D Tiles height at 960x600 (never crushed to ~109px)
    await id('btn-mode-2d').click();
    await expect(id('tiles-panel')).toBeVisible();
    await page.waitForTimeout(300);
    const tilesH960 = await id('tiles-panel').evaluate((el) => el.getBoundingClientRect().height);
    expect(tilesH960).toBeGreaterThanOrEqual(145);
    await saveV4Shot(page, 'compact-2d-960.png');
    await id('btn-mode-3d').click();
    await page.waitForTimeout(250);
    await saveV4Shot(page, 'compact-3d-960.png');

    // Check 1280x720 @ 125% and 1920x1080 @ 125%
    await clickMenu(page, 'view', 'menu-access');
    await id('acc-zoom').selectOption('1.25');
    await id('acc-close').click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(300);
    await saveV4Shot(page, 'compact-3d-1280-125.png');
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForTimeout(300);
    await saveV4Shot(page, 'compact-3d-1920-125.png');
    await clickMenu(page, 'view', 'menu-access');
    await id('acc-zoom').selectOption('1');
    await id('acc-close').click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(250);

    // Task-specific dock collapse for Story / Mixer / Graph + easy toggle back + toolbar Layouts menu
    await clickMenu(page, 'tools', 'menu-tool-story');
    await expect(id('story-panel')).toBeVisible();
    await expect(id('story-empty-state')).toBeVisible();
    await expect(id('btn-toggle-side-docks')).toHaveAttribute('aria-pressed', 'true');
    await expect(id('inspector')).toBeHidden();
    await id('btn-toggle-side-docks').click();
    await expect(id('inspector')).toBeVisible();
    await id('btn-toolbar-layouts').click();
    await expect(id('toolbar-layouts-menu')).toBeVisible();
    await page.keyboard.press('Escape');

    // --- Item 4 (Empty-state cards on Graph, Story, Code, UI; Light Keyframe Animator; Model Importer separation) ---
    await clickMenu(page, 'tools', 'menu-tool-graphs');
    await expect(id('graph-empty-state')).toBeVisible();
    await expect(id('graph-empty-new')).toBeVisible();
    await saveV4Shot(page, 'graph-empty-dark-1280.png');

    await id('btn-ws-ui').click();
    await expect(id('ui-empty-state')).toBeVisible();
    await expect(id('ui-empty-create-hud')).toBeVisible();

    await id('btn-ws-code').click();
    await expect(id('code-empty-state')).toBeVisible();
    await expect(id('code-empty-create')).toBeVisible();

    // Light mode Keyframe Animator must have light timeline strip with high contrast & zero emojis
    await clickMenu(page, 'view', 'menu-theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await id('btn-ws-anim3d').click();
    await expect(id('animator-3d-view')).toBeVisible();
    const animTimeline = await contrastOf(id('anim3d-timeline'));
    expect(animTimeline.bgLum, JSON.stringify(animTimeline)).toBeGreaterThan(0.7);
    expect(animTimeline.ratio, JSON.stringify(animTimeline)).toBeGreaterThanOrEqual(4.5);
    expect(await id('animator-3d-view').innerText()).not.toMatch(/\p{Extended_Pictographic}/u);
    await saveV4Shot(page, 'anim3d-light-1280.png');

    // Model Importer separation & accurate format list across routes
    await id('btn-ws-world').click();
    await page.locator('.dv-tab').getByText('Viewport', { exact: true }).click();
    await id('btn-open-model-hub').click();
    const hub = id('model-importer-modal');
    await expect(hub).toContainText('Import 3D File / URL');
    await expect(hub).toContainText('Create / Avatar');
    await expect(id('model-drop-zone')).toContainText('.glb, .gltf, .vrm, .fbx, .obj, .stl, .ply');
    await expect(hub).toContainText('Download from direct https:// URL (.glb, .gltf, .vrm, .fbx, .obj, .stl, .ply');
    await saveV4Shot(page, 'model-importer-light.png');
    await page.keyboard.press('Escape');

    // --- Item 6 (Real 3D thumbnail capture even when temporarily in 2D Iso + Discard NEVER writes thumbnail) ---
    // Switch to 2D Iso, Save, then return Home: thumbnail must STILL be a real 3D WebGL scene render!
    await id('btn-mode-2d').click();
    await page.keyboard.press('Control+s');
    await expect(id('dirty')).toHaveText('Saved', { timeout: 6000 });
    await id('btn-home').click();
    await id('project-screen').waitFor();
    const thumbFile = path.join(projDir, '.tilewright', 'thumbnail.jpg');
    expect(fs.existsSync(thumbFile)).toBe(true);
    expect(fs.statSync(thumbFile).size).toBeGreaterThan(4000);
    // Verify the Home hero shows the loaded 3D thumbnail with sky/scene color richness (not flat dark/empty)
    const thumbStats = await id('hub-continue-banner').locator('img.hub-hero-img').evaluate((img: HTMLImageElement) => {
      const c = document.createElement('canvas');
      c.width = 120;
      c.height = 68;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0, 120, 68);
      const data = ctx.getImageData(0, 0, 120, 68).data;
      let blueTop = 0;
      let nonBlack = 0;
      for (let y = 0; y < 68; y++) {
        for (let x = 0; x < 120; x++) {
          const i = (y * 120 + x) * 4;
          const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
          if (r + g + b > 40) nonBlack++;
          if (y < 14 && b > r + 15) blueTop++;
        }
      }
      return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, nonBlack, blueTop };
    });
    expect(thumbStats.naturalWidth).toBeGreaterThan(200);
    expect(thumbStats.nonBlack).toBeGreaterThan(4000);
    // 3D Courtyard sky has blue sky pixels at the top of the frame (2D Iso background is solid dark #0d0f13!)
    expect(thumbStats.blueTop, JSON.stringify(thumbStats)).toBeGreaterThan(100);
    await saveV4Shot(page, 'home-3d-thumb-light-1280.png');
    await id('btn-theme').click();
    await saveV4Shot(page, 'home-3d-thumb-dark-1280.png');

    // Discard safety: open a fresh project, remove any auto-captured thumbnail, make unsaved edit, close with Discard -> MUST NOT write thumbnail!
    await createProjectViaUi(page, 'Discard Safety 3D', 'world-3d-mocap');
    const discardDir = path.join(workDir, 'Discard Safety 3D');
    const discardThumb = path.join(discardDir, '.tilewright', 'thumbnail.jpg');
    // Wait for the initial auto-thumbnail capture to finish writing before removing it so it cannot race with Discard.
    await expect.poll(() => fs.existsSync(discardThumb) && fs.statSync(discardThumb).size > 0, { timeout: 6000 }).toBe(true);
    fs.rmSync(discardThumb, { force: true });
    expect(fs.existsSync(discardThumb)).toBe(false);
    await page.evaluate(() => {
      window.__store!.doc!.updateEntities(['e1'], 'Unsaved move', (e) => {
        e.name = 'Unsaved Hero';
      });
    });
    await expect(id('dirty')).toHaveText('Unsaved changes');
    // Default test mode answers 'discard' to project:unsaved
    await id('btn-home').click();
    await id('project-screen').waitFor();
    expect(fs.existsSync(discardThumb)).toBe(false);

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
