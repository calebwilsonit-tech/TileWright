import { z } from 'zod';

/** Project-level style guide stored at `style-guide.json` in the project root (not shipped in game exports). */
export const STYLE_GUIDE_FILE = 'style-guide.json';

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const HEX_ERROR = 'Use a hex colour like "#d9a05b".';
const shortText = () => z.string().trim().max(400);
const longText = () => z.string().trim().max(1500);
const hexColor = () => z.string().trim().regex(HEX_COLOR_RE, HEX_ERROR);

export const StyleGuideOverviewSchema = z.object({
  title: shortText().optional(),
  genre: shortText().optional(),
  mood: shortText().optional(),
  artDirection: longText().optional(),
  referenceKeywords: z.array(z.string().trim().min(1).max(60)).max(24).optional(),
  avoid: z.array(z.string().trim().min(1).max(120)).max(24).optional(),
}).strict();

export const StyleGuidePaletteSchema = z.object({
  primary: hexColor().optional(),
  secondary: hexColor().optional(),
  accent: hexColor().optional(),
  background: hexColor().optional(),
  surface: hexColor().optional(),
  text: hexColor().optional(),
  danger: hexColor().optional(),
  notes: longText().optional(),
}).strict();

export const StyleGuideModelsSchema = z.object({
  style: z.enum(['realistic', 'stylized', 'low-poly', 'pixel', 'hand-painted', 'custom']).optional(),
  scaleConvention: shortText().optional(),
  materialRules: longText().optional(),
  polyBudget: shortText().optional(),
  lightingNotes: longText().optional(),
  animationNotes: longText().optional(),
}).strict();

export const StyleGuideUiSchema = z.object({
  theme: z.enum(['dark', 'light', 'custom']).optional(),
  fontFamily: shortText().optional(),
  cornerRadius: shortText().optional(),
  borderStyle: shortText().optional(),
  hudStyle: longText().optional(),
  layoutNotes: longText().optional(),
}).strict();

export const StyleGuideAudioSchema = z.object({
  musicMood: shortText().optional(),
  tempoBpm: z.number().int().min(30).max(260).optional(),
  instrumentation: shortText().optional(),
  sfxStyle: longText().optional(),
  mixingNotes: longText().optional(),
  silenceRules: shortText().optional(),
}).strict();

export const StyleGuideSchema = z.object({
  version: z.literal(1).default(1),
  overview: StyleGuideOverviewSchema.optional(),
  palette: StyleGuidePaletteSchema.optional(),
  models: StyleGuideModelsSchema.optional(),
  ui: StyleGuideUiSchema.optional(),
  audio: StyleGuideAudioSchema.optional(),
  rules: z.array(z.string().trim().min(1).max(300)).max(40).optional(),
}).strict();

export type StyleGuide = z.infer<typeof StyleGuideSchema>;
export type StyleGuidePatch = Omit<StyleGuide, 'version'>;

export function defaultStyleGuide(): StyleGuide {
  return { version: 1 };
}

export function parseStyleGuide(raw: unknown): { ok: true; value: StyleGuide } | { ok: false; error: string } {
  const res = StyleGuideSchema.safeParse(raw);
  if (res.success) return { ok: true, value: res.data };
  const issue = res.error.issues[0];
  const at = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  return { ok: false, error: `${at}${issue?.message ?? 'Invalid style guide.'}` };
}

function cloneSection<T extends Record<string, unknown>>(sec: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sec)) {
    if (v !== undefined) out[k] = Array.isArray(v) ? [...v] : v;
  }
  return out as T;
}

function mergeSection<T extends Record<string, unknown>>(base: T | undefined, patch: T | undefined): T | undefined {
  if (!patch) return base ? cloneSection(base) : undefined;
  const out: Record<string, unknown> = base ? cloneSection(base) : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (typeof v === 'string' && v.trim() === '') {
      delete out[k];
    } else {
      out[k] = Array.isArray(v) ? [...v] : v;
    }
  }
  return Object.keys(out).length > 0 ? (out as T) : undefined;
}

