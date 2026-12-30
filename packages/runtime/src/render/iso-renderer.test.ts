import { Texture, type Graphics, type Matrix } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ISO, unrotateVec, type ViewRotation } from '../iso/math';
import { TileMap, type TileSet } from '../tilemap/tilemap';
import { IsoRenderer } from './iso-renderer';

interface FillInstruction {
  action: string;
  data: {
    style?: { texture?: Texture; matrix?: Matrix | null; textureSpace?: string };
    path?: { shapePath?: { shapePrimitives?: { shape: { points?: number[] } }[] } };
  };
}

interface RendererInternals {
  artTextures: Map<string, Texture>;
  cellViews: Map<number, { gfx: Graphics }[]>;
}

function makeRenderer(map: TileMap, tileset: TileSet, view: ViewRotation = 0): { renderer: IsoRenderer; leftTex: Texture; rightTex: Texture } {
  const renderer = new IsoRenderer({ iso: { ...DEFAULT_ISO, view, mapW: map.width, mapH: map.height } });
  renderer.camera.setViewport(2048, 2048);
  renderer.camera.snapTo(renderer.worldToScreen(map.width / 2, map.height / 2, 0));
  const leftTex = new Texture({ source: Texture.WHITE.source });
  const rightTex = new Texture({ source: Texture.WHITE.source });
  const internals = renderer as unknown as RendererInternals;
  internals.artTextures.set('cliff_l', leftTex);
  internals.artTextures.set('cliff_r', rightTex);
  renderer.setTileMap(map, tileset);
  return { renderer, leftTex, rightTex };
}

function sideFills(renderer: IsoRenderer, map: TileMap, x: number, y: number, tex: Texture): { maxY: number; minY: number; matrixD: number | null }[] {
  const views = (renderer as unknown as RendererInternals).cellViews.get(y * map.width + x) ?? [];
  const out: { maxY: number; minY: number; matrixD: number | null }[] = [];
  for (const view of views) {
    const instructions = view.gfx.context.instructions as unknown as FillInstruction[];
    for (const instr of instructions) {
      if (instr.action !== 'fill' || instr.data.style?.texture !== tex) continue;
      const pts = instr.data.path?.shapePath?.shapePrimitives?.flatMap((p) => p.shape.points ?? []) ?? [];
      const ys = pts.filter((_, idx) => idx % 2 === 1);
      out.push({
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
        matrixD: instr.data.style.matrix ? instr.data.style.matrix.d : null,
      });
    }
  }
  return out;
}

const TILESET: TileSet = {
  1: { name: 'Flat', top: 0x55aa55, left: 0x448844, right: 0x336633 },
  2: { name: 'Cliff', top: 0x888888, left: 0x666666, right: 0x555555, leftArt: 'cliff_l', rightArt: 'cliff_r', faceLevels: 2 },
};

