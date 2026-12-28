import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { blenderStatus } from '../packages/asset-tools/src/install';
import { launchEditor, root, shot } from './helpers';

/**
 * Generated characters in the real editor, one from each way of making them: a drawn one from a sheet and a measured creature. Their clips
 * play, their faces are driven by a script and by a face capture clip, and they are changed with the Inspector's sliders, with undo. Skipped
 * where Blender is not installed; nothing is downloaded by a test.
 */
const sheet = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(root, `packages/asset-tools/py/face/drawn/examples/${name}.json`), 'utf8'));

interface Cast {
  what: string;
  tool: string;
  input: Record<string, unknown>;
  says: string;
  /** What is changed in the Inspector: the group a control is in, its key, the value typed, and where the recipe must then have it. */
  changes: [group: string, key: string, value: string][];
  recipe: Record<string, unknown>;
}

const CASTS: Cast[] = [
  {
    what: 'a drawn character',
    tool: 'make_character',
    input: { sheet: sheet('ranger') },
    says: '52 face shapes, all checks passed',
    changes: [['Head', 'adjust.headWidth', '1.3'], ['Colours', 'sheet.palette.tunic', '#b02020'], ['Movement', 'sheet.body.motion.sway', '2']],
    recipe: { adjust: { headWidth: 1.3 }, sheet: { palette: { tunic: '#b02020', boots: '#4a2f1e' }, body: { motion: { sway: 2, swing: 0.9 } } } },
  },
  {
    what: 'a measured creature',
    tool: 'make_humanoid',
    input: { style: 'goblin', textureSize: 512 },
    says: '52 face blendshapes',
    changes: [['Proportions', 'proportions.headSize', '1.6'], ['Outfit', 'outfit.top', '#b02020'], ['Movement', 'motion.stoop', '5']],
    recipe: { style: 'goblin', proportions: { headSize: 1.6 }, outfit: { top: '#b02020' }, motion: { stoop: 5 } },
  },
];

/** The 3D view needs WebGL2, which a machine without a graphics card only has in software. */
const launch3D = () => launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);

const HERO = 'e1';
const MODEL = 'assets/models/hero.glb';

/** What the 3D view is showing for the hero: the clip, two bones and some face shapes. Null until the model has loaded. */
const seen = (page: Page) =>
  page.evaluate((id) => {
    interface Obj {
      name: string;
      quaternion: { toArray(): number[] };
      morphTargetDictionary?: Record<string, number>;
      morphTargetInfluences?: number[];
      traverse(fn: (o: Obj) => void): void;
    }
    const r = (window as unknown as { __viewport3d: { renderer3d: unknown } }).__viewport3d.renderer3d as {
      sceneIdToEntityId: Map<string, number>;
      nodes: Map<number, { animator?: { playing?: string; names: string[] }; avatar?: { getBoneObject(n: string): Obj | null }; lodHigh?: Obj }>;
    };
    const node = r.nodes.get(r.sceneIdToEntityId.get(id)!);
    if (!node?.animator || !node.lodHigh) return null;
    const shapes: Record<string, number> = {};
    node.lodHigh.traverse((o) => {
      for (const [name, i] of Object.entries(o.morphTargetDictionary ?? {})) shapes[name] = Math.max(shapes[name] ?? 0, o.morphTargetInfluences![i]!);
    });
    const bone = (n: string): number[] => node.avatar!.getBoneObject(n)!.quaternion.toArray();
    return { clip: node.animator.playing ?? '', clips: node.animator.names, leg: bone('leftUpperLeg'), arm: bone('leftUpperArm'), shapes };
  }, HERO);

const moved = (a: number[], b: number[]): number => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
/** After an edit the editor builds its objects again, so wait for the model to be back with what is asked. */
const loaded = async (page: Page, clip: string) => {
  let last: Awaited<ReturnType<typeof seen>> = null;
  await expect.poll(async () => (last = await seen(page))?.clip, { timeout: 60_000 }).toBe(clip);
  return last! as NonNullable<Awaited<ReturnType<typeof seen>>>;
};
const modelOf = (page: Page) => page.evaluate((id) => (window.__store!.doc!.getEntity(id)!.components.mesh3d as { modelAsset?: string }).modelAsset, HERO);
const pick = async (page: Page): Promise<void> => {
  await page.evaluate((id) => window.__store!.set({ selection: [id] }), HERO);
  await page.locator('.dv-tab', { hasText: 'Inspector' }).click();
};

