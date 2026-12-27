import { describe, expect, it } from 'vitest';
import { followHeadingYaw, makeCamera3D, sunShadowFocus } from './types';

describe('a follow camera that stays behind', () => {
  it('is on for a new camera, and a camera saved without the setting stays as it was', () => {
    expect(makeCamera3D().followHeading).toBe(true);
    const { followHeading: _gone, ...old } = makeCamera3D();
    expect('followHeading' in old).toBe(false);
  });

  it('starts behind the target', () => {
    expect(followHeadingYaw(null, 180, 1 / 60)).toBe(0);
    expect(followHeadingYaw(null, 90, 1 / 60)).toBe(-90);
  });

  it('eases round as the target turns, the short way', () => {
    let yaw = followHeadingYaw(0, 270, 1 / 60, 3);
    expect(yaw).toBeGreaterThan(0);
    expect(yaw).toBeLessThan(90);
    for (let i = 0; i < 600; i++) yaw = followHeadingYaw(yaw, 270, 1 / 60, 3);
    expect(yaw).toBeCloseTo(90, 1);
  });

  it('does not swing round when the target comes back toward it', () => {
    expect(followHeadingYaw(null, 0, 1 / 60)).toBe(0);
    expect(followHeadingYaw(0, 10, 1 / 60)).toBe(0);
  });
});

describe('where the sun shadow box goes', () => {
  const sun = { x: 9, y: 15, z: -26 };

  it('follows the camera, however far from the middle of the map it is', () => {
    const f = sunShadowFocus({ x: 500, y: 6, z: 300 }, { x: 0, y: -0.6, z: -0.8 }, sun, 56 / 2048);
    expect(f.x).toBeCloseTo(500, 0);
    expect(f.z).toBeCloseTo(292, 0);
  });

  it('moves in whole texels', () => {
    const texel = 0.5;
    const at = (x: number): number => sunShadowFocus({ x, y: 6, z: 0 }, { x: 0, y: -0.6, z: -0.8 }, { x: 0, y: 1, z: 0 }, texel).x;
    expect(at(10.1)).toBe(at(10.2));
    expect(at(11) - at(10)).toBeCloseTo(1, 6);
  });
});
