import { afterEach, describe, expect, it } from 'vitest';
import { camera3dState, defaultSettings, environmentFor, sceneLook3d, withLook3d, type Environment3D } from '@tilewright/runtime';

describe('the player\'s own 3D settings', () => {
  afterEach(() => {
    camera3dState.player = { lookSpeed: 1, invertLook: false, picture: 'best' };
    camera3dState.reset();
  });

  it('change nothing until the player touches them', () => {
    expect(defaultSettings()).toMatchObject({ lookSpeed: 1, invertLook: false, picture: 'best', vibration: true, padStyle: 'auto' });
    const env = { water: { enabled: true } } as unknown as Environment3D;
    expect(environmentFor(env, 'best')).toBe(env);
    expect(environmentFor(undefined, 'fast')).toBeUndefined();
  });

  it('look speed and up-down swapped turn the camera as asked', () => {
    camera3dState.reset();
    const [yaw, pitch] = [camera3dState.yaw, camera3dState.pitch];
    camera3dState.addMouseLook(10, 10, 0.01);
    const [dy, dp] = [camera3dState.yaw - yaw, camera3dState.pitch - pitch];
    camera3dState.reset();
    camera3dState.player = { lookSpeed: 2, invertLook: true, picture: 'best' };
    camera3dState.addMouseLook(10, 10, 0.01);
    expect(camera3dState.yaw - yaw).toBeCloseTo(dy * 2);
    expect(camera3dState.pitch - pitch).toBeCloseTo(-dp * 2);
  });

  it('a faster picture leaves out the costly parts and never adds any', () => {
    const env = { ambientOcclusion: { enabled: true }, optimization: { pixelRatioCap: 0.9, shadowMapSize: 2048 }, water: { reflections: true, reflectionQuality: 0.3, caustics: true } } as unknown as Environment3D;
    const [fast, balanced] = [environmentFor(env, 'fast')!, environmentFor(env, 'balanced')!];
    expect(fast).toMatchObject({ ambientOcclusion: { enabled: false }, optimization: { pixelRatioCap: 0.75, shadowMapSize: 512 }, water: { reflectionQuality: 0.25, caustics: false } });
    expect(balanced).toMatchObject({ ambientOcclusion: { enabled: true }, optimization: { pixelRatioCap: 0.9, shadowMapSize: 1024 }, water: { reflectionQuality: 0.3, caustics: true } });
    expect(env.optimization!.shadowMapSize).toBe(2048);
  });

  it('a running game lays changes over the scene, group by group, and takes them off again', () => {
    const env = { exposure: 1, volumetricFog: { enabled: true, density: 0.01 } } as unknown as Environment3D;
    expect(withLook3d(env, null)).toBe(env);
    expect(withLook3d(undefined, { exposure: 2 })).toBeUndefined();
    expect(withLook3d(env, { exposure: 2, volumetricFog: { density: 0.05 } } as never)).toEqual({ exposure: 2, volumetricFog: { enabled: true, density: 0.05 } });
    expect(env.volumetricFog!.density).toBe(0.01);
    const v = sceneLook3d.version;
    sceneLook3d.set(null);
    expect(sceneLook3d.version).toBe(v);
    sceneLook3d.set({ exposure: 2 });
    sceneLook3d.set(null);
    expect([sceneLook3d.version, sceneLook3d.patch]).toEqual([v + 2, null]);
  });
});
