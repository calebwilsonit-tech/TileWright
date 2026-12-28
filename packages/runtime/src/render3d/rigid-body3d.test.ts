import { describe, expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import { TICK_DT } from '../core/timestep';
import { World } from '../scene/world';
import { applyImpulseAtPoint3D, entitiesInTrigger3D, raycast3D, stepPhysics3D } from './physics3d';
import { C3D, defaultTerrain3D, makeBody3D, makeCollider3D, makeTransform3D, type Body3D, type Collider3D, type Transform3D } from './types';

function makeTestBody(world: World, transform: Partial<Transform3D>, body?: Partial<Body3D>, collider?: Partial<Collider3D>) {
  const entity = world.spawn().set(C3D.Transform3D, makeTransform3D(transform)).set(C3D.Collider3D, makeCollider3D({ offsetY: 0, ...collider }));
  if (body) entity.set(C3D.Body3D, makeBody3D(body));
  return entity;
}

const position = (entity: ReturnType<typeof makeTestBody>) => entity.require<Transform3D>(C3D.Transform3D);
const body = (entity: ReturnType<typeof makeTestBody>) => entity.require<Body3D>(C3D.Body3D);
const down = { x: 0, y: -1, z: 0 };

describe('Rapier 3D rigid bodies', () => {
  it('tumbles on impact and accepts an off-center impulse', () => {
    const world = new World();
    const box = makeTestBody(world, { y: 2, rz: 24 }, { mode: 'dynamic', lockRotation: false, bounciness: 0.25 });
    for (let i = 0; i < 30; i++) stepPhysics3D({ world }, TICK_DT);
    expect(Math.abs(position(box).rz - 24)).toBeGreaterThan(5);
    const p = position(box);
    applyImpulseAtPoint3D(box, { x: 0, y: 8, z: 0 }, { x: p.x + 0.6, y: p.y, z: p.z });
    stepPhysics3D({ world }, TICK_DT);
    expect(Math.abs(body(box).wz ?? 0)).toBeGreaterThan(0.5);
    expect(position(box).y).toBeGreaterThan(0);
  });

  it('keeps fast rigid bodies on the near side of a thin wall', () => {
    const world = new World();
    makeTestBody(world, { x: 1, y: 1 }, undefined, { w: 0.06, h: 2, d: 3 });
    const fast = makeTestBody(world, { y: 1 }, { mode: 'dynamic', gravityScale: 0, vx: 120 }, { w: 0.2, h: 0.2, d: 0.2 });
    stepPhysics3D({ world }, 2 * TICK_DT);
    expect(position(fast).x).toBeLessThan(0.93);
  });

  it('detects a dynamic trigger without pushing and isolates trigger state per world', () => {
    const world = new World();
    const otherWorld = new World();
    const sensor = makeTestBody(world, { y: 2 }, { mode: 'dynamic', gravityScale: 0 }, { isTrigger: true });
    const object = makeTestBody(world, { x: 0.2, y: 2 }, { mode: 'dynamic', gravityScale: 0 });
    makeTestBody(otherWorld, { y: 2 }, undefined, { isTrigger: true });
    stepPhysics3D({ world }, TICK_DT);
    stepPhysics3D({ world: otherWorld }, TICK_DT);
    expect(position(sensor).x).toBe(0);
    expect(position(object).x).toBeCloseTo(0.2);
    expect(entitiesInTrigger3D(world, sensor.id)).toEqual([object.id]);
    expect(entitiesInTrigger3D(otherWorld, sensor.id)).toEqual([]);
  });

  it('composes parent translation, rotation and scale and keeps dynamic writeback local', () => {
    const world = new World();
    const parent = makeTestBody(world, { x: 10, y: 2, ry: 90, sx: 2, sy: 2, sz: 2 });
    parent.remove(C3D.Collider3D);
    parent.set('meta', { sceneId: 'parent' });
    const child = makeTestBody(world, { x: 2, parent: 'parent' }, { mode: 'dynamic', gravityScale: 0, vz: -6 });
    const trace = () => raycast3D({ world }, { x: 10, y: 8, z: -4 }, down, { includeVisuals: false });
    expect(trace()?.entityId).toBe(child.id);
    stepPhysics3D({ world }, TICK_DT);
    expect(position(child).x).toBeGreaterThan(2);
    expect(position(child).y).toBeCloseTo(0);
    expect(trace()?.entityId).toBe(child.id);
    expect(raycast3D({ world }, { x: 2, y: 8, z: 0 }, down)).toBeNull();
  });

  it('uses exact shape normals and layer filters for convex, triangle mesh and heightfield geometry', () => {
    const world = new World();
    const convex = makeTestBody(world, { y: 1 }, undefined, { shape: 'convex', layer: 2, vertices: [-1, 0, -1, 1, 0, -1, 0, 0, 1, 0, 1, 0] });
    const mesh = makeTestBody(world, { x: 3, y: 1 }, undefined, { shape: 'trimesh', vertices: [-1, 0, -1, 0, 1, 1, 1, 0, -1], indices: [0, 1, 2] });
    const trace = (x: number, z: number, maxDistance = 20, layerMask?: number) => raycast3D(
      { world }, { x, y: 8, z }, down, { maxDistance, layerMask },
    );
    expect(trace(0, 0, 20, 1)).toBeNull();
    expect(trace(0, 0, 20, 2)?.entityId).toBe(convex.id);
    expect(trace(3, 0)?.entityId).toBe(mesh.id);
    const normal = trace(3, 0)?.normal;
    expect(normal?.y).toBeGreaterThan(0.8);
    expect(normal?.z).toBeLessThan(-0.4);

    const heights = Array.from({ length: 81 }, (_, i) => (i % 9) / 4);
    const terrain = defaultTerrain3D({ enabled: true, width: 10, depth: 10, segments: 8, heights, baseY: -2, offsetX: 0, offsetZ: 0 });
    const hit = raycast3D({ world: new World(), terrain }, { x: 2.5, y: 4, z: 0 }, down);
    expect(hit?.kind).toBe('terrain');
    expect(hit?.point.y).toBeCloseTo(-0.5);
  });

  it('holds an off-center body on a hinge and respects joint removal', () => {
    const world = new World();
    const pin = makeTestBody(world, { y: 4 }, undefined, { w: 0.2, h: 0.2, d: 0.2 });
    const arm = makeTestBody(world, { x: 1, y: 4 }, { mode: 'dynamic', lockRotation: false }, { w: 2, h: 0.2, d: 0.2 });
    arm.set(C3D.Joint3D, { kind: 'hinge', target: pin.id, anchor: { x: -1, y: 0, z: 0 }, axis: { x: 0, y: 0, z: 1 } });
    for (let i = 0; i < 20; i++) stepPhysics3D({ world }, TICK_DT);
    expect(position(arm).y).toBeGreaterThan(2.85);
    expect(Math.abs(position(arm).rz)).toBeGreaterThan(15);
    arm.remove(C3D.Joint3D);
    for (let i = 0; i < 60; i++) stepPhysics3D({ world }, TICK_DT);
    expect(position(arm).y).toBeLessThan(1.2);
  });

  it('reproduces the exact component state for the same fixed tick sequence', () => {
    const replay = (dt: number, steps: number) => {
      const { world } = new Simulation();
      const box = makeTestBody(world, { y: 2.7, rx: 24 }, { mode: 'dynamic', vx: 0.4, lockRotation: false });
      for (let i = 0; i < steps; i++) stepPhysics3D({ world }, dt);
      return [position(box), body(box)];
    };
    expect(replay(TICK_DT, 120)).toEqual(replay(2 * TICK_DT, 60));
  });
});
