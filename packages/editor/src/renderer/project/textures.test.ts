import { describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({ api: () => bridge, joinPath: (...parts: string[]) => parts.join('/') }));
const bridge = vi.hoisted(() => ({ importFile: vi.fn(), fs: { writeBinaryNew: vi.fn() } }));
import { C3D, makeMesh3D, makeTransform3D, type EntityData } from '@tilewright/runtime';
import { collectMaterialTexturePaths, findMissingMaterialProblems, normalizeRelativeAssetPath } from './textures';

describe('material texture diagnostics', () => {
  it('normalizes safe relative paths and rejects traversal', () => {
    expect(normalizeRelativeAssetPath('assets/textures/glow.png')).toBe('assets/textures/glow.png');
    expect(normalizeRelativeAssetPath('/assets\\glow.png')).toBe('assets/glow.png');
    expect(normalizeRelativeAssetPath('../secret.png')).toBeNull();
    expect(normalizeRelativeAssetPath('assets/../secret.png')).toBeNull();
    expect(normalizeRelativeAssetPath('')).toBeNull();
  });

  it('collects referenced material texture slots and reports missing files with entity targets', () => {
    const entities: EntityData[] = [
      {
        id: 'e3',
        name: 'Smile Gate',
        tags: ['gate'],
        components: {
          [C3D.Transform3D]: makeTransform3D({ x: 12, y: 1, z: 9.5 }),
          [C3D.Mesh3D]: makeMesh3D({
            shape: 'box',
            material: {
              ...makeMesh3D().material,
              emissiveMapAsset: 'assets/glow.png',
              normalMapAsset: 'assets/textures/valid_normal.png',
              flatShading: true,
              envMapIntensity: 1.6,
              normalScale: 2.1,
            },
          }),
        },
      },
    ];
    expect(collectMaterialTexturePaths(entities)).toEqual(['assets/glow.png', 'assets/textures/valid_normal.png']);
    const problems = findMissingMaterialProblems(entities, new Set(['assets/glow.png']));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      id: 'missing-tex-e3-emissiveMapAsset',
      severity: 'error',
      target: { kind: 'entity', id: 'e3', x: 12, y: 9.5 },
    });
    expect(problems[0]!.message).toContain('assets/glow.png');
    expect(problems[0]!.message).toContain('Smile Gate');

    // Relinking to a valid texture clears the problem; path traversal is always flagged
    const relinked: EntityData[] = [
      {
        ...entities[0]!,
        components: {
          ...entities[0]!.components,
          [C3D.Mesh3D]: makeMesh3D({
            shape: 'box',
            material: {
              ...makeMesh3D().material,
              emissiveMapAsset: 'assets/textures/valid_normal.png',
            },
          }),
        },
      },
    ];
    expect(findMissingMaterialProblems(relinked, new Set(['assets/glow.png']))).toEqual([]);

    const traversal: EntityData[] = [
      {
        ...entities[0]!,
        components: {
          ...entities[0]!.components,
          [C3D.Mesh3D]: makeMesh3D({
            shape: 'box',
            material: {
              ...makeMesh3D().material,
              emissiveMapAsset: '../outside.png',
            },
          }),
        },
      },
    ];
    expect(findMissingMaterialProblems(traversal, new Set(['../outside.png']))).toHaveLength(1);
  });
});

describe('texture imports', () => {
  it('does not replace an existing texture when names collide', async () => {
    const { importTextureFile } = await import('./textures');
    const fs = new Map<string, Uint8Array>([['/project/assets/textures/wood.png', new Uint8Array([1])]]);
    const picker = vi.spyOn(bridge, 'importFile').mockResolvedValue({ name: 'wood.png', bytes: new Uint8Array([2]) });
    const writer = vi.spyOn(bridge.fs, 'writeBinaryNew').mockImplementation(async (file, bytes) => {
      if (fs.has(file)) return false;
      fs.set(file, bytes);
      return true;
    });
    try {
      expect(await importTextureFile('/project')).toBe('assets/textures/wood-1.png');
      expect(fs.get('/project/assets/textures/wood.png')).toEqual(new Uint8Array([1]));
      expect(fs.get('/project/assets/textures/wood-1.png')).toEqual(new Uint8Array([2]));
    } finally { picker.mockRestore(); writer.mockRestore(); }
  });
});