describe('IsoRenderer textured cliff skirts with batched flat ground', () => {
  const halfH = DEFAULT_ISO.tileH / 2;
  const levelPx = DEFAULT_ISO.heightPx;
  const oneLevelMaxY = halfH + levelPx; // bottom corner of 1-level exposed face (stops at ground z=0)
  const twoLevelMaxY = halfH + 2 * levelPx; // bottom corner of 2-level exposed face (extends to z=-1)

  it.each<ViewRotation>([0, 1, 2, 3])('clamps 1-level cliff with faceLevels: 2 to ground level in view %d and crops texture UV', (view) => {
    const map = new TileMap(16, 16);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) map.set(x, y, 1, 0);
    const cx = 7;
    const cy = 7;
    map.set(cx, cy, 2, 1);

    // Clear the front-right neighbour so left faces batched flat ground (1 level exposed) and right faces empty void (2 levels exposed).
    const rVec = unrotateVec(1, 0, view);
    map.set(cx + rVec.x, cy + rVec.y, 0, 0);

    const { renderer, leftTex, rightTex } = makeRenderer(map, TILESET, view);
    const leftStrips = sideFills(renderer, map, cx, cy, leftTex);
    const rightStrips = sideFills(renderer, map, cx, cy, rightTex);

    expect(leftStrips).toHaveLength(1);
    expect(leftStrips[0]!.maxY).toBeCloseTo(oneLevelMaxY, 5);
    expect(leftStrips[0]!.matrixD).toBeCloseTo(twoLevelMaxY / oneLevelMaxY, 5);

    expect(rightStrips).toHaveLength(1);
    expect(rightStrips[0]!.maxY).toBeCloseTo(twoLevelMaxY, 5);
    expect(rightStrips[0]!.matrixD).toBeNull();
  });

  it('repeats a 3-level textured cliff with faceLevels: 2 into one full strip and one cropped strip above batched flat ground', () => {
    const map = new TileMap(16, 16);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) map.set(x, y, 1, 0);
    map.set(6, 6, 2, 3);

    const { renderer, leftTex, rightTex } = makeRenderer(map, TILESET, 0);
    for (const tex of [leftTex, rightTex]) {
      const strips = sideFills(renderer, map, 6, 6, tex);
      expect(strips).toHaveLength(2);
      // First strip covers 2 full levels [0..-2]
      expect(strips[0]!.maxY).toBeCloseTo(twoLevelMaxY, 5);
      expect(strips[0]!.matrixD).toBeNull();
      // Second strip covers the remaining 1 level [-2..-3], stopping at ground z=0 with UV cropped
      expect(strips[1]!.maxY).toBeCloseTo(halfH + 3 * levelPx, 5);
      expect(strips[1]!.matrixD).toBeCloseTo(twoLevelMaxY / oneLevelMaxY, 5);
    }
  });

  it('updates textured cliff skirt clamping across chunk boundaries when front flat ground is edited', () => {
    const map = new TileMap(16, 16);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) map.set(x, y, 1, 0);
    // (7, 7) is at the corner of chunk (0, 0); in view 0 its front-left neighbour (7, 8) is in chunk (0, 1) and front-right (8, 7) is in chunk (1, 0).
    map.set(7, 7, 2, 1);

    const { renderer, leftTex, rightTex } = makeRenderer(map, TILESET, 0);
    expect(sideFills(renderer, map, 7, 7, leftTex)[0]!.maxY).toBeCloseTo(oneLevelMaxY, 5);
    expect(sideFills(renderer, map, 7, 7, rightTex)[0]!.maxY).toBeCloseTo(oneLevelMaxY, 5);

    // Removing the flat ground cell across the y chunk boundary exposes the full 2-level skirt on the left face only.
    map.set(7, 8, 0, 0);
    renderer.updateCells([{ x: 7, y: 8 }]);
    const leftExposed = sideFills(renderer, map, 7, 7, leftTex);
    const rightStillClamped = sideFills(renderer, map, 7, 7, rightTex);
    expect(leftExposed).toHaveLength(1);
    expect(leftExposed[0]!.maxY).toBeCloseTo(twoLevelMaxY, 5);
    expect(leftExposed[0]!.matrixD).toBeNull();
    expect(rightStillClamped).toHaveLength(1);
    expect(rightStillClamped[0]!.maxY).toBeCloseTo(oneLevelMaxY, 5);
    expect(rightStillClamped[0]!.matrixD).toBeCloseTo(twoLevelMaxY / oneLevelMaxY, 5);

    // Restoring flat ground across the chunk boundary clamps the left face back to ground level.
    map.set(7, 8, 1, 0);
    renderer.updateCells([{ x: 7, y: 8 }]);
    const leftReclamped = sideFills(renderer, map, 7, 7, leftTex);
    expect(leftReclamped).toHaveLength(1);
    expect(leftReclamped[0]!.maxY).toBeCloseTo(oneLevelMaxY, 5);
    expect(leftReclamped[0]!.matrixD).toBeCloseTo(twoLevelMaxY / oneLevelMaxY, 5);
  });
});
