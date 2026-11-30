import { celFor, encodeRle, floodPoints, newCel, newSprite, type Cel, type ClipData, type SpriteData } from '@tilewright/runtime';
import { shapePixels } from '../studio/paint';
import { DrawProblem } from './drawing';

/**
 * Claude painting the way a person paints in the sprite studio: stroke by stroke with the studio's own tools (pencil dots,
 * lines with a brush size, rectangles and ellipses filled or outlined, flood fills), worked out with the studio's own pixel
 * functions, so what Claude paints is exactly what those strokes would give by hand. Frames start blank, or as a copy of an
 * earlier frame (with parts of it moved: a body bobbing, an arm raised), and clips name the animations, with the frames for
 * each facing and the left-hand ones mirrored. Pure: no window needed.
 */

export type Pt2 = [number, number];

export type Stroke =
  | { tool: 'pencil'; color: number; points: Pt2[]; size?: number }
  | { tool: 'line'; color: number; from: Pt2; to: Pt2; size?: number }
  | { tool: 'rect' | 'ellipse'; color: number; from: Pt2; to: Pt2; outline?: number }
  | { tool: 'fill'; color: number; at: Pt2 }
  | { tool: 'erase'; points?: Pt2[]; from?: Pt2; to?: Pt2; size?: number };

export interface Move {
  /** The area to move: x0, y0, x1, y1 (inclusive). */
  area: [number, number, number, number];
  dx: number;
  dy: number;
}

export interface PaintFrame {
  /** Start from a blank frame (the default for the first), or a copy of an earlier one (1 is the first frame). */
  from?: number;
  /** Parts of the copied frame moved first (in order; what is left behind is cleared). */
  moves?: Move[];
  /** Mirror the copied frame left to right before painting. */
  flip?: boolean;
  strokes?: Stroke[];
  ms?: number;
}

export interface PaintClip {
  name: string;
  /** Frame numbers (1 is the first), for every facing. */
  frames?: number[];
  /** Frames for particular facings (E, SE, S, SW, W, NW, N, NE). */
  dirs?: Partial<Record<'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW' | 'N' | 'NE', number[]>>;
  loop?: boolean;
  /** Facings to the left use the right-hand frames, mirrored. */
  mirror?: boolean;
}

export interface PaintSpec {
  name: string;
  width: number;
  height: number;
  /** Colours "#rrggbb" or "#rrggbbaa"; colour 1 is the first (0 is clear). */
  palette: string[];
  frames: PaintFrame[];
  clips?: PaintClip[];
  /** Where the feet are (the point that stands on the ground). */
  feet?: Pt2;
}

const fail = (m: string): never => {
  throw new DrawProblem(m);
};

const hex = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

/** Paint strokes onto a cel (palette numbers), as the studio's tools would. */
export function paintStrokes(cel: Cel, w: number, h: number, strokes: readonly Stroke[], colours: number, where = ''): void {
  const canvas = { w, h };
  const sym = { x: false, y: false };
  const put = (pts: readonly { x: number; y: number }[], v: number) => {
    for (const p of pts) if (p.x >= 0 && p.y >= 0 && p.x < w && p.y < h) cel[p.y * w + p.x] = v;
  };
  const pt = ([x, y]: Pt2) => ({ x: Math.round(x), y: Math.round(y) });
  strokes.forEach((s, i) => {
    const at = `${where}stroke ${i + 1} (${s.tool})`;
    const color = s.tool === 'erase' ? 0 : s.color;
    if (s.tool !== 'erase' && (!Number.isInteger(color) || color < 1 || color > colours)) fail(`${at}: colour ${String(color)} is not in the palette (1 to ${colours}).`);
    const size = Math.max(1, Math.min(16, Math.round((s as { size?: number }).size ?? 1)));
    switch (s.tool) {
      case 'pencil':
        for (const p of s.points ?? []) put(shapePixels('pencil', pt(p), pt(p), { size, filled: true, sym, canvas }), color);
        break;
      case 'line':
        put(shapePixels('line', pt(s.from), pt(s.to), { size, filled: true, sym, canvas }), color);
        break;
      case 'rect':
      case 'ellipse':
        put(shapePixels(s.tool, pt(s.from), pt(s.to), { size: Math.max(1, Math.round(s.outline ?? 1)), filled: s.outline === undefined, sym, canvas }), color);
        break;
      case 'fill':
        put(floodPoints(cel, canvas, pt(s.at)), color);
        break;
      case 'erase':
        if (s.from && s.to) put(shapePixels('line', pt(s.from), pt(s.to), { size, filled: true, sym, canvas }), 0);
        for (const p of s.points ?? []) put(shapePixels('pencil', pt(p), pt(p), { size, filled: true, sym, canvas }), 0);
        break;
      default:
        fail(`${at}: unknown tool. Use pencil, line, rect, ellipse, fill or erase.`);
    }
  });
}

/** Move areas of a cel (what is left behind is cleared; a moved part lands over what is there). */
export function moveAreas(cel: Cel, w: number, h: number, moves: readonly Move[]): Cel {
  let cur = cel;
  for (const m of moves) {
    const [x0, y0, x1, y1] = m.area.map((v) => Math.round(v)) as [number, number, number, number];
    const next = cur.slice();
    const lifted: [number, number, number][] = [];
    for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) {
      for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x++) {
        const v = cur[y * w + x]!;
        next[y * w + x] = 0;
        if (v) lifted.push([x + Math.round(m.dx), y + Math.round(m.dy), v]);
      }
    }
    for (const [x, y, v] of lifted) if (x >= 0 && y >= 0 && x < w && y < h) next[y * w + x] = v;
    cur = next;
  }
  return cur;
}

