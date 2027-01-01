import { describe, expect, it } from 'vitest';
import { TICK_DT } from '../core/timestep';
import { World } from '../scene/world';
import { disposePhysics3D, raycast3D, stepPhysics3D } from './physics3d';
import { attachVehicle3D, driveVehicles3D, setVehicleInput3D, vehicleState3D, VEHICLE_PRESETS_3D } from './vehicle3d';
import type { VehicleInput3D, VehiclePreset3D, VehicleState3D } from './physics-api3d';
import { C3D, chaseHeadingYaw, defaultTerrain3D, makeMesh3D, makeTransform3D, type Terrain3D, type Transform3D } from './types';

function car(preset: VehiclePreset3D = 'rally', surface?: string) {
  const world = new World();
  const entity = world.spawn().set(C3D.Transform3D, makeTransform3D({ y: 0.6 }));
  attachVehicle3D(entity, preset);
  const terrain: Terrain3D | null = surface ? defaultTerrain3D({ enabled: true, width: 256, depth: 256, segments: 8, heights: new Array<number>(81).fill(0), baseY: 0, offsetX: 0, offsetZ: 0, physicsSurface: surface }) : null;
  const run = (seconds: number, input: VehicleInput3D = {}) => {
    setVehicleInput3D(entity, input);
    for (let i = 0; i < Math.round(seconds / TICK_DT); i++) stepPhysics3D({ world, terrain }, TICK_DT);
    return vehicleState3D(entity)!;
  };
  run(1.5);
  return { world, entity, run, at: () => ({ ...entity.require<Transform3D>(C3D.Transform3D) }) };
}

