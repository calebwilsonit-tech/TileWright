import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const shot = (name: string): string => {
  const dir = path.join(root, 'e2e', '.artifacts');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
};

export interface Launched {
  app: ElectronApplication;
  page: Page;
  /** Folder the native "choose folder" dialog answers with. */
  workDir: string;
  errors: string[];
}

type LaunchOptions = NonNullable<Parameters<typeof electron.launch>[0]>;
let activeTest: TestInfo | undefined;
const runningApps = new Set<ElectronApplication>();

/** Launch an editor or exported game and clean up any apps left by the preceding test in this worker. */
export async function launchElectron(options: LaunchOptions): Promise<ElectronApplication> {
  const currentTest = test.info();
  if (activeTest !== currentTest) {
    activeTest = currentTest;
    const previous = [...runningApps];
    runningApps.clear();
    await Promise.all(previous.map(async (app) => {
      await app.evaluate(({ app }) => app.exit()).catch(() => undefined);
      await app.close().catch(() => undefined);
    }));
  }
  const app = await electron.launch(useHostedGraphics(options));
  runningApps.add(app);
  app.once('close', () => runningApps.delete(app));
  return app;
}

function useHostedGraphics(options: LaunchOptions): LaunchOptions {
  if (process.env.TILEWRIGHT_E2E_SOFTWARE_GL !== '1') return options;
  // Mesa llvmpipe on Linux and Direct3D WARP on Windows leave WebGL2 enabled on virtual displays.
  const driver = process.platform === 'win32' ? 'd3d11-warp' : 'gl';
  const args = (options.args ?? []).filter((arg) =>
    !arg.startsWith('--use-gl=') && !arg.startsWith('--use-angle=') && arg !== '--enable-unsafe-swiftshader' && arg !== '--ignore-gpu-blocklist');
  args.push('--use-gl=angle', `--use-angle=${driver}`, '--ignore-gpu-blocklist');
  const env = { ...process.env, ...options.env, ...(process.platform === 'linux' ? { LIBGL_ALWAYS_SOFTWARE: '1' } : {}) };
  return { ...options, args, env };
}

/** Start the editor with a throwaway user-data folder and a fixed answer for folder dialogs. */
export async function launchEditor(reuseBase?: string, extraEnv: Record<string, string> = {}, extraArgs: string[] = []): Promise<Launched & { base: string }> {
  const base = reuseBase ?? fs.mkdtempSync(path.join(os.tmpdir(), 'tilewright-e2e-'));
  const workDir = path.join(base, 'projects');
  const userData = path.join(base, 'userdata');
  fs.mkdirSync(workDir, { recursive: true });
  const app = await launchElectron({
    args: [path.join(root, 'packages', 'editor'), `--user-data-dir=${userData}`, ...extraArgs],
    env: { ...process.env, TILEWRIGHT_TEST_DIR: workDir, ...extraEnv },
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.setViewportSize({ width: 1500, height: 920 }).catch(() => undefined);
  return { app, page, workDir, errors, base };
}

/** The app's screen, busy flags and messages, or a note that the renderer no longer answers. */
async function describeApp(page: Page, errors: string[]): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const state = page.evaluate((errors) => {
    const s = window.__store!.state;
    const host = (testId: string) => {
      const node = document.querySelector(`[data-testid="${testId}"]`);
      if (!node) return null;
      const canvas = node.querySelector('canvas');
      return { width: node.clientWidth, height: node.clientHeight, canvas: canvas && [canvas.width, canvas.height] };
    };
    return JSON.stringify({
      screen: s.screen, busy: s.busy, navigating: s.navigating, project: s.project?.project.name ?? null,
      workspace: s.workspace, renderMode: s.renderMode, document: Boolean(window.__store!.doc), log: s.log.slice(-5), errors,
      tabs: Array.from(document.querySelectorAll('.dv-tab')).map((tab) => ({ title: tab.textContent, active: tab.classList.contains('dv-active-tab') })),
      viewport: typeof window.__viewport, doc: Boolean(window.__viewport?.doc), host2d: host('viewport'),
      viewport3d: typeof (window as Window & { __viewport3d?: unknown }).__viewport3d, host3d: host('viewport-3d'),
    });
  }, errors.slice(-10)).catch((error: Error) => `state unreadable (${error.message})`);
  const silent = new Promise<string>((resolve) => { timer = setTimeout(() => resolve('the renderer did not answer within 5s'), 5_000); });
  try {
    return await Promise.race([state, silent]);
  } finally {
    clearTimeout(timer);
  }
}

/** Create a project from a template through the UI and wait for the editor to appear. */
export async function createProjectViaUi(page: Page, name: string, template: string): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill(name);
  // click the whole card (a list of nine can scroll, and a page zoomed in makes the little radio a hard target)
  await page.getByTestId(`template-${template}`).locator('..').click();
  await expect(page.getByTestId(`template-${template}`)).toBeChecked();
  const errors: string[] = [];
  const pageError = (error: Error): void => { errors.push(error.stack?.split('\n').slice(0, 5).join('\n') ?? error.message); };
  page.on('pageerror', pageError);
  try {
    await page.getByTestId('btn-create-project').click();
    await page.getByTestId('editor-shell').waitFor();
    await page.waitForFunction(() => window.__viewport !== undefined && window.__viewport.doc !== null);
  } catch (error) {
    // CI sometimes gets stuck here and the trace cannot say where, so record what the app was doing
    console.log(`project "${name}" did not open: ${await describeApp(page, errors)}`);
    throw error;
  } finally {
    page.off('pageerror', pageError);
  }
  // the older starters (a room, a dungeon) were made when every project had the action-adventure parts; these tests build on them
  if (['empty-iso', 'starter-room', 'puzzle-dungeon'].includes(template)) {
    await page.evaluate(() => window.__store!.updateProjectSettings({ plugins: ['combat', 'inventory', 'story', 'ai', 'lighting', 'storytender'] }));
  }
  await page.waitForTimeout(400);
}

