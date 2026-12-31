import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createProjectViaUi, launchEditor } from './helpers';

test('project imports, diagnostics, HUD and a single initialization per edit and Play start', async () => {
  test.setTimeout(120_000);
  const { app, page, workDir } = await launchEditor();
  await createProjectViaUi(page, 'Modules', 'empty-iso');
  const dir = path.join(workDir, 'Modules', 'assets');
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'math.ts'), 'export const answer = 42;');
  fs.writeFileSync(path.join(dir, 'scripts', 'lib.script.ts'), "export { answer } from './math';");
  fs.writeFileSync(path.join(dir, 'screens.json'), JSON.stringify({
    screens: [{ name: 'Status', id: 'status', root: { id: 'panel', name: 'Frame', w: 220, h: 60, children: [{ id: 'score', type: 'text', name: 'Score' }] } }],
  }));
  const source = `import { answer } from './lib.script';
console.log('revision-one');
export default defineScript({
  start(me, game) {
    game.vars.starts = Number(game.vars.starts ?? 0) + 1;
    game.camera.focus({ x: 7, y: 8 });
    game.camera.zoom(1.25);
    game.camera.shake(2);
    game.audio.play('hit', 0.25);
    game.particles.burst('spark', me.x, me.y, { count: 2 });
    game.ui.open('Status');
    game.ui.setText('score', 'Total ' + answer);
    me.color = 0x123456;
  },
  update(me, game) { game.ui.mark(me.x, me.y, me.color); }
});`;
  fs.writeFileSync(path.join(dir, 'scripts', 'Pilot.script.ts'), source);
  await page.evaluate(async () => {
    const store = window.__store!;
    await store.loadStory();
    await store.loadScripts();
    store.doc!.updateEntities(['e1'], 'Attach Pilot', (e) => { e.components.script_Pilot = {}; });
  });
  expect(await page.evaluate(() => window.__store!.state.scriptProblems)).toEqual([]);
  for (let run = 0; run < 2; run++) {
    await page.getByTestId('btn-play').click();
    await page.waitForFunction(() => (window.__play?.sim.tick ?? 0) > 3);
    await expect(page.locator('.tw-w[data-name="Score"]')).toHaveText('Total 42');
    await expect(page.locator('.tw-w[data-name="Frame"]')).toHaveCSS('overflow', 'visible');
    await expect(page.locator('.tw-w[data-name="Score"]')).toHaveCSS('font-family', /system-ui/);
    expect(await page.evaluate(() => window.__play!.sim.runtime.view)).toMatchObject({ cameraTarget: { x: 7, y: 8 }, cameraZoom: 1.25, cells: [{ color: 0x123456 }] });
    if (!run) {
      const calls = await page.evaluate(async (next) => {
        const store = window.__store!;
        store.putScript('Pilot', next);
        await store.flushScripts();
        await Promise.all([store.loadScripts(), store.recompileScripts()]);
        await store.loadScripts();
        for (let i = 0; i < 5; i++) window.__play!.runner.step();
        return store.state.log.filter((line) => line.text === 'revision-two').length;
      }, source.replace('revision-one', 'revision-two'));
      expect(calls).toBe(1);
    }
    expect(await page.evaluate(() => window.__play!.sim.runtime.vars.starts)).toBe(1);
    await page.getByTestId('btn-stop').click();
    await page.waitForFunction(() => !window.__play);
  }
  await page.evaluate(async () => {
    window.__store!.putScript('Pilot', "export default defineScript({ start(me) { me.nope(); } });");
    await window.__store!.recompileScripts();
  });
  await expect(page.getByTestId('problem-count')).not.toHaveText('No problems');
  await page.getByTestId('btn-ws-code').click();
  await expect(page.getByTestId('script-problems')).toContainText('nope');
  await app.close();
});

