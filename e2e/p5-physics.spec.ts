import { expect, test as base, type Page } from '@playwright/test';
import type { EntityData, Transform3D } from '@tilewright/runtime';
import { launchEditor } from './helpers';

const test = base.extend<{ editor: Page }>({
  editor: async ({ browserName: _browserName }, use, testInfo) => {
    testInfo.setTimeout(180_000);
    const { app, page, errors } = await launchEditor(undefined, {}, [
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    ]);
    try {
      await page.getByTestId('btn-new-project').click();
      await page.getByTestId('project-name-input').fill('Physics Lab');
      await page.getByTestId('template-world-3d-mocap').locator('..').click();
      await page.getByTestId('btn-create-project').click();
      await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
      await use(page);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
});

function object(name: string, at: Partial<Transform3D>, components: EntityData['components'] = {}, tags: string[] = []): Omit<EntityData, 'id'> {
  return {
    name, tags,
    components: { transform3d: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1, ...at }, ...components },
  };
}

async function start(page: Page): Promise<void> {
  await page.getByTestId('btn-play').click();
  await page.waitForFunction(() => window.__play !== undefined);
  await page.evaluate(() => {
    window.__store!.set({ paused: true });
    window.__play!.runner.paused = true;
    window.__play!.runner.inputSource = () => ({});
  });
}

async function installScript(page: Page, name: string, source: string): Promise<void> {
  await page.evaluate(async ([name, source]) => {
    const store = window.__store!;
    await store.newScript(name, source);
    store.doc!.addEntities([{ name, tags: [], components: { [`script_${name}`]: {} } }]);
  }, [name, source] as const);
  expect(await page.evaluate(() => window.__store!.state.scriptProblems)).toEqual([]);
}

test('the player recovers on spawn and after teleporting below raised terrain', async ({ editor: page }) => {
  await page.evaluate(() => {
    const doc = window.__store!.doc!;
    doc.setEnv3D({ terrain: {
      enabled: true, width: 16, depth: 16, segments: 8, offsetX: 12, offsetZ: 14, baseY: 0.75,
      heights: Array.from({ length: 81 }, (_, i) => i % 9 >= 5 ? 1.85 : 0),
    } as NonNullable<typeof doc.env3d>['terrain'] });
    const hero = doc.entities.find((entity) => entity.tags.includes('player'))!;
    doc.updateEntities([hero.id], 'Set the player spawn', (entity) => {
      Object.assign(entity.components.transform3d as Transform3D, { x: 8.5, y: 0, z: 14 });
      entity.components.body3d = { mode: 'kinematic' };
      entity.components.collider3d = { shape: 'capsule', radius: 0.4, height: 1.75, offsetY: 0.875 };
    });
  });
  await start(page);
  const heights = await page.evaluate(() => {
    const { runner, sim } = window.__play!;
    const hero = sim.world.withTag('player')[0]!.require<Transform3D>('transform3d');
    runner.step();
    const spawn = hero.y;
    Object.assign(hero, { x: 18, y: 0, z: 14 });
    runner.step();
    return [spawn, hero.y];
  });
  expect(heights[0]).toBeCloseTo(0.75, 2);
  expect(heights[1]).toBeCloseTo(2.6, 2);
});

test('legacy projects support bodies outside a map and on custom layers', async ({ editor: page }) => {
  const boxes = [
    object('Outside map', { x: -2, y: 4, z: 14 }, { body3d: { mode: 'dynamic', bounciness: 0 }, collider3d: { offsetY: 0.5, layer: 1, mask: 1 } }),
    object('Custom layer', { x: 15.5, y: 4, z: 18.5 }, { body3d: { mode: 'dynamic', bounciness: 0 }, collider3d: { offsetY: 0.5, layer: 2, mask: 2 } }),
  ];
  await page.evaluate((boxes) => window.__store!.doc!.addEntities(boxes), boxes);
  const drop = () => page.evaluate((names) => {
    const { sim, runner } = window.__play!;
    for (let i = 0; i < 90; i++) sim.step(runner.inputSource());
    return names.map((name) => {
      const entity = sim.world.all().find((entity) => entity.name === name)!;
      return { y: entity.require<Transform3D>('transform3d').y, grounded: entity.require<{ grounded: boolean }>('body3d').grounded };
    });
  }, boxes.map((box) => box.name));

  await start(page);
  for (const box of await drop()) expect(box.y).toBeLessThan(-2);
  await page.getByTestId('btn-stop').click();
  await page.evaluate(() => window.__store!.updateProjectSettings({ compat: {} }));
  await start(page);
  for (const box of await drop()) {
    expect(box.y).toBeCloseTo(0, 2);
    expect(box.grounded).toBe(true);
  }
});

test('locked and unlocked shooters aim towards their targets after a physics tick', async ({ editor: page }) => {
  const entities = [true, false].flatMap((lockRotation, index) => {
    const x = 7 + index * 10;
    return [
      object(`Shooter ${index}`, { x, y: 2, z: 12, ry: 175 }, {
        body3d: { lockRotation, gravityScale: 0 },
        shooter3d: { aimFromCamera: false, impulse: 0, targetTag: `target-${index}` },
      }),
      object(`Target ${index}`, { x: x + 0.6, y: 2, z: 5 }, {
        collider3d: { h: 3, offsetY: 1.5 },
      }, [`target-${index}`]),
    ];
  });
  await page.evaluate((entities) => window.__store!.doc!.addEntities(entities), entities);
  await start(page);
  const result = await page.evaluate(() => {
    const { runner, sim } = window.__play!;
    runner.step();
    const locked = sim.world.all().find((entity) => entity.name === 'Shooter 0')!.require<Transform3D>('transform3d');
    runner.inputSource = () => ({ attack: 1 });
    runner.step();
    const targets = sim.events.of('hitscan3d-hit').map((hit) => sim.world.get(hit.target as number)?.name);
    return { locked: [locked.rx, locked.ry, locked.rz], targets: targets.sort() };
  });
  expect(result).toEqual({ locked: [0, 175, 0], targets: ['Target 0', 'Target 1'] });
});

test('a running script raycasts geometry and height edits in the current tick', async ({ editor: page }) => {
  await page.evaluate(() => {
    const doc = window.__store!.doc!;
    doc.setEnv3D({ terrain: {
      enabled: true, width: 8, depth: 8, segments: 8, offsetX: 32, offsetZ: 16, baseY: 0, heights: Array(81).fill(0),
    } as NonNullable<typeof doc.env3d>['terrain'] });
  });
  const platform = object('Moving Platform', { x: 5.5, y: 2, z: 18.5 }, { body3d: { mode: 'kinematic' }, collider3d: {} });
  await page.evaluate((platform) => window.__store!.doc!.addEntities([platform]), platform);
  await installScript(page, 'TraceEdits', `export default defineScript({
    name: 'TraceEdits',
    update(me, game) {
      const platform = game.find('name:Moving Platform');
      if (!platform) return;
      const trace = (x: number, z: number) => game.physics3d.raycast({ x, y: 10, z }, { x: 0, y: -1, z: 0 });
      game.vars.oldPlatform = trace(5.5, 18.5)?.entity?.name ?? '';
      if (game.vars.movePlatform) platform.set('transform3d', { ...platform.get<{ x: number; y: number; z: number }>('transform3d'), x: 8.5 });
      game.vars.previousSpot = trace(5.5, 18.5)?.entity?.name ?? '';
      game.vars.newSpot = trace(8.5, 18.5)?.entity?.name ?? '';
      game.vars.tile = trace(16.5, 18.5)?.point.y ?? -1;
      game.vars.terrain = trace(32, 16)?.point.y ?? -1;
    },
  });`);

  await start(page);
  const { before, after } = await page.evaluate(() => {
    const { runner, sim } = window.__play!;
    runner.step();
    const before = { ...sim.runtime.vars };
    sim.map!.set(16, 18, 1, 3);
    sim.runtime.terrain3d!.heights!.fill(3);
    sim.runtime.vars.movePlatform = true;
    runner.step();
    return { before, after: { ...sim.runtime.vars } };
  });
  expect(before).toMatchObject({ oldPlatform: 'Moving Platform', tile: 0, terrain: 0 });
  expect(after).toMatchObject({ previousSpot: '', newSpot: 'Moving Platform' });
  expect(after.tile).toBeCloseTo(3 * 0.65, 4);
  expect(after.terrain).toBeCloseTo(3, 4);
});

test('project compatibility controls script rays against visible meshes without colliders', async ({ editor: page }) => {
  const decoration = object('Decoration', { x: 18, y: 2, z: 17 }, {}, ['decoration']);
  await page.evaluate((decoration) => {
    const doc = window.__store!.doc!;
    const gate = doc.entities.find((entity) => entity.name === 'Smile Gate')!;
    decoration.components.mesh3d = { ...(gate.components.mesh3d as object), w: 1, h: 1, d: 1 };
    doc.addEntities([decoration]);
  }, decoration);
  await installScript(page, 'TraceDecoration', `export default defineScript({
    name: 'TraceDecoration',
    update(me, game) {
      const origin = { x: 18, y: 2.5, z: 14 };
      const direction = { x: 0, y: 0, z: 1 };
      game.vars.defaultHit = game.physics3d.raycast(origin, direction)?.entity?.name ?? '';
      game.vars.explicitHit = game.physics3d.raycast(origin, direction, { includeVisuals: true })?.entity?.name ?? '';
      game.vars.optOut = game.physics3d.raycast(origin, direction, { includeVisuals: false })?.entity?.name ?? '';
      game.vars.tagged = game.physics3d.raycast(origin, direction, { tag: 'decoration' })?.entity?.name ?? '';
    },
  });`);
  const trace = () => page.evaluate(() => {
    window.__play!.runner.step();
    return window.__play!.sim.runtime.vars;
  });

  await start(page);
  expect(await trace()).toMatchObject({ defaultHit: '', explicitHit: 'Decoration', optOut: '', tagged: 'Decoration' });
  await page.getByTestId('btn-stop').click();
  await page.evaluate(() => window.__store!.updateProjectSettings({ compat: {} }));
  await start(page);
  expect(await trace()).toMatchObject({ defaultHit: 'Decoration', explicitHit: 'Decoration', optOut: '', tagged: 'Decoration' });
});

test('a character a script walks can go below Y=0 on a new game’s own ground', async ({ editor: page }) => {
  await page.evaluate(() => {
    const doc = window.__store!.doc!;
    doc.setEnv3D({ terrain: {
      enabled: true, width: 8, depth: 8, segments: 8, offsetX: 32, offsetZ: 16, baseY: -2, heights: Array(81).fill(0),
    } as NonNullable<typeof doc.env3d>['terrain'] });
  });
  const walker = object('Walker', { x: 32, y: -1.5, z: 16 }, { collider3d: { shape: 'capsule', radius: 0.36, height: 1.75, offsetY: 0.875 } });
  await page.evaluate((walker) => window.__store!.doc!.addEntities([walker]), walker);
  await installScript(page, 'Walk', `export default defineScript({
    name: 'Walk',
    update(me, game) {
      const walker = game.find('name:Walker');
      if (walker) game.physics3d.moveAndSlide(walker, { x: 0, y: -0.1, z: 0 });
    },
  });`);
  await start(page);
  const y = await page.evaluate(() => {
    const { runner, sim } = window.__play!;
    for (let i = 0; i < 90; i++) runner.step();
    return sim.world.all().find((e) => e.name === 'Walker')!.require<Transform3D>('transform3d').y;
  });
  expect(y).toBeCloseTo(-2, 1);
});
