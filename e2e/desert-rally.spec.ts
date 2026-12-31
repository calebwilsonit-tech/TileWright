import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchEditor, shot } from './helpers';

const launch3D = () => launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);

test('Desert Rally ships the code-built rally car GLB, sits grounded without shaking at rest, and drives cleanly with steering and wheel spin', async () => {
  test.setTimeout(180_000);
  const { app, page, workDir, errors } = await launch3D();

  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('RallyVerify');
  await page.getByTestId('template-desert-rally').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.getByTestId('editor-shell').waitFor();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));

  // 1. The bundled code-built rally car GLB was copied into the created project on disk.
  const glbPath = path.join(workDir, 'RallyVerify', 'assets', 'models', 'rally-car.glb');
  expect(fs.existsSync(glbPath)).toBe(true);
  const head = fs.readFileSync(glbPath).subarray(0, 4).toString('ascii');
  expect(head).toBe('glTF');

  // 2. The GLB rally car loads into the 3D editor viewport with its body, four wheel nodes, and contact shadow.
  await expect.poll(
    () => page.evaluate(() => {
      const r = (window as unknown as { __viewport3d: { renderer3d: { scene: { traverse(fn: (o: { name: string }) => void): void } } } }).__viewport3d.renderer3d;
      const found = new Set<string>();
      r.scene.traverse((o) => {
        if (['body', 'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr', 'VehicleContactShadow'].includes(o.name)) found.add(o.name);
      });
      return [...found].sort();
    }),
    { timeout: 30_000 },
  ).toEqual(['VehicleContactShadow', 'body', 'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']);
  await page.screenshot({ path: shot('desert-rally-editor.png'), animations: 'disabled', timeout: 60_000 });

  // 3. Play mode: car loads, settles cleanly on all 4 tyres without shaking or drifting when parked.
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-stop').waitFor();
  await page.waitForFunction(() => window.__play !== undefined);
  await expect.poll(
    () => page.evaluate(() => {
      const car = window.__play?.sim.world.withTag('player')[0];
      if (!car) return false;
      const r = (window as unknown as {
        __viewport3d: { renderer3d: { getEntityObject(id: number): { getObjectByName(n: string): unknown } | undefined } };
      }).__viewport3d.renderer3d;
      return Boolean(r.getEntityObject(car.id)?.getObjectByName('wheel_fl'));
    }),
    { timeout: 30_000 },
  ).toBe(true);

  // Advance physics deterministically to settle, then verify zero parked micro-shake or slope drift.
  const restCheck = await page.evaluate(() => {
    const sim = window.__play!.sim;
    for (let i = 0; i < 180; i++) sim.step({});
    const car = sim.world.withTag('player')[0]!;
    const t0 = { ...(car.get('transform3d') as { x: number; y: number; z: number }) };
    let minY = t0.y;
    let maxY = t0.y;
    let maxSpd = 0;
    for (let i = 0; i < 120; i++) {
      sim.step({});
      const t = car.get('transform3d') as { x: number; y: number; z: number };
      const b = car.get('body3d') as { vx: number; vy: number; vz: number };
      minY = Math.min(minY, t.y);
      maxY = Math.max(maxY, t.y);
      maxSpd = Math.max(maxSpd, Math.hypot(b.vx, b.vy, b.vz));
    }
    const t1 = car.get('transform3d') as { x: number; y: number; z: number };
    const state = car.get('state:vehicle3d') as { wheels: { grounded: boolean }[] };
    return {
      grounded: state.wheels.every((w) => w.grounded),
      yRangeMm: (maxY - minY) * 1000,
      driftMm: Math.hypot(t1.x - t0.x, t1.z - t0.z) * 1000,
      maxSpd,
    };
  });
  expect(restCheck.grounded).toBe(true);
  expect(restCheck.yRangeMm).toBeLessThan(0.5);
  expect(restCheck.driftMm).toBeLessThan(5);
  expect(restCheck.maxSpd).toBeLessThan(0.01);

  // 4. Drive & steer: car accelerates forward, wheels spin & steer on the GLB, dynamic dirt accumulates, and soft dust plumes emit while moving.
  const beforePos = await page.evaluate(() => ({ ...(window.__play!.sim.world.withTag('player')[0]!.get('transform3d') as { x: number; z: number }) }));
  const driven = await page.evaluate(() => {
    const sim = window.__play!.sim;
    const r = (window as unknown as {
      __viewport3d: {
        renderer3d: {
          syncWorld(w: unknown, dt: number, game: boolean): void;
          render(): void;
          nodes: Map<number, { particles?: { aliveCount: number } }>;
          scene: { traverse(fn: (o: { name: string; quaternion?: { x: number; y: number; z: number; w: number } }) => void): void };
        };
      };
    }).__viewport3d.renderer3d;
    const dustIds = sim.world.withTag('dust').map((e) => e.id);
    const dustAlive = () => dustIds.reduce((sum, id) => sum + (r.nodes.get(id)?.particles?.aliveCount ?? 0), 0);
    // Sync a few frames while parked so prevWorld is initialized; parked car must not emit dust.
    for (let i = 0; i < 4; i++) r.syncWorld(sim.world, 1 / 60, true);
    const parkedDust = dustAlive();
    for (let i = 0; i < 90; i++) {
      sim.step({ move_up: 1 });
      if (i % 6 === 0) r.syncWorld(sim.world, 6 / 60, true);
    }
    for (let i = 0; i < 45; i++) {
      sim.step({ move_up: 1, move_left: 1 });
      if (i % 6 === 0) r.syncWorld(sim.world, 6 / 60, true);
    }
    r.syncWorld(sim.world, 1 / 60, true);
    r.render();
    const drivenDust = dustAlive();
    const car = sim.world.withTag('player')[0]!;
    const t = car.get('transform3d') as { x: number; z: number };
    const state = car.get('state:vehicle3d') as { speed: number; steering: number; wheels: { spin: number; steer: number }[] };
    const dirt = car.get('dirt3d') as { amount: number };
    let wheelFlQuat: [number, number, number, number] | null = null;
    let wheelRlQuat: [number, number, number, number] | null = null;
    r.scene.traverse((o) => {
      if (o.name === 'wheel_fl' && o.quaternion) wheelFlQuat = [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w];
      if (o.name === 'wheel_rl' && o.quaternion) wheelRlQuat = [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w];
    });
    return {
      x: t.x,
      z: t.z,
      speed: state.speed,
      steering: state.steering,
      frontSteer: state.wheels[1]?.steer ?? 0,
      spin: state.wheels[0]?.spin ?? 0,
      dirt: dirt.amount,
      dustEmitterCount: dustIds.length,
      parkedDust,
      drivenDust,
      wheelFlQuat: wheelFlQuat as [number, number, number, number] | null,
      wheelRlQuat: wheelRlQuat as [number, number, number, number] | null,
    };
  });

  expect(driven.dustEmitterCount).toBe(2);
  expect(driven.parkedDust).toBe(0);
  expect(driven.drivenDust).toBeGreaterThan(0);
  expect(driven.z).toBeLessThan(beforePos.z - 3);
  expect(driven.speed).toBeGreaterThan(2);
  expect(Math.abs(driven.frontSteer)).toBeGreaterThan(0.15);
  expect(Math.abs(driven.spin)).toBeGreaterThan(0.1);
  expect(driven.dirt).toBeGreaterThan(0);
  expect(driven.wheelFlQuat).not.toBeNull();
  expect(driven.wheelRlQuat).not.toBeNull();
  // Spin-invariant decomposition of q = R_y(yaw) * R_x(spin):
  // yaw from rotated axle R_y(yaw)*(1,0,0), then un-yaw to recover full-circle spin in [-pi, pi].
  const decomposeWheel = ([x, y, z, w]: [number, number, number, number]) => {
    const yaw = Math.atan2(2 * (w * y - x * z), 1 - 2 * (y * y + z * z));
    const hy = -yaw / 2;
    const cy = Math.cos(hy);
    const sy = Math.sin(hy);
    // qSpin = R_y(-yaw) * q
    const sx = cy * x + sy * z;
    const sw = cy * w - sy * y;
    const spin = 2 * Math.atan2(sx, sw);
    return { yaw, spin };
  };
  const front = decomposeWheel(driven.wheelFlQuat!);
  const rear = decomposeWheel(driven.wheelRlQuat!);
  expect(Math.abs(front.yaw)).toBeGreaterThan(0.1);
  expect(Math.abs(front.spin)).toBeGreaterThan(0.05);
  // Rear-left wheel rolls without steering (yaw ~ 0 across all wheel revolutions).
  expect(Math.abs(rear.yaw)).toBeLessThan(0.05);
  await page.screenshot({ path: shot('desert-rally-play.png'), animations: 'disabled', timeout: 60_000 });

  expect(errors).toEqual([]);
  await app.close();
});