// One animated glTF node, with an embedded two-keyframe translation track.
function animatedModel() {
  const bytes = Buffer.from(new Float32Array([0, 1, 0, 0, 0, 0, 2, 0]).buffer);
  return JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Moving' }],
    buffers: [{ byteLength: bytes.length, uri: 'data:application/octet-stream;base64,' + bytes.toString('base64') }],
    bufferViews: [{ buffer: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 24 }],
    accessors: [{ bufferView: 0, componentType: 5126, type: 'SCALAR', count: 2, min: [0], max: [1] }, { bufferView: 1, componentType: 5126, type: 'VEC3', count: 2 }],
    animations: [{ samplers: [{ input: 0, output: 1 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
  });
}

test('select and play an imported glTF clip and export a raised 3D goal', async () => {
  test.setTimeout(180_000);
  const { app, page, workDir } = await launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('Summit');
  await page.getByTestId('template-world-3d-mocap').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
  const dir = path.join(workDir, 'Summit', 'assets', 'models');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lift.gltf'), animatedModel());
  fs.writeFileSync(path.join(dir, '..', 'screens.json'), JSON.stringify({
    prefabs: [{ name: 'Marker', widget: { id: 'marker', type: 'text', text: 'Above hero', w: 140, h: 18 } }],
  }));
  await page.evaluate(async () => {
    const store = window.__store!;
    await store.loadStory();
    store.doc!.updateEntities(['e1'], 'Label player', (e) => {
      e.components.worldUi = { prefab: 'Marker', height: 1.5, showWhen: '', maxDistance: 0 };
    });
    store.doc!.addEntities([{ name: 'Mist', tags: ['mist'], components: {
      transform: { x: 12, y: 13, h: 1, facing: 2 },
      sprite3d: { mode: 'billboard', height: 1, opacity: 0.45, visible: true, lit: true },
    } }]);
    store.doc!.updateEntities(['e5'], 'Raise goal', (e) => {
      e.tags.push('goal');
      Object.assign(e.components.transform as object, { x: 50, h: 8 });
      Object.assign(e.components.transform3d as object, { x: 50, y: 8 });
      Object.assign(e.components.mesh3d as object, { shape: 'gltf', modelAsset: 'assets/models/lift.gltf', modelOwnSize: true });
    });
    store.select(['e5']);
  });
  await page.locator('.dv-tab', { hasText: 'Inspector' }).click();
  await page.getByTestId('model-clip').selectOption('animation_0');
  await page.getByTestId('btn-play').click();
  await page.waitForFunction(() => window.__play !== undefined);
  await expect.poll(() => page.evaluate(() => {
    const r = (window as unknown as { __viewport3d: { renderer3d: import('@tilewright/runtime').Renderer3D } }).__viewport3d.renderer3d;
    const goal = window.__play!.sim.world.withTag('goal')[0]!;
    return r.getEntityObject(goal.id)?.getObjectByName('Moving')?.position.y ?? 0;
  }), { timeout: 30_000 }).toBeGreaterThan(0.05);
  expect(await page.evaluate(() => {
    const r = (window as unknown as { __viewport3d: { renderer3d: import('@tilewright/runtime').Renderer3D } }).__viewport3d.renderer3d;
    const mist = window.__play!.sim.world.withTag('mist')[0]!;
    const card = r.getEntityObject(mist.id)?.getObjectByProperty('isMesh', true) as import('three').Mesh;
    const material = card.material as import('three').Material;
    return { opacity: material.opacity, depthWrite: material.depthWrite };
  })).toEqual({ opacity: 0.45, depthWrite: false });
  await expect(page.locator('.tw-world-item')).toHaveText('Above hero');
  await expect.poll(() => page.evaluate(() => {
    const r = (window as unknown as { __viewport3d: { renderer3d: import('@tilewright/runtime').Renderer3D } }).__viewport3d.renderer3d;
    const hero = r.getEntityObject(window.__play!.sim.world.withTag('player')[0]!.id)!;
    const head = hero.getWorldPosition(hero.position.clone());
    head.y += 1.5;
    head.project(r.activeCamera);
    const label = document.querySelector<HTMLElement>('.tw-world-item')!;
    return Math.hypot(label.offsetLeft - (1 + head.x) * r.canvas.clientWidth / 2, label.offsetTop - (1 - head.y) * r.canvas.clientHeight / 2);
  })).toBeLessThan(3);
  await page.getByTestId('btn-stop').click();
  await page.evaluate(async () => { await window.__store!.save(); });
  fs.renameSync(path.join(dir, 'lift.gltf'), path.join(dir, 'renamed.gltf'));
  const problems = await page.evaluate(() => window.__store!.checkWholeProject());
  expect(problems).toContainEqual(expect.objectContaining({ severity: 'error', entity: 'e5', message: expect.stringContaining('lift.gltf') }));
  fs.renameSync(path.join(dir, 'renamed.gltf'), path.join(dir, 'lift.gltf'));
  await page.getByTestId('btn-export').click();
  await expect(page.getByTestId('export-ready')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('export-for-web').check();
  await page.getByTestId('export-go').click();
  await expect(page.getByTestId('export-result')).toBeVisible({ timeout: 60_000 });
  await app.close();
});
