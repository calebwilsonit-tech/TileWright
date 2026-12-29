import { describe, expect, it } from 'vitest';
import { C3D, makeMesh3D, rememberGarment, type Entity, type GarmentData, type Mesh3D } from '@tilewright/runtime';
import { ctxOf, flatScene, rig } from '@tilewright/plugin-sdk/testing';
import { actionDef, setActivePacks } from '@tilewright/behaviors';
import { gameViewOf } from '../scripting/script';

setActivePacks(undefined);

const file = (name: string): string => `assets/garments/${name}.garment.json`;
for (const [name, slot] of [['tee', 'top'], ['shirt', 'top'], ['coat', 'outer'], ['boots', 'feet']] as const) rememberGarment(file(name), { slot } as GarmentData);

describe('clothes in a running game', () => {
  it('are put on, swapped and taken off by event rows', () => {
    const r = rig(flatScene(4, 4).scene, { seed: 1 });
    const who = r.sim.world.spawn({ name: 'hero', tags: ['hero'], components: { [C3D.Mesh3D]: makeMesh3D({ shape: 'gltf', modelAsset: 'assets/models/hero.glb' }) } }) as Entity;
    const worn = (): string[] | undefined => who.get<Mesh3D>(C3D.Mesh3D)!.outfit;
    const act = (id: string, garment: string): void => void actionDef(id)!.run(ctxOf(r), { target: 'tag:hero', garment }, { picked: undefined } as never);
    for (const g of ['tee', 'coat', file('boots')]) act('wearGarment3d', g);
    expect(worn()).toEqual([file('tee'), file('coat'), file('boots')]);
    act('wearGarment3d', 'shirt');
    expect(worn()).toEqual([file('coat'), file('boots'), file('shirt')]);
    act('takeOffGarment3d', 'outer');
    act('takeOffGarment3d', 'shirt');
    expect(worn()).toEqual([file('boots')]);
    act('wearGarment3d', ' ');
    act('takeOffGarment3d', '');
    expect(worn()).toEqual([]);
  });

  it('are worn and changed by scripts', () => {
    const r = rig(flatScene(4, 4).scene, { seed: 1 });
    const hero = r.sim.world.spawn({ name: 'hero', tags: ['hero'], components: { [C3D.Mesh3D]: makeMesh3D({ shape: 'gltf', modelAsset: 'assets/models/hero.glb' }) } });
    const me = gameViewOf(ctxOf(r), hero, { log: () => undefined }).find('tag:hero')!;
    expect(me.outfit).toEqual([]);
    me.wear('tee');
    me.wear(file('coat'));
    me.wear('shirt');
    expect(me.outfit).toEqual([file('coat'), file('shirt')]);
    me.takeOff('coat');
    expect(me.outfit).toEqual([file('shirt')]);
    me.outfit = ['tee', 'boots'];
    expect(me.outfit).toEqual([file('tee'), file('boots')]);
    me.outfit = [];
    expect(me.outfit).toEqual([]);
  });
});
