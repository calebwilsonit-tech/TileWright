import { describe, expect, it } from 'vitest';
import { Camera } from './camera';
import { Simulation } from '../core/simulation';
import { currentFlags } from '../project/compat';
import { C, makeTransform, type TransformIso } from '../scene/components';
import { FLAG, TileMap } from '../tilemap/tilemap';
import { makeBody, physicsSystem, type Body } from '../physics/physics';

describe('2D runtime audit regression tests', () => {
  it('Camera.clearShake immediately stops shake and zeros offsets', () => {
    const cam = new Camera();
    cam.shake(12, 1);
    cam.update(1 / 60);
    expect(cam.shaking).toBe(true);
    cam.clearShake();
    expect(cam.shaking).toBe(false);
    expect(cam.worldToView({ x: 0, y: 0 })).toEqual({ x: cam.viewW / 2, y: cam.viewH / 2 });
  });

  it('block physics pits="block" rejects pit entry without corrupting grounded state', () => {
    const map = new TileMap(8, 8);
    map.fill(1, 0);
    map.setFlag(3, 2, FLAG.PIT);

    const sim = new Simulation(1);
    sim.map = map;
    sim.compat = { ...currentFlags(), timedGravity: false };
    sim.runtime.gravity = '-z';
    sim.addSystem('physics', physicsSystem);
    const e = sim.world.spawn({
      name: 'guard',
      components: {
        [C.Transform]: makeTransform(2.65, 2.5, 0),
        [C.Body]: makeBody({ height: 1.2, ledge: 'fall', pits: 'block' }),
      },
    });
    const t = e.require<TransformIso>(C.Transform);
    const b = e.require<Body>(C.Body);

    for (let i = 0; i < 15; i++) {
      b.vx = 6;
      sim.step();
    }
    expect(b.state).toBe('ground');
    expect(b.blockedTerrain).toBe(true);
    expect(Math.floor(t.x)).toBeLessThan(3);
  });
});