/** Merge a partial style-guide update into an existing guide (section-by-section, keeping unspecified fields). */
export function mergeStyleGuide(base: StyleGuide, patch: StyleGuidePatch): StyleGuide {
  const next: StyleGuide = { version: 1 };
  const overview = mergeSection(base.overview, patch.overview);
  if (overview) next.overview = overview;
  const palette = mergeSection(base.palette, patch.palette);
  if (palette) next.palette = palette;
  const models = mergeSection(base.models, patch.models);
  if (models) next.models = models;
  const ui = mergeSection(base.ui, patch.ui);
  if (ui) next.ui = ui;
  const audio = mergeSection(base.audio, patch.audio);
  if (audio) next.audio = audio;
  const rules = patch.rules !== undefined ? [...patch.rules] : base.rules ? [...base.rules] : undefined;
  if (rules && rules.length > 0) next.rules = rules;
  return next;
}

/** Render a concise plain-text summary of a project style guide for AI tools and UI previews. */
export function formatStyleGuide(guide: StyleGuide): string {
  const lines: string[] = [];
  const pushSection = (title: string, entries: [string, unknown][]): void => {
    const present = entries.filter(([, v]) => {
      if (v === undefined) return false;
      if (typeof v === 'string') return v.trim().length > 0;
      if (Array.isArray(v)) return v.length > 0;
      return true;
    });
    if (present.length === 0) return;
    lines.push(`## ${title}`);
    for (const [label, val] of present) {
      lines.push(`- ${label}: ${Array.isArray(val) ? val.join(', ') : String(val).trim()}`);
    }
  };

  if (guide.overview) {
    pushSection('Overview', [
      ['Title', guide.overview.title],
      ['Genre', guide.overview.genre],
      ['Mood', guide.overview.mood],
      ['Art direction', guide.overview.artDirection],
      ['Keywords', guide.overview.referenceKeywords],
      ['Avoid', guide.overview.avoid],
    ]);
  }
  if (guide.palette) {
    pushSection('Palette', [
      ['Primary', guide.palette.primary],
      ['Secondary', guide.palette.secondary],
      ['Accent', guide.palette.accent],
      ['Background', guide.palette.background],
      ['Surface', guide.palette.surface],
      ['Text', guide.palette.text],
      ['Danger', guide.palette.danger],
      ['Notes', guide.palette.notes],
    ]);
  }
  if (guide.models) {
    pushSection('Models & 3D/2D Art', [
      ['Style', guide.models.style],
      ['Scale', guide.models.scaleConvention],
      ['Materials', guide.models.materialRules],
      ['Poly budget', guide.models.polyBudget],
      ['Lighting', guide.models.lightingNotes],
      ['Animation', guide.models.animationNotes],
    ]);
  }
  if (guide.ui) {
    pushSection('UI', [
      ['Theme', guide.ui.theme],
      ['Font', guide.ui.fontFamily],
      ['Corners', guide.ui.cornerRadius],
      ['Borders', guide.ui.borderStyle],
      ['HUD', guide.ui.hudStyle],
      ['Layout', guide.ui.layoutNotes],
    ]);
  }
  if (guide.audio) {
    pushSection('Audio', [
      ['Music mood', guide.audio.musicMood],
      ['Tempo (BPM)', guide.audio.tempoBpm],
      ['Instrumentation', guide.audio.instrumentation],
      ['SFX style', guide.audio.sfxStyle],
      ['Mixing', guide.audio.mixingNotes],
      ['Silence rules', guide.audio.silenceRules],
    ]);
  }
  if (guide.rules && guide.rules.length > 0) {
    lines.push('## Rules');
    for (const r of guide.rules) lines.push(`- ${r}`);
  }
  return lines.length > 0 ? lines.join('\n') : '(Style guide is empty.)';
}
