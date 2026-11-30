import { stringifySprite, type SpriteData } from '@tilewright/runtime';
import { DrawProblem } from './drawing';
import { paintSprite, type PaintSpec } from './painting';

/**
 * Art scripts: a sprite kept as the strokes that paint it (the studio's own tools, the same as paint_sprite), in a file of
 * the project (`art/<name>.art.json`), so the art can be rebuilt, changed a stroke at a time, checked against what is in
 * the project, and dyed: one shape painted once, many coloured versions of it ("variants": a sword in iron, in silver, in
 * moon-glass). Claude writes them (write_art_script); a person can too, by hand or by script. Building one gives
 * ordinary sprites; nothing at run time knows a script was there. Pure: text in, sprites out.
 */

export const ART_DIR = 'art';
export const ART_EXT = '.art.json';

export interface ArtScript extends PaintSpec {
  /** Coloured versions: a sprite name for each, and the palette colours it changes (colour number, from 1, to "#rrggbb"). */
  variants?: Record<string, Record<string, string>>;
}

const hex = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

/** The sprites an art script paints: its own, and one for each variant. */
export function buildArtScript(script: ArtScript): SpriteData[] {
  if (!script || typeof script !== 'object') throw new DrawProblem('An art script is an object with name, width, height, palette and frames.');
  const base = paintSprite(script);
  const out = [base];
  for (const [name, colours] of Object.entries(script.variants ?? {})) {
    if (!name.trim() || name === script.name) throw new DrawProblem(`A variant needs a name of its own (not "${name}").`);
    const palette = [...base.palette];
    for (const [k, c] of Object.entries(colours ?? {})) {
      const i = Number(k);
      if (!Number.isInteger(i) || i < 1 || i >= palette.length) throw new DrawProblem(`Variant "${name}": colour ${k} is not one of the ${palette.length - 1} colours of the palette.`);
      if (!hex.test(c)) throw new DrawProblem(`Variant "${name}": "${c}" is not a colour like #rrggbb.`);
      palette[i] = c.length === 7 ? `${c}ff`.toLowerCase() : c.toLowerCase();
    }
    out.push({ ...structuredClone(base), name: name.trim(), palette });
  }
  return out;
}

/** Read an art script's text (its problems in plain words when it is not one). */
export function parseArtScript(text: string, file = 'the script'): ArtScript {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new DrawProblem(`${file} is not JSON: ${(e as Error).message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DrawProblem(`${file} is not an art script.`);
  return data as ArtScript;
}

/** What building the scripts would change: sprites new, changed or the same as the ones in the project. */
export function compareBuilt(built: readonly SpriteData[], existing: (name: string) => string | null): { made: string[]; changed: string[]; same: string[] } {
  const r = { made: [] as string[], changed: [] as string[], same: [] as string[] };
  for (const s of built) {
    const now = existing(s.name);
    if (now === null) r.made.push(s.name);
    else if (sameSprite(now, stringifySprite(s))) r.same.push(s.name);
    else r.changed.push(s.name);
  }
  return r;
}

/** Two sprite files the same (their pictures, palette, clips and feet; not when they were saved). */
function sameSprite(a: string, b: string): boolean {
  const strip = (t: string) => {
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      delete o.modified;
      delete o.created;
      return JSON.stringify(o);
    } catch {
      return t;
    }
  };
  return strip(a) === strip(b);
}