describe('raycast vehicle', () => {
  it.each(VEHICLE_PRESETS_3D)('%s rests level on its four wheels, then pulls away', (preset) => {
    const { run, at } = car(preset);
    const rest = run(0.5);
    expect(rest.wheels.every((w) => w.grounded && w.normalLoad > 0)).toBe(true);
    expect(Math.abs(rest.speed)).toBeLessThan(0.1);
    expect(Math.abs(at().rx)).toBeLessThan(3);
    expect(Math.abs(at().rz)).toBeLessThan(3);
    const moving = run(3, { throttle: 1 });
    expect(moving.speed).toBeGreaterThan(6);
    expect(at().z).toBeGreaterThan(8);
    expect(Math.abs(at().x)).toBeLessThan(1);
  });

  it('shifts up through the gears and brakes to a stop', () => {
    const { run } = car();
    const fast = run(6, { throttle: 1 });
    expect(fast.gear).toBeGreaterThan(1);
    expect(fast.speed).toBeGreaterThan(18);
    expect(Math.abs(run(4, { brake: 1 }).speed)).toBeLessThan(0.3);
  });

  it('steers to the driver\'s right (-X) and left (+X)', () => {
    for (const [steer, side] of [[0.5, -1], [-0.5, 1]] as const) {
      const { run, at } = car();
      run(2, { throttle: 0.6 });
      const state = run(1.2, { throttle: 0.4, steer });
      expect(at().x * side).toBeGreaterThan(1);
      expect(state.heading * side).toBeGreaterThan(15);
    }
  });

  it('drifts with the handbrake, and more on sand than asphalt', () => {
    const slide = (surface: string, handbrake: number) => {
      const { run } = car('rally', surface);
      run(3, { throttle: 1 });
      let most = 0;
      for (let i = 0; i < 40; i++) most = Math.max(most, Math.abs(run(TICK_DT, { steer: 0.7, throttle: 0.3, handbrake }).wheels[2]!.slipAngle));
      return most;
    };
    expect(slide('asphalt', 1)).toBeGreaterThan(slide('asphalt', 0) + 0.1);
    expect(slide('sand', 0)).toBeGreaterThan(slide('asphalt', 0));
  });

  it('brakes then reverses on one button, drives forward again, and rights itself', () => {
    const { world, entity, at } = car();
    entity.require<{ bindings: unknown }>(C3D.Vehicle3D).bindings = { throttle: 'up', brakeReverse: 'down', left: 'l', right: 'r', handbrake: 'h', reset: 'e' };
    const held = new Set<string>();
    const tapped = new Set<string>();
    const run = (seconds: number, ...keys: string[]) => {
      held.clear();
      keys.forEach((k) => held.add(k));
      for (let i = 0; i < seconds * 60; i++) {
        driveVehicles3D([entity], { down: (a) => held.has(a), pressed: (a) => tapped.delete(a), value: (a) => (held.has(a) ? 1 : 0) });
        stepPhysics3D({ world }, TICK_DT);
      }
      return vehicleState3D(entity)!;
    };
    expect(run(2, 'up').speed).toBeGreaterThan(4);
    const back = run(5, 'down');
    expect(back.gear).toBe(-1);
    expect(back.speed).toBeLessThan(-2);
    expect(run(4, 'up').speed).toBeGreaterThan(2);
    Object.assign(entity.require<Transform3D>(C3D.Transform3D), { y: 1, rx: 0, rz: 180 });
    tapped.add('e');
    run(2);
    expect(Math.abs(at().rz)).toBeLessThan(5);
  });

  it('is deterministic for the same inputs', () => {
    const drive = () => {
      const { run, at } = car();
      run(2, { throttle: 1 });
      const state = run(1.5, { throttle: 0.5, steer: 0.8, handbrake: 1 });
      return [at(), state];
    };
    expect(drive()).toEqual(drive());
  });

  it.each(VEHICLE_PRESETS_3D)('%s stays rock-steady when parked (zero micro-bounce or velocity jitter) and launches immediately on throttle', (preset) => {
    const { entity, run, at } = car(preset, 'sand');
    run(1.5);
    const start = at();
    let minY = start.y;
    let maxY = start.y;
    let maxSpeed = 0;
    let maxAng = 0;
    for (let i = 0; i < 120; i++) {
      run(TICK_DT);
      const t = at();
      const b = entity.require<{ vx: number; vy: number; vz: number; wx: number; wy: number; wz: number }>(C3D.Body3D);
      minY = Math.min(minY, t.y);
      maxY = Math.max(maxY, t.y);
      maxSpeed = Math.max(maxSpeed, Math.hypot(b.vx, b.vy, b.vz));
      maxAng = Math.max(maxAng, Math.hypot(b.wx, b.wy, b.wz));
    }
    expect(maxY - minY).toBeLessThan(0.0005); // < 0.5 mm vertical range over 2 full seconds
    expect(maxSpeed).toBeLessThan(0.005);
    expect(maxAng).toBeLessThan(0.005);
    // Responds instantaneously when throttle is applied.
    const launch = run(0.15, { throttle: 1 });
    expect(launch.speed).toBeGreaterThan(0.2);
  });

  it('holds steady on a gentle desert slope without creeping downhill, and climbs immediately on throttle', () => {
    const world = new World();
    const entity = world.spawn().set(C3D.Transform3D, makeTransform3D({ x: 0, y: 1.5, z: 0 }));
    attachVehicle3D(entity, 'rally');
    const heights: number[] = [];
    for (let gz = 0; gz <= 8; gz++) for (let gx = 0; gx <= 8; gx++) heights.push(gz * 0.55); // ~3.9 deg slope
    const terrain = defaultTerrain3D({ enabled: true, width: 64, depth: 64, segments: 8, heights, baseY: 0, offsetX: 0, offsetZ: 0, physicsSurface: 'sand' });
    const step = (ticks: number, input: VehicleInput3D = {}) => {
      setVehicleInput3D(entity, input);
      for (let i = 0; i < ticks; i++) stepPhysics3D({ world, terrain, compat: { authoredGround3D: true } }, TICK_DT);
      return vehicleState3D(entity)!;
    };
    step(180);
    const parkedPos = { ...entity.require<Transform3D>(C3D.Transform3D) };
    step(120);
    const afterPark = entity.require<Transform3D>(C3D.Transform3D);
    expect(Math.hypot(afterPark.x - parkedPos.x, afterPark.z - parkedPos.z)).toBeLessThan(0.005);
    expect(Math.abs(afterPark.y - parkedPos.y)).toBeLessThan(0.002);
    // Throttle climbs uphill cleanly.
    const climbing = step(120, { throttle: 1 });
    expect(climbing.speed).toBeGreaterThan(3);
  });

  it('gets the same place for wheel models that follow the suspension', () => {
    const { world, entity, run } = car('buggy');
    entity.set('meta', { sceneId: 'car' });
    const wheel = world.spawn().set(C3D.Transform3D, makeTransform3D({ parent: 'car' })).set('meta', { sceneId: 'w1' });
    entity.require<{ wheels: { node?: string }[] }>(C3D.Vehicle3D).wheels[0]!.node = 'w1';
    const state = run(1, { throttle: 0.3, steer: 1 });
    const t = wheel.require<Transform3D>(C3D.Transform3D);
    expect(t.z).toBeCloseTo(1.1);
    expect(t.y).toBeCloseTo(0.76 - state.wheels[0]!.suspensionLength);
    expect(state.wheels[0]!.steer).toBeLessThan(-0.2);
  });
});

