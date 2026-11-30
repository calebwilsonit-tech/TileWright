import { describe, expect, it } from 'vitest';
import { decodeRle, stringifySprite } from '@tilewright/runtime';
import { buildArtScript, compareBuilt, parseArtScript, type ArtScript } from './art-scripts';

/** A small sword: a blade (colour 1), its edge (2) and a hilt (3). */
const SWORD: ArtScript = {
  name: 'sword',
  width: 8,
  height: 8,
  palette: ['#b4bcc6', '#e6eaee', '#5a3a1a'],
  frames: [{ strokes: [{ tool: 'line', color: 1, from: [1, 6], to: [6, 1] }, { tool: 'pencil', color: 2, points: [[6, 1]] }, { tool: 'line', color: 3, from: [0, 5], to: [2, 7] }] }],
  variants: { 'sword-gold': { '1': '#d8b040', '2': '#fff0b0' }, 'sword-moon': { '1': '#9ad8ff' } },
};

describe('art scripts', () => {
  it('paints the sprite and dyes a version for each variant, the same pixels in other colours', () => {
    const [base, gold, moon] = buildArtScript(SWORD);
    expect([base, gold, moon].map((s) => s!.name)).toEqual(['sword', 'sword-gold', 'sword-moon']);
    expect(gold!.frames[0]!.cels).toEqual(base!.frames[0]!.cels);
    expect(gold!.palette[1]).toBe('#d8b040ff');
    expect(gold!.palette[3]).toBe(base!.palette[3]);
    expect(moon!.palette[2]).toBe(base!.palette[2]);
    const px = decodeRle(base!.frames[0]!.cels.l1!, 64);
    expect(px.filter((v) => v === 1).length).toBeGreaterThan(3);
  });

  it('says what is wrong with a variant, or a script that is not one', () => {
    expect(() => buildArtScript({ ...SWORD, variants: { 'sword-x': { '9': '#ffffff' } } })).toThrow(/colour 9 is not one of the 3/);
    expect(() => buildArtScript({ ...SWORD, variants: { sword: {} } })).toThrow(/name of its own/);
    expect(() => parseArtScript('{oops', 'bad.art.json')).toThrow(/bad.art.json is not JSON/);
  });

  it('tells sprites that are new, changed or the same as the project has', () => {
    const built = buildArtScript(SWORD);
    const have = new Map([['sword', stringifySprite(built[0]!)], ['sword-gold', stringifySprite({ ...built[1]!, palette: built[0]!.palette })]]);
    expect(compareBuilt(built, (n) => have.get(n) ?? null)).toEqual({ made: ['sword-moon'], changed: ['sword-gold'], same: ['sword'] });
  });
});
