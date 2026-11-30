import { describe, expect, it } from 'vitest';
import { celFor } from '@tilewright/runtime';
import { DrawProblem } from './drawing';
import { animateSprite, moveAreas, paintSprite } from './painting';

const at = (cel: Uint8Array, w: number, x: number, y: number) => cel[y * w + x];

describe('Claude paints with the studio\'s tools', () => {
  it('paints strokes as the studio would: shapes, lines with a brush size, dots and fills', () => {
    const s = paintSprite({
      name: 'blob',
      width: 16,
      height: 16,
      palette: ['#202030', '#c04040', '#ffffff'],
      frames: [{ strokes: [{ tool: 'rect', color: 1, from: [2, 2], to: [13, 13], outline: 1 }, { tool: 'fill', color: 2, at: [7, 7] }, { tool: 'line', color: 3, from: [4, 4], to: [11, 4], size: 2 }, { tool: 'pencil', color: 1, points: [[7, 9]] }] }],
      feet: [8, 15],
    });
    const cel = celFor(s, 0, 'l1');
    expect(at(cel, 16, 2, 2)).toBe(1);
    expect(at(cel, 16, 2, 8)).toBe(1);
    expect(at(cel, 16, 8, 11)).toBe(2);
    expect(at(cel, 16, 6, 4)).toBe(3);
    expect(at(cel, 16, 7, 9)).toBe(1);
    expect(at(cel, 16, 0, 0)).toBe(0);
    expect(s.origin).toEqual({ x: 8, y: 15 });
    expect(s.palette[2]).toBe('#c04040ff');
  });

  it('animates by copying frames, moving parts of them, mirroring, and naming clips by facing', () => {
    const s = paintSprite({
      name: 'bob',
      width: 8,
      height: 8,
      palette: ['#ffffff'],
      frames: [{ strokes: [{ tool: 'rect', color: 1, from: [1, 1], to: [2, 3] }] }, { from: 1, moves: [{ area: [0, 0, 7, 3], dx: 0, dy: 1 }] }, { from: 1, flip: true }],
      clips: [{ name: 'idle', dirs: { SE: [1, 2], NE: [3] }, mirror: true }],
    });
    expect(at(celFor(s, 1, 'l1'), 8, 1, 1)).toBe(0);
    expect(at(celFor(s, 1, 'l1'), 8, 1, 4)).toBe(1);
    expect(at(celFor(s, 2, 'l1'), 8, 6, 1)).toBe(1);
    expect(s.clips[0]).toMatchObject({ name: 'idle', mirror: true, dirs: { SE: [0, 1], NE: [2] } });
  });

  it('adds frames and clips to a sprite there is, and says plainly what is wrong', () => {
    const s = paintSprite({ name: 'x', width: 4, height: 4, palette: ['#ffffff'], frames: [{ strokes: [{ tool: 'pencil', color: 1, points: [[0, 0]] }] }] });
    const a = animateSprite(s, { frames: [{ from: 1, moves: [{ area: [0, 0, 3, 3], dx: 1, dy: 1 }] }], clips: [{ name: 'walk', frames: [1, 2] }] });
    expect(a.frames.length).toBe(2);
    expect(at(celFor(a, 1, 'l1'), 4, 1, 1)).toBe(1);
    expect(a.clips[0]!.all).toEqual([0, 1]);
    expect(() => paintSprite({ name: 'y', width: 4, height: 4, palette: ['#fff'], frames: [{}] })).toThrow(DrawProblem);
    expect(() => paintSprite({ name: 'y', width: 4, height: 4, palette: ['#ffffff'], frames: [{ from: 2 }] })).toThrow(/does not exist/);
    expect(() => paintSprite({ name: 'y', width: 4, height: 4, palette: ['#ffffff'], frames: [{ strokes: [{ tool: 'fill', color: 3, at: [0, 0] }] }] })).toThrow(/not in the palette/);
    expect(moveAreas(new Uint8Array([1, 0, 0, 0]), 2, 2, [{ area: [0, 0, 0, 0], dx: 1, dy: 1 }])).toEqual(new Uint8Array([0, 0, 0, 1]));
  });
});