describe('a vehicle put into the ground', () => {
  it.each(VEHICLE_PRESETS_3D)('%s comes up to stand on its wheels, also after being moved', (preset) => {
    const { entity, run, at } = car(preset, 'sand');
    const rest = at().y;
    for (const y of [-2, 0]) {
      entity.require<Transform3D>(C3D.Transform3D).y = y;
      const state = run(2);
      expect(at().y).toBeCloseTo(rest, 1);
      expect(state.wheels.every((w) => w.grounded)).toBe(true);
    }
  });

  it('applies hydrodynamic water drag when driving through a submerged water plane', () => {
    const runDrive = (withWater: boolean): number => {
      const world = new World();
      const car = world.spawn({ name: 'rally' });
      car.set(C3D.Transform3D, makeTransform3D({ x: 8, y: 0.5, z: 8 }));
      attachVehicle3D(car, 'rally');
      const water = withWater ? { enabled: true, levelY: 0.45, width: 40, depth: 40, color: 0x2e8890, deepColor: 0x12444c, opacity: 0.8, waveHeight: 0.02, waveSpeed: 1 } : undefined;
      for (let i = 0; i < 60; i++) stepPhysics3D({ world, water }, TICK_DT);
      setVehicleInput3D(car, { throttle: 1 });
      for (let i = 0; i < 90; i++) stepPhysics3D({ world, water }, TICK_DT);
      const speed = car.get<VehicleState3D>('state:vehicle3d')?.speed ?? 0;
      disposePhysics3D(world);
      return speed;
    };
    const drySpeed = runDrive(false);
    const wetSpeed = runDrive(true);
    expect(drySpeed).toBeGreaterThan(8);
    expect(wetSpeed).toBeGreaterThan(2);
    expect(wetSpeed).toBeLessThan(drySpeed * 0.92);
  });

  it('stays rock-steady when parked in shallow water despite buoyancy', () => {
    const world = new World();
    const car = world.spawn({ name: 'rally' });
    car.set(C3D.Transform3D, makeTransform3D({ x: 8, y: 0.5, z: 8 }));
    attachVehicle3D(car, 'rally');
    const water = { enabled: true, levelY: 0.45, width: 40, depth: 40, color: 0x2e8890, deepColor: 0x12444c, opacity: 0.8, waveHeight: 0.02, waveSpeed: 1 };
    for (let i = 0; i < 180; i++) stepPhysics3D({ world, water }, TICK_DT);
    const parked = { ...car.require<Transform3D>(C3D.Transform3D) };
    for (let i = 0; i < 120; i++) stepPhysics3D({ world, water }, TICK_DT);
    const after = car.require<Transform3D>(C3D.Transform3D);
    expect(Math.hypot(after.x - parked.x, after.z - parked.z)).toBeLessThan(0.005);
    expect(Math.abs(after.y - parked.y)).toBeLessThan(0.003);
    disposePhysics3D(world);
  });
});

describe('decoration and the chase camera', () => {
  it('does not treat a mesh with no collider as solid unless asked', () => {
    const world = new World();
    world.spawn({ tags: ['deco'] }).set(C3D.Transform3D, makeTransform3D({ y: 2 })).set(C3D.Mesh3D, makeMesh3D({ shape: 'box' }));
    const down = (opts = {}) => raycast3D({ world }, { x: 0, y: 8, z: 0 }, { x: 0, y: -1, z: 0 }, opts);
    expect(down()).toBeNull();
    expect(down({ includeVisuals: true })?.kind).toBe('entity');
    expect(down({ tag: 'deco' })?.kind).toBe('entity');
  });

  it('comes round behind a car however far it has turned', () => {
    let yaw = chaseHeadingYaw(null, 180, TICK_DT);
    for (let i = 0; i < 600; i++) yaw = chaseHeadingYaw(yaw, 0, TICK_DT, 4);
    expect(Math.abs(yaw)).toBeCloseTo(180, 0);
  });
});
