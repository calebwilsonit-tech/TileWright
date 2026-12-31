import { expect, it } from 'vitest';
import { Camera, Material } from 'three';
import { Sprite3DVisual } from './sprite3d';
import { makeSprite3D } from './types';

it.each([true, false])('keeps translucent cards out of the depth buffer and restores cutouts (lit %s)', (lit) => {
  const card = new Sprite3DVisual(1);
  for (const opacity of [1, 0.45, 1]) {
    card.update(makeSprite3D({ opacity, lit }), 0, new Camera());
    expect((card.mesh.material as Material).depthWrite).toBe(opacity === 1);
  }
  card.dispose();
});
