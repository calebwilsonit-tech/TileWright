import { describe, expect, it } from 'vitest';
import type { TileDefData } from '@tilewright/runtime';
import type { AssetFs } from '../studio/assets';
import { buildBehaviourPack, buildModelPack, buildSpritePack, buildStructurePack, buildTilePack, guessBehaviourNeeds, thumbnailSprite, type PackSource } from './build';
import { copyLibraryModel } from './model-copy';
import { applyImport, checkPack, decodeFile, encodeFile, findClashes } from './pack';

function source(files: Record<string, string>, tiles: TileDefData[] = []): PackSource {
  const fs = {
    read: async (f: string) => {
      const key = f.replace(/\\/g, '/').replace('P/', '');
      if (!(key in files)) throw new Error('missing');
      return files[key]!;
    },
    readBinary: async () => new Uint8Array([1, 2, 3]),
  } as unknown as AssetFs;
  return { fs, dir: 'P', tiles, autotile: [{ id: 'r', name: 'edge', base: 1, pattern: '********', result: 2 }], uiPrefabs: [], tileSize: { w: 64, h: 32 } };
}
const tile = (id: number, name: string, extra: Partial<TileDefData> = {}): TileDefData => ({ id, name, top: 1, left: 2, right: 3, ...extra });
const info = { name: 'Thing' };

describe('building packs from a project', () => {
  it('a tileset brings its variants, rules and pictures; the result checks out', async () => {
    const src = source({ 'assets/sprites/a.sprite.json': '{}', 'assets/sprites/e.sprite.json': '{}' }, [tile(1, 'A', { art: 'a' }), tile(2, 'A edge', { art: 'e', group: 1 }), tile(3, 'Other', { art: 'zzz' })]);
    const { pack, missing } = await buildTilePack(src, 'tileset', info, [1]);
    expect(missing).toEqual([]);
    expect(pack.tiles.map((t) => t.name)).toEqual(['A', 'A edge']);
    expect(pack.autotile).toHaveLength(1);
    expect(pack.files.map((f) => f.path).sort()).toEqual(['assets/sprites/a.sprite.json', 'assets/sprites/e.sprite.json']);
    expect(pack.tileSize).toEqual({ w: 64, h: 32 });
    expect(checkPack(pack)).toEqual([]);
    expect(thumbnailSprite(pack)).toBe('a');
  });

  it('reports pictures the project does not have instead of failing', async () => {
    const { pack, missing } = await buildTilePack(source({}, [tile(1, 'A', { art: 'gone' })]), 'tile', info, [1]);
    expect(missing).toEqual(['gone']);
    expect(pack.tiles).toHaveLength(1);
  });

  it('an attachment brings its other side, a prop its variants', async () => {
    const src = source({
      'assets/sprites/window.sprite.json': JSON.stringify({ meta: { otherSide: 'window_right' } }),
      'assets/sprites/window_right.sprite.json': '{}',
      'assets/sprites/oak.sprite.json': JSON.stringify({ meta: { variants: [{ sprite: 'oak2', weight: 1 }] } }),
      'assets/sprites/oak2.sprite.json': '{}',
    });
    expect((await buildSpritePack(src, 'attachment', info, ['window'])).pack.files.map((f) => f.path).sort()).toEqual(['assets/sprites/window.sprite.json', 'assets/sprites/window_right.sprite.json']);
    expect((await buildSpritePack(src, 'prop', info, ['oak'])).pack.files).toHaveLength(2);
  });

  it('a structure brings the tiles its blocks use and the pictures of the objects in it', async () => {
    const structure = { name: 'Hut', blocks: [{ x: 0, y: 0, z: 0, tile: 2 }], entities: [{ components: { sprite: { asset: 'window' } } }] };
    const src = source({ 'assets/structures/Hut.structure.json': JSON.stringify(structure), 'assets/sprites/b.sprite.json': '{}', 'assets/sprites/window.sprite.json': '{}' }, [tile(1, 'Unused'), tile(2, 'Brick', { art: 'b' })]);
    const { pack, missing } = await buildStructurePack(src, info, 'Hut');
    expect(missing).toEqual([]);
    expect(pack.tiles.map((t) => t.name)).toEqual(['Brick']);
    expect(pack.files.map((f) => f.path).sort()).toEqual(['assets/sprites/b.sprite.json', 'assets/sprites/window.sprite.json', 'assets/structures/Hut.structure.json']);
  });

  it('a behaviour brings the components and tables it mentions', async () => {
    const text = JSON.stringify({ rows: [{ when: 'Health.hp < 1', table: 'Loot' }] });
    expect(guessBehaviourNeeds(text, ['Health', 'Mana'], ['Loot', 'Prices'])).toEqual({ components: ['Health'], tables: ['Loot'] });
    const src = source({ 'assets/behaviors/Mortal.behavior.json': text, 'assets/components/Health.component.json': '{}' });
    const { pack, missing } = await buildBehaviourPack(src, info, ['Mortal'], { components: ['Health'], tables: ['Loot'] });
    expect(pack.files.map((f) => f.path)).toEqual(['assets/behaviors/Mortal.behavior.json', 'assets/components/Health.component.json']);
    expect(missing).toEqual(['table Loot']);
  });
});