export function flipCel(cel: Cel, w: number, h: number): Cel {
  const out = newCel(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + (w - 1 - x)] = cel[y * w + x]!;
  return out;
}

/** Frames as cels: each painted on a blank frame or a (moved, flipped) copy of an earlier one. */
export function paintFrames(w: number, h: number, frames: readonly PaintFrame[], colours: number, start: readonly Cel[] = []): Cel[] {
  const out: Cel[] = [...start];
  frames.forEach((f, i) => {
    const n = out.length + 1;
    let cel: Cel;
    if (f.from !== undefined) {
      const src = out[f.from - 1];
      if (!src) fail(`Frame ${n} copies frame ${f.from}, which does not exist yet (frames count from 1).`);
      cel = src!.slice();
      if (f.flip) cel = flipCel(cel, w, h);
      if (f.moves?.length) cel = moveAreas(cel, w, h, f.moves);
    } else cel = newCel(w, h);
    paintStrokes(cel, w, h, f.strokes ?? [], colours, `Frame ${n}, `);
    out.push(cel);
    void i;
  });
  return out;
}

const DIRS = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'] as const;

/** Clips with frame numbers from 1 turned into the sprite's (from 0), checked against the frames there are. */
export function clipsOf(clips: readonly PaintClip[], count: number): ClipData[] {
  return clips.map((c) => {
    if (!c.name?.trim()) fail('Every clip needs a name (idle, walk, attack...).');
    const list = (xs: number[] | undefined, where: string): number[] =>
      (xs ?? []).map((f) => {
        if (!Number.isInteger(f) || f < 1 || f > count) fail(`Clip "${c.name}"${where} uses frame ${f}; there are ${count} frames (counting from 1).`);
        return f - 1;
      });
    const dirs: ClipData['dirs'] = {};
    for (const d of DIRS) if (c.dirs?.[d]) dirs[d] = list(c.dirs[d], ` (${d})`);
    return { name: c.name.trim(), loop: c.loop ?? true, mirror: c.mirror ?? false, all: list(c.frames, ''), dirs, events: [] };
  });
}

/** A new sprite from a painting. */
export function paintSprite(spec: PaintSpec): SpriteData {
  const { width: w, height: h } = spec;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 256 || h > 256) fail('The size must be whole numbers from 1 to 256.');
  if (!spec.palette?.length || spec.palette.length > 255) fail('Give a palette of 1 to 255 colours ("#rrggbb").');
  spec.palette.forEach((c, i) => {
    if (!hex.test(c)) fail(`Palette colour ${i + 1} ("${c}") is not "#rrggbb" or "#rrggbbaa".`);
  });
  if (!spec.frames?.length || spec.frames.length > 64) fail('Give 1 to 64 frames.');
  const cels = paintFrames(w, h, spec.frames, spec.palette.length);
  const s = newSprite(spec.name, w, h);
  s.palette = ['#00000000', ...spec.palette.map((c) => (c.length === 7 ? `${c}ff` : c).toLowerCase())];
  s.frames = cels.map((cel, i) => ({ duration: Math.max(20, Math.min(5000, Math.round(spec.frames[i]!.ms ?? 120))), cels: { l1: encodeRle(cel) }, boxes: [] }));
  s.clips = clipsOf(spec.clips ?? [], cels.length);
  if (spec.feet) s.origin = { x: Math.round(spec.feet[0]), y: Math.round(spec.feet[1]) };
  return s;
}

/**
 * More frames and clips for a sprite there is: frames painted on copies of its own (moved, flipped, touched up) or blank,
 * added after the ones it has; clips set (a clip of the same name is replaced). One layer is painted: the first, or `layer`.
 */
export function animateSprite(sprite: SpriteData, add: { frames?: PaintFrame[]; clips?: PaintClip[]; layer?: string; palette?: string[] }): SpriteData {
  const s: SpriteData = structuredClone(sprite);
  const layer = add.layer ?? s.layers[0]?.id;
  if (!layer || !s.layers.some((l) => l.id === layer)) fail(`The sprite has no layer "${String(add.layer)}". Its layers: ${s.layers.map((l) => l.id).join(', ')}.`);
  for (const c of add.palette ?? []) {
    if (!hex.test(c)) fail(`"${c}" is not "#rrggbb".`);
    s.palette.push(c.length === 7 ? `${c}ff` : c);
  }
  if (s.palette.length > 256) fail('The palette would have more than 255 colours.');
  const have = s.frames.map((_, i) => celFor(s, i, layer!));
  const frames = add.frames ?? [];
  if (have.length + frames.length > 128) fail('A sprite can have at most 128 frames.');
  const cels = paintFrames(s.width, s.height, frames, s.palette.length - 1, have);
  frames.forEach((f, i) => {
    const idx = have.length + i;
    const src = f.from !== undefined ? s.frames[f.from - 1] : undefined;
    // other layers come along from the copied frame (moved the same way only on the painted layer)
    const others = src ? Object.fromEntries(Object.entries(src.cels).filter(([id]) => id !== layer)) : {};
    s.frames.push({ duration: Math.max(20, Math.min(5000, Math.round(f.ms ?? src?.duration ?? 120))), cels: { ...others, [layer!]: encodeRle(cels[idx]!) }, boxes: [] });
  });
  const clips = clipsOf(add.clips ?? [], s.frames.length);
  for (const c of clips) {
    const at = s.clips.findIndex((x) => x.name === c.name);
    if (at >= 0) s.clips[at] = c;
    else s.clips.push(c);
  }
  return s;
}
