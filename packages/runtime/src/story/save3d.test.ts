import { describe, expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import { CURRENT_SCHEMA_VERSION } from '../project/schema';
import { loadScene, tileMapToRows } from '../project/scene';
import { TileMap } from '../tilemap/tilemap';
import { C, type TransformIso } from '../scene/components';
import { C3D, LEVEL_HEIGHT_3D, defaultTerrain3D, makeMesh3D, makeTransform3D, type Mesh3D, type Transform3D } from '../render3d/types';
import { applySave, parseSave, serializeGame, settleIn3D } from './save';

function game(): Simulation {
  const map = new TileMap(12, 12);
  map.fill(1, 0);
  const sim = new Simulation();
  loadScene(sim, {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    name: 'T',
    map: tileMapToRows(map),
    entities: [{ id: 'p', name: 'Hero', tags: ['player'], components: { transform: { x: 2, y: 2, h: 0, facing: 2 }, transform3d: makeTransform3D({ x: 2, z: 2 }) } }],
    regions: [],
    wires: [],
    variables: [],
    events: [],
  } as never, { scene: 'scenes/main.scene.json' });
  return sim;
}
const hero = (s: Simulation): { t: TransformIso; t3: Transform3D } => {
  const e = s.world.withTag('player')[0]!;
  return { t: e.get<TransformIso>(C.Transform)!, t3: e.get<Transform3D>(C3D.Transform3D)! };
};

describe('saving a 3D player', () => {
  it('puts the player back where they stood, facing the way they faced', () => {
    const a = game();
    Object.assign(hero(a).t3, { x: 7.5, y: 2.6, z: 9.25, ry: 135 });
    Object.assign(hero(a).t, { x: 7.5, y: 9.25, h: 2.6 / LEVEL_HEIGHT_3D });
    const text = JSON.stringify(serializeGame(a, { stamp: 's' }));
    const b = game();
    applySave(b, parseSave(text));
    expect(hero(b).t3).toMatchObject({ x: 7.5, y: 2.6, z: 9.25, ry: 135 });
  });

  it('places the 3D player from an old save that only kept the isometric position', () => {
    const a = game();
    const save = serializeGame(a, { stamp: 's' }) as unknown as { player: Record<string, unknown> };
    delete save.player.t3;
    Object.assign(save.player, { x: 8, y: 6, h: 2 });
    const b = game();
    applySave(b, parseSave(JSON.stringify(save)));
    expect(hero(b).t3).toMatchObject({ x: 8, y: 2 * LEVEL_HEIGHT_3D, z: 6, ry: 0 });
  });
});

describe('saving what a 3D player wears', () => {
  const mesh = (s: Simulation): Mesh3D => s.world.withTag('player')[0]!.get<Mesh3D>(C3D.Mesh3D)!;
  const dressed = (outfit?: string[]): Simulation => {
    const s = game();
    s.world.withTag('player')[0]!.set(C3D.Mesh3D, makeMesh3D({ shape: 'gltf', ...(outfit ? { outfit } : {}) }));
    return s;
  };
  const loaded = (from: Simulation, into: Simulation): string[] | undefined => {
    applySave(into, parseSave(JSON.stringify(serializeGame(from, { stamp: 's' }))));
    return mesh(into).outfit;
  };

  it('dresses the player in what they wore, whatever the scene starts them in', () => {
    const a = dressed(['assets/garments/tee.garment.json']);
    mesh(a).outfit = ['assets/garments/tee.garment.json', 'assets/garments/coat.garment.json'];
    const b = dressed(['assets/garments/boots.garment.json']);
    expect(loaded(a, b)).toEqual(mesh(a).outfit);
    expect(mesh(b).outfit).not.toBe(mesh(a).outfit);
    expect(loaded(dressed([]), dressed(['assets/garments/tee.garment.json']))).toEqual([]); // everything was taken off
    expect(loaded(dressed(), dressed())).toBeUndefined();
  });

  it('keeps the clothes of somebody else who is tagged persistent', () => {
    const cast = (outfit: string[]): Simulation => {
      const s = new Simulation();
      const meta = { schemaVersion: CURRENT_SCHEMA_VERSION, name: 'T', map: tileMapToRows(new TileMap(4, 4)), regions: [], wires: [], variables: [], events: [] };
      loadScene(s, { ...meta, entities: [{ id: 'k', name: 'Keeper', tags: ['persistent'], components: { transform: { x: 1, y: 1, h: 0, facing: 2 }, mesh3d: makeMesh3D({ outfit }) } }] } as never, { scene: 'a' });
      return s;
    };
    const b = cast(['a.garment.json']);
    applySave(b, parseSave(JSON.stringify(serializeGame(cast(['b.garment.json']), { stamp: 's' }))));
    expect(b.world.withTag('persistent')[0]!.get<Mesh3D>(C3D.Mesh3D)!.outfit).toEqual(['b.garment.json']);
  });

  it('leaves the clothes of the scene on for a save made before clothes were kept', () => {
    expect(loaded(game(), dressed(['assets/garments/tee.garment.json']))).toEqual(['assets/garments/tee.garment.json']);
  });
});

describe('arriving in a 3D scene', () => {
  it('stands the 3D player where the map position is, on the terrain of that scene', () => {
    const s = game();
    Object.assign(hero(s).t, { x: 9, y: 9 });
    const terrain = defaultTerrain3D({ enabled: true, width: 12, depth: 12, offsetX: 6, offsetZ: 6, baseY: 3 });
    settleIn3D(s.world.withTag('player')[0]!, s.map, terrain);
    expect(hero(s).t3).toMatchObject({ x: 9, y: 3, z: 9 });
    expect(hero(s).t.h).toBeCloseTo(3 / LEVEL_HEIGHT_3D);
  });

  it('keeps the height asked for when it is above the ground', () => {
    const s = game();
    settleIn3D(s.world.withTag('player')[0]!, s.map, null, 4);
    expect(hero(s).t3.y).toBeCloseTo(4 * LEVEL_HEIGHT_3D);
  });
});