/** Open a panel tab if already docked, or open it via the Tools menu. */
export async function openPanel(page: Page, name: string): Promise<void> {
  await page.locator('.dv-tab', { hasText: /^Viewport$/ }).waitFor();
  const tab = page.locator('.dv-tab').getByText(name, { exact: true });
  if ((await tab.count()) > 0) {
    try {
      await tab.click({ timeout: 4000 });
      return;
    } catch {
      /* layout may have rebuilt right after project reload; fall through to Tools menu */
    }
  }
  const MENU_ID: Record<string, string> = {
    Events: 'events',
    Graph: 'graphs',
    Story: 'story',
    Data: 'data',
    Mixer: 'mixer',
    Playbot: 'playbot',
    'What fired': 'trace',
    Claude: 'assistant',
    Generate: 'generate',
    Structures: 'structures',
    Library: 'library',
    Hub: 'hub',
    Layers: 'layers',
    History: 'history',
    Assets: 'assets',
    Console: 'console',
    Problems: 'problems',
    Inspector: 'inspector',
  };
  const id = MENU_ID[name];
  if (!id) throw new Error(`Unknown panel: ${name}`);
  if (['layers', 'history', 'assets', 'console', 'problems', 'inspector'].includes(id)) {
    await page.getByTestId('btn-panels').click();
    await page.getByTestId(`panels-${id}`).click();
  } else {
    await page.getByTestId('menu-tools').click();
    await page.getByTestId(`menu-tool-${id}`).click();
  }
  await expect(tab).toBeVisible();
}

/** Click an item inside the top editor menu bar. */
export async function clickMenu(
  page: Page,
  menu: 'file' | 'edit' | 'view' | 'scene' | 'project' | 'tools' | 'help',
  itemTestId: string,
): Promise<void> {
  await page.getByTestId(`menu-${menu}`).click();
  await page.getByTestId(itemTestId).click();
}

/** Ensure the Viewport tab is active (in case a full-size tool tab was opened over it). */
export async function ensureViewport(page: Page): Promise<void> {
  const vpTab = page.locator('.dv-tab', { hasText: /^Viewport$/ });
  if ((await vpTab.count()) > 0) {
    const active = await vpTab.evaluate((el) => el.classList.contains('dv-active-tab'));
    if (!active) {
      await vpTab.click();
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    }
  }
}

/** Let the live game sample input even when the runner takes longer than usual to draw a frame. */
export async function waitForGameTicks(page: Page, ticks = 1): Promise<void> {
  const target = (await page.evaluate(() => window.__play!.sim.tick)) + ticks;
  await page.waitForFunction((tick) => (window.__play?.sim.tick ?? -1) >= tick, target);
}