for (const cast of CASTS) test(`${cast.what} walks, takes a face from a script and from capture, and is changed with sliders and undo`, async () => {
  test.skip(!(await blenderStatus()).installed, 'Blender is not installed here.');
  test.setTimeout(900_000);
  const pictures = `p6-${cast.tool}`;
  const { app, page, workDir, errors } = await launch3D();
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('Cast');
  await page.getByTestId('template-world-3d-mocap').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.getByTestId('editor-shell').waitFor();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
  const dir = path.join(workDir, 'Cast');

  // ---- made by the engine's recipe ----
  const made = await page.evaluate(
    ([project, tool, input]) => (window as unknown as { tilewright: { assets: { run(d: string, n: string, i: unknown): Promise<{ text: string }> } } }).tilewright.assets.run(project, tool, input),
    [dir, cast.tool, { name: 'hero', ...cast.input }] as const,
  );
  expect(made.text).toContain(cast.says);
  expect(fs.existsSync(path.join(dir, 'assets', 'models', 'hero.recipe.json'))).toBe(true);
  await page.evaluate(() => window.__store!.loadMocapAssets());

  // ---- given to the hero through the Inspector ----
  await pick(page);
  const mesh = page.getByTestId('insp-mesh3d');
  await mesh.getByLabel('Mesh type').selectOption('gltf');
  await mesh.getByLabel('3D Model (.glb/.vrm)').selectOption(MODEL);
  expect((await loaded(page, '')).clips).toEqual(['idle', 'walk', 'run']);

  // ---- its own clips play, and undo stops them ----
  await page.getByTestId('model-clip').selectOption('walk');
  const first = (await loaded(page, 'walk')).leg;
  await expect.poll(async () => moved(first, (await seen(page))?.leg ?? first), { timeout: 20_000 }).toBeGreaterThan(0.05);
  await page.screenshot({ path: shot(`${pictures}-walk.png`) });
  await page.evaluate(() => window.__store!.doc!.undo());
  await loaded(page, '');

  // ---- it can blink by itself ----
  // the box follows the scene, so it changes a moment after the click
  await page.getByTestId('model-blink').click();
  await expect(page.getByTestId('model-blink')).toBeChecked();
  await expect.poll(async () => (await seen(page))?.shapes.eyeBlinkLeft ?? 0, { timeout: 30_000, intervals: [20] }).toBeGreaterThan(0.2);
  await page.getByTestId('model-blink').click();
  await expect(page.getByTestId('model-blink')).not.toBeChecked();
  await loaded(page, '');

  // ---- a face capture clip drives the face and the body, through the capture behaviour the hero already has ----
  fs.mkdirSync(path.join(dir, 'assets', 'mocap'), { recursive: true });
  const bend = [Math.sin(-Math.PI / 4), 0, 0, Math.cos(-Math.PI / 4)]; // the upper arm held straight out in front
  const frame = (t: number) => ({ t, bones: { leftUpperArm: bend }, blendshapes: { jawOpen: 0.75, mouthSmileLeft: 1 } });
  fs.writeFileSync(path.join(dir, 'assets', 'mocap', 'Grin.mocap.json'), JSON.stringify({ name: 'Grin', duration: 1, frames: [frame(0), frame(1)] }));
  await page.evaluate(async (id) => {
    await window.__store!.loadMocapAssets();
    window.__store!.doc!.updateEntities([id], 'Use a capture clip', (e) => Object.assign(e.components.mocapAvatar as object, { source: 'clip', clipName: 'Grin' }));
  }, HERO);
  const atRest = (await loaded(page, '')).arm;
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-stop').waitFor();
  await expect.poll(async () => (await seen(page))?.shapes.jawOpen ?? 0, { timeout: 30_000 }).toBeCloseTo(0.75, 2);
  expect((await seen(page))!.shapes.mouthSmileLeft).toBeCloseTo(1, 2);
  expect(moved(atRest, (await seen(page))!.arm)).toBeGreaterThan(0.2);
  await page.screenshot({ path: shot(`${pictures}-capture.png`) });
  await page.getByTestId('btn-stop').click();
  await page.getByTestId('btn-play').waitFor();
  await page.evaluate((id) => window.__store!.doc!.updateEntities([id], 'No capture', (e) => delete e.components.mocapAvatar), HERO);

  // ---- a script plays a clip and sets the face ----
  await page.getByTestId('btn-ws-code').click();
  await page.getByTestId('script-new-name').fill('Talker');
  await page.getByTestId('script-template').selectOption('empty');
  await page.getByTestId('script-new').click();
  await expect(page.getByTestId('code-editor').locator('.monaco-editor')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => {
    const code = `export default defineScript({\n  name: 'Talker',\n  update(me) {\n    me.animate('run');\n    me.face({ jawOpen: 0.4, browInnerUp: 1 });\n  },\n});\n`;
    (window as unknown as { __monaco: { editor: { getEditors(): { getModel(): { setValue(t: string): void } }[] } } }).__monaco.editor.getEditors()[0]!.getModel().setValue(code);
  });
  await expect.poll(() => fs.readFileSync(path.join(dir, 'assets', 'scripts', 'Talker.script.ts'), 'utf8')).toContain("me.animate('run')");
  await expect(page.getByTestId('script-problems')).toContainText('No problems in your scripts', { timeout: 30_000 });
  await page.getByTestId('btn-ws-world').click();
  await pick(page);
  await page.getByTestId('add-behavior').selectOption('script_Talker');
  await page.getByTestId('add-behavior-ok').click();
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-stop').waitFor();
  await expect.poll(async () => (await seen(page))?.clip, { timeout: 30_000 }).toBe('run');
  await expect.poll(async () => (await seen(page))?.shapes.browInnerUp ?? 0).toBeCloseTo(1, 2);
  expect((await seen(page))!.shapes.jawOpen).toBeCloseTo(0.4, 2);
  const running = (await seen(page))!.leg;
  await expect.poll(async () => moved(running, (await seen(page))?.leg ?? running), { timeout: 20_000 }).toBeGreaterThan(0.05);
  await page.getByTestId('btn-stop').click();
  await page.getByTestId('btn-play').waitFor();

  // ---- changed with the Inspector's controls and rebuilt, as one undo step ----
  await pick(page);
  const recipe = page.getByTestId('recipe-settings');
  await recipe.locator('summary').first().click();
  for (const [group, key, value] of cast.changes) {
    await page.getByTestId(`recipe-group-${group}`).locator('summary').click();
    await page.getByTestId(`recipe-${key}`).fill(value);
  }
  await expect(page.getByTestId('recipe-rebuild')).toHaveText(`Rebuild with ${cast.changes.length} changes`);
  await page.getByTestId('recipe-rebuild').click();
  await expect.poll(() => modelOf(page), { timeout: 600_000 }).toBe('assets/models/hero-v2.glb');
  const sidecar = JSON.parse(fs.readFileSync(path.join(dir, 'assets', 'models', 'hero-v2.recipe.json'), 'utf8')) as { input: Record<string, unknown> };
  expect(sidecar.input).toMatchObject(cast.recipe);
  expect(fs.existsSync(path.join(dir, MODEL))).toBe(true);
  // the new version has the same skeleton, clips and face
  await page.getByTestId('model-clip').selectOption('walk');
  const rebuilt = await loaded(page, 'walk');
  expect(rebuilt.clips).toEqual(['idle', 'walk', 'run']);
  expect(Object.keys(rebuilt.shapes)).toHaveLength(52);
  await page.screenshot({ path: shot(`${pictures}-rebuilt.png`) });

  await page.evaluate(() => {
    window.__store!.doc!.undo(); // the clip
    window.__store!.doc!.undo(); // the rebuild
  });
  expect(await modelOf(page)).toBe(MODEL);
  await page.evaluate(() => window.__store!.doc!.redo());
  expect(await modelOf(page)).toBe('assets/models/hero-v2.glb');

  expect(errors).toEqual([]);
  await app.close();
});
