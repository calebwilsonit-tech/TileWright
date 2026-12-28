import { describe, expect, it, vi } from 'vitest';
import { C3D, Simulation, TICK_DT, makeBody3D, makeCollider3D, makeMesh3D, makeTransform3D, stepPhysics3D } from '@tilewright/runtime';
import { gameViewOf } from '../scripting/script';
import { contextOf } from '../story/context';
import { shooter3d } from './gameplay3d';

describe('3D gameplay compatibility', () => {
  it.each([true, false])('aims forward after physics writes back rotation (rotation locked: %s)', (lockRotation) => {
    const sim = new Simulation();
    const transform = makeTransform3D({ y: 2, ry: 175 });
    const shooter = sim.world.spawn()
      .set(C3D.Transform3D, transform)
      .set(C3D.Body3D, makeBody3D({ lockRotation, gravityScale: 0 }));
    const target = sim.world.spawn()
      .set(C3D.Transform3D, makeTransform3D({ x: 0.5, y: 2, z: -6 }))
      .set(C3D.Collider3D, makeCollider3D({ h: 3, offsetY: 1.5 }));
    const ctx = contextOf(sim);
    stepPhysics3D({ world: sim.world }, TICK_DT);
    if (lockRotation) expect([transform.rx, transform.ry, transform.rz]).toEqual([0, 175, 0]);

    vi.spyOn(ctx.input, 'pressed').mockImplementation((action) => action === 'attack');
    shooter3d.update!(ctx, shooter, { ...shooter3d.defaults, aimFromCamera: false });
    expect(ctx.events.of('hitscan3d-hit')).toMatchObject([{ target: target.id }]);
  });

  it('allows untagged script rays to hit visible meshes in existing projects', () => {
    const sim = new Simulation();
    const source = sim.world.spawn();
    const target = sim.world.spawn({ tags: ['decoration'] })
      .set(C3D.Transform3D, makeTransform3D({ z: 4 }))
      .set(C3D.Mesh3D, makeMesh3D({ shape: 'box' }));
    const game = gameViewOf(contextOf(sim), source, { log: () => undefined });
    const raycast = (options?: Parameters<typeof game.physics3d.raycast>[2]) =>
      game.physics3d.raycast({ x: 0, y: 0.5, z: 0 }, { x: 0, y: 0, z: 1 }, options);
    expect(raycast()?.entity?.id).toBe(target.id);
    expect(raycast({ includeVisuals: false })).toBeNull();
  });
});
