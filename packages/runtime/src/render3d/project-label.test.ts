import { expect, it } from 'vitest';
import { OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { projectPoint3D } from './renderer3d';

it('projects world labels with the active camera and hides points behind it or outside its frustum', () => {
  for (const camera of [new PerspectiveCamera(60, 2, 0.1, 100), new OrthographicCamera(-4, 4, 2, -2, 0.1, 100)]) {
    camera.position.set(5, 1, 0);
    camera.updateMatrixWorld();
    const at = (x: number, y: number, z: number) => projectPoint3D(new Vector3(x, y, z), camera, 800, 400);
    expect(at(5, 1, -4)).toEqual({ x: 400, y: 200 });
    expect(at(5, 2, -4)?.y).toBeLessThan(200);
    expect(at(5, 1, 4)).toBeNull();
    expect(at(20, 1, -4)).toBeNull();
  }
});