describe('local GLB model packs', () => {
  function glb(json: object): Uint8Array {
    const text = JSON.stringify({ asset: { version: '2.0' }, ...json });
    const body = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4));
    const bytes = new Uint8Array(20 + body.length);
    const view = new DataView(bytes.buffer);
    [0x46546c67, 2, bytes.length, body.length, 0x4e4f534a].forEach((value, index) => view.setUint32(index * 4, value, true));
    bytes.set(body, 20);
    return bytes;
  }

  function modelSource(bytes: Uint8Array): PackSource {
    const src = source({});
    return { ...src, fs: { ...src.fs, list: async () => [{ name: 'Car.glb', dir: false, size: bytes.length }], readBinary: async () => bytes } };
  }

  it('packs model bytes without tile size and protects an existing differently cased name', async () => {
    const bytes = glb({});
    const { pack } = await buildModelPack(modelSource(bytes), info, 'assets/models/Car.glb');
    expect(pack).toMatchObject({ kind: 'model', formatVersion: 3, tileSize: undefined });
    expect(checkPack(pack)).toEqual([]);
    expect(decodeFile(pack.files[0]!)).toEqual(bytes);
    const have = { files: new Set(['assets/models/car.glb', 'assets/models/car_2.glb']), tiles: [], uiPrefabs: [] };
    expect(findClashes(pack, have)).toHaveLength(1);
    expect(applyImport(pack, have, 'rename').files[0]!.path).toBe('assets/models/Car_3.glb');
  });

  it('requires the lowercase models folder while allowing a case-insensitive file extension', async () => {
    const bytes = glb({});
    const { pack } = await buildModelPack(modelSource(bytes), info, 'assets/models/Car.glb');
    expect(checkPack({ ...pack, files: [encodeFile('assets/models/Car.GLB', bytes)] })).toEqual([]);
    expect(checkPack({ ...pack, files: [encodeFile('assets/Models/Car.glb', bytes)] })[0]).toMatch(/one GLB/);
    await expect(buildModelPack(modelSource(bytes), info, 'Assets/models/Car.glb')).rejects.toThrow(/Models folder/);
  });

  it('keeps an existing file and retries with the next name when a writer wins the race', async () => {
    const bytes = glb({});
    const { pack } = await buildModelPack(modelSource(bytes), info, 'assets/models/Car.glb');
    const have = { files: new Set(['assets/models/car.glb']), tiles: [], uiPrefabs: [] };
    const occupied = new Map<string, Uint8Array>([['assets/models/Car_2.glb', new Uint8Array([42])]]);
    const attempts: string[] = [];
    const first = await copyLibraryModel(pack, have, 'rename', async (path, data) => {
      attempts.push(path);
      if (occupied.has(path)) return false;
      occupied.set(path, data);
      return true;
    });
    expect(attempts).toEqual(['assets/models/Car_2.glb', 'assets/models/Car_3.glb']);
    expect(first.files.map((file) => file.path)).toEqual(['assets/models/Car_3.glb']);
    expect(first.renamed).toEqual(['Car -> Car_3']);
    expect(occupied.get('assets/models/Car_2.glb')).toEqual(new Uint8Array([42]));
    expect(occupied.get('assets/models/Car_3.glb')).toEqual(bytes);

    attempts.length = 0;
    const skipped = await copyLibraryModel(pack, { ...have, files: new Set() }, 'skip', async (path) => {
      attempts.push(path);
      return false;
    });
    expect(attempts).toEqual(['assets/models/Car.glb']);
    expect(skipped.files).toEqual([]);
    expect(skipped.skipped).toEqual(['assets/models/Car.glb']);
  });

  it('refuses GLB resources outside the pack both at save and install', async () => {
    const external = glb({ images: [{ uri: 'texture.png' }] });
    await expect(buildModelPack(modelSource(external), info, 'assets/models/Car.glb')).rejects.toThrow(/outside its GLB/);
    const { pack } = await buildModelPack(modelSource(glb({})), info, 'assets/models/Car.glb');
    expect(checkPack({ ...pack, files: [encodeFile('assets/models/Car.glb', external)] })[0]).toMatch(/outside its GLB/);
    expect(checkPack({ ...pack, files: [...pack.files, encodeFile('assets/scripts/other.ts', '')] })[0]).toMatch(/one GLB/);
    expect(checkPack({ ...pack, kind: 'prop' })[0]).toMatch(/3D model pack/);
    expect(checkPack({ ...pack, files: [encodeFile('assets/models/Car.glb', new Uint8Array([0, 1, 2, 3]))] })[0]).toMatch(/valid GLB/);
    await expect(buildModelPack(modelSource(glb({})), info, 'assets/models/../escape.glb')).rejects.toThrow();
  });
});
