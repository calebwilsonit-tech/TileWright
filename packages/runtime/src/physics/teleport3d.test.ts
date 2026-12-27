import { describe, expect, it } from 'vitest';
import { C } from '../scene/components';
import { World } from '../scene/world';
import { C3D, LEVEL_HEIGHT_3D, makeTransform3D, type Transform3D } from '../render3d/types';
import { teleportBody } from './physics';

describe('teleporting a 3D object', () => {
  it('moves the 3D pose with the isometric one', () => {
    const e = new World().spawn();
    e.set(C.Transform, { x: 1, y: 1, h: 0, facing: 's' });
    e.set(C3D.Transform3D, makeTransform3D({ x: 1, y: 0, z: 1 }));
    e.set(C3D.Body3D, { vx: 1, vy: 2, vz: 3 });
    e.set('state:controller3d', { vy: 4 });
    teleportBody({} as never, e, 5, 7, 2);
    expect(e.get(C3D.Body3D)).toMatchObject({ vx: 0, vy: 0, vz: 0 });
    expect(e.get('state:controller3d')).toMatchObject({ vy: 0 });
    expect(e.get<Transform3D>(C3D.Transform3D)).toMatchObject({ x: 5, y: 2 * LEVEL_HEIGHT_3D, z: 7 });
  });
});
