import type { AssetFs } from '../studio/assets';
import { joinPath } from './api';

export const FONT_DIR = 'assets/fonts';
const added = new Map<string, FontFace>();

/**
 * The project's own fonts: every file in assets/fonts (woff2, woff, ttf, otf) can be used in the interface by its file name without the
 * ending ("Caveat.woff2" is "Caveat"). A name that ends in -Bold is the bold of that font, and one that ends in -Variable has every weight. Fonts of the project that was open before are taken away. Returns what could not be read.
 */
export async function loadProjectFonts(fs: Pick<AssetFs, 'list' | 'readBinary'>, dir: string): Promise<string[]> {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return [];
  for (const f of added.values()) document.fonts.delete(f);
  added.clear();
  const problems: string[] = [];
  const files = await fs.list(joinPath(dir, ...FONT_DIR.split('/'))).catch(() => []);
  for (const f of files) {
    const m = /^([A-Za-z0-9][A-Za-z0-9 _-]*)\.(woff2?|ttf|otf)$/i.exec(f.name);
    if (f.dir || !m) continue;
    try {
      const bytes = await fs.readBinary(joinPath(dir, ...FONT_DIR.split('/'), f.name));
      const [, family, kind] = /^(.*?)(?:-(Bold|Variable|Regular))?$/i.exec(m[1]!)!;
      const weight = { bold: '700', variable: '100 900' }[(kind ?? '').toLowerCase()] ?? '400';
      const face = new FontFace(family!, new Uint8Array(bytes).buffer, { weight });
      await face.load();
      document.fonts.add(face);
      added.set(m[1]!, face);
    } catch {
      problems.push(`The font "${f.name}" could not be read.`);
    }
  }
  return problems;
}