/** Wait for a render after changing game state by hand, including while the simulation is paused. */
export async function waitForGameFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** Resize the editor so the scene is rendered in the same canvas area as the reference image. */
export async function fitSnapshotViewport(page: Page, snapshot: string): Promise<void> {
  if (!fs.existsSync(snapshot)) return;
  const png = fs.readFileSync(snapshot);
  // The PNG header stores the width and height in pixels.
  const target = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  const host = page.getByTestId('viewport');
  const canvasSize = () => host.evaluate((el) => {
    const c = el.querySelector('canvas');
    return {
      width: c?.clientWidth ?? 0,
      height: c?.clientHeight ?? 0,
      attrWidth: c?.width ?? 0,
      attrHeight: c?.height ?? 0,
      hostWidth: el.clientWidth,
      hostHeight: el.clientHeight,
    };
  });
  const waitSettled = async (wantViewport?: { width: number; height: number }) => {
    if (wantViewport) {
      await page.waitForFunction(
        ({ width, height }) => window.innerWidth === width && window.innerHeight === height,
        wantViewport,
      ).catch(() => undefined);
    }
    let prev = '';
    for (let i = 0; i < 12; i++) {
      await waitForGameFrame(page);
      const cur = await canvasSize();
      const key = JSON.stringify(cur);
      if (key === prev && cur.width === cur.hostWidth && cur.height === cur.hostHeight && cur.width > 0 && cur.height > 0) return cur;
      prev = key;
    }
    return canvasSize();
  };
  let current = await waitSettled();
  for (let attempt = 0; attempt < 8; attempt++) {
    if (current.width === target.width && current.height === target.height) return;
    const viewport = page.viewportSize()!;
    const next = {
      width: viewport.width + target.width - current.width,
      height: viewport.height + target.height - current.height,
    };
    await page.setViewportSize(next);
    current = await waitSettled(next);
  }
  await expect.poll(async () => {
    const s = await canvasSize();
    return { width: s.width, height: s.height };
  }).toEqual(target);
}

/** Page coordinates of a cell centre. */
export async function cellXY(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  await ensureViewport(page);
  return page.evaluate(([cx, cy]) => window.__viewport!.cellToClient(cx!, cy!), [x, y]);
}

export async function clickCell(page: Page, x: number, y: number, mods: ('Shift' | 'Alt' | 'Control')[] = []): Promise<void> {
  await ensureViewport(page);
  const p = await cellXY(page, x, y);
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.click(p.x, p.y);
  for (const m of mods) await page.keyboard.up(m);
}

export async function dragCells(page: Page, from: [number, number], to: [number, number], mods: ('Shift' | 'Alt' | 'Control')[] = []): Promise<void> {
  await ensureViewport(page);
  const a = await cellXY(page, ...from);
  const b = await cellXY(page, ...to);
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  const steps = 8;
  for (let i = 1; i <= steps; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
  await page.mouse.up();
  for (const m of mods) await page.keyboard.up(m);
}

export async function pickTool(page: Page, id: string): Promise<void> {
  await ensureViewport(page);
  await page.locator('.dv-tab').getByText('Tools', { exact: true }).click();
  await page.getByTestId(`tool-${id}`).click();
}

/** Read map cell info straight from the open document. */
export async function cellInfo(page: Page, x: number, y: number): Promise<{ tile: number; height: number; slope: number; flags: number; deck: number }> {
  return page.evaluate(
    ([cx, cy]) => {
      const m = window.__store!.doc!.map;
      return { tile: m.getTile(cx!, cy!), height: m.getHeight(cx!, cy!), slope: m.getSlope(cx!, cy!)?.dir ?? 0, flags: m.getFlags(cx!, cy!), deck: m.getDeck(cx!, cy!) };
    },
    [x, y],
  );
}

/** A widget of the game's screens by its name; `row` picks one repeat of a list (a save slot, an item, a control). */
export const ui = (page: Page, name: string, row?: string): Locator => page.locator(`[data-testid="tw-ui-${name}"]${row ? `[data-row-id="${row}"]` : ''}`);

/** The layer of a screen that is open, by the screen's name. */
export const screenLayer = (page: Page, name: string): Locator => page.getByTestId(`tw-screen-${name}`);

/** Is a screen that freezes the game open? */
export const gameFrozen = (page: Page): Promise<boolean> => page.evaluate(() => window.__play!.sim.runtime.ui.modal);
