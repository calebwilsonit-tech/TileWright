import { z } from 'zod';
import sliders from '../py/face/drawn/adjust.json' with { type: 'json' };
import table from '../py/face/measured/settings.json' with { type: 'json' };

/**
 * Recipes: how a generated model was made, kept beside it so it can be changed and made again. No Node here: the editor's
 * window imports this file.
 *
 * A model `name.glb` with a recipe has `name.recipe.json` next to it, holding the tool that made it, that tool's input and the
 * fields a person may change. The editing tools and the editor's panel know nothing about characters or cars: they change
 * values in the input by their dotted keys and run the same tool again. Any tool that writes this file is editable.
 */

export interface RecipeField {
  /** Where the value sits in the tool's input, like "proportions.headSize". */
  key: string;
  label: string;
  group: string;
  type: 'number' | 'color' | 'choice' | 'boolean';
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  /** What the model has now, when the input does not say (a style's default, say). */
  default?: number | string | boolean;
}

export interface Recipe {
  tool: string;
  input: Record<string, unknown>;
  fields: RecipeField[];
}

export const recipeFile = (model: string): string => model.replace(/\.(glb|gltf)$/i, '.recipe.json');

export function readRecipe(text: string): Recipe {
  const data = JSON.parse(text) as Partial<Recipe>;
  if (typeof data.tool !== 'string' || typeof data.input !== 'object' || !data.input || !Array.isArray(data.fields)) throw new Error('This is not a model recipe file.');
  return data as Recipe;
}

export function getValue(input: Record<string, unknown>, key: string): unknown {
  return key.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), input);
}

/** A copy of `input` with `value` at `key`. */
export function setValue(input: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const [head, ...rest] = key.split('.') as [string, ...string[]];
  if (head === '__proto__' || head === 'constructor' || head === 'prototype') throw new Error(`"${key}" cannot be set.`);
  if (rest.length === 0) return { ...input, [head]: value };
  const child = input[head];
  return { ...input, [head]: setValue(child && typeof child === 'object' ? (child as Record<string, unknown>) : {}, rest.join('.'), value) };
}

/** The recipe's input with these changes, each checked against the field it names. */
export function changeRecipe(recipe: Recipe, changes: Record<string, unknown>): Record<string, unknown> {
  let input = recipe.input;
  for (const [key, value] of Object.entries(changes)) {
    const field = recipe.fields.find((f) => f.key === key);
    if (!field) throw new Error(`This model has no setting "${key}". Its settings are: ${recipe.fields.map((f) => f.key).join(', ')}.`);
    const bad = (why: string): never => {
      throw new Error(`"${key}" ${why}`);
    };
    if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) bad('takes a number.');
      if ((value as number) < (field.min ?? -Infinity) || (value as number) > (field.max ?? Infinity)) bad(`must be from ${field.min} to ${field.max}.`);
    } else if (field.type === 'color') {
      if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) bad('takes a colour like "#aa3322".');
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') bad('takes true or false.');
    } else if (!field.options?.includes(value as string)) bad(`must be one of: ${field.options?.join(', ')}.`);
    input = setValue(input, key, value);
  }
  return input;
}

/** The name for the next version of a model: "ada" to "ada-v2", "ada-v2" to "ada-v3". */
export function nextVersion(name: string, taken: (name: string) => boolean): string {
  const match = /^(.*)-v(\d+)$/.exec(name);
  const stem = (match?.[1] ?? name).slice(0, 54);
  for (let n = match ? Number(match[2]) + 1 : 2; ; n++) if (!taken(`${stem}-v${n}`)) return `${stem}-v${n}`;
}

// --- the character recipe -----------------------------------------------------------------------------------------------

/** The styles py/character/looks.py knows (a test keeps the two in step). */
export const CHARACTER_STYLES = ['realistic', 'elf', 'orc', 'goblin', 'alien'] as const;
export const FACE_STYLES = Object.keys(table.styles);
export const HAIR_STYLES = ['crop', 'short', 'swept', 'curly', 'bob', 'bald'] as const;

const num = (key: string, label: string, group: string, min: number, max: number, step = 0.01): RecipeField => ({ key, label, group, type: 'number', min, max, step });
const colour = (key: string, label: string, group: string): RecipeField => ({ key, label, group, type: 'color' });
const choice = (key: string, label: string, group: string, options: readonly string[]): RecipeField => ({ key, label, group, type: 'choice', options: [...options] });

interface FaceSetting {
  default?: number | string;
  label: string;
  group: string;
  min?: number;
  max?: number;
  step?: number;
  colour?: boolean;
}

/** The head recipe's own list of settings (py/face/measured/settings.json), so a setting added there shows up in the tool and the panel. */
const headFields = (part: 'face' | 'skin'): RecipeField[] =>
  Object.entries(table[part] as Record<string, FaceSetting>).map(([name, s]) =>
    s.colour ? colour(`${part}.${name}`, s.label, s.group) : num(`${part}.${name}`, s.label, s.group, s.min!, s.max!, s.step),
  );

/** What can be changed on a head from make_face. `kind`: the head it starts from, whose own values the controls then show. */
export function faceFields(kind = 'realistic'): RecipeField[] {
  const own = (table.styles as Record<string, { face: Record<string, unknown>; skin: Record<string, unknown> }>)[kind];
  return [
    { ...choice('kind', 'Kind of head', 'Kind', FACE_STYLES), default: kind },
    { ...num('seed', 'Variation', 'Kind', 1, 9999, 1), default: 1 },
    ...(['face', 'skin'] as const).flatMap((part) =>
      headFields(part).map((f) => {
        const name = f.key.slice(part.length + 1);
        return { ...f, default: (own?.[part][name] ?? (table[part] as Record<string, FaceSetting>)[name]!.default) as number | string };
      }),
    ),
  ];
}

const MOTION: [string, string, number, number, number][] = [
  ['bounce', 'Bounce', 0, 3, 1],
  ['swing', 'Arm swing', 0, 2.5, 1],
  ['sway', 'Sway', 0, 3, 1],
  ['stoop', 'Stoop (degrees)', -10, 45, 0],
  ['tempo', 'Tempo', 0.4, 2, 1],
];

/** What can be changed on a character from make_character: the sliders every one has, its own colours, how it moves, and the style it is in. */
export function sheetFields(input: Record<string, unknown>, styles: string[]): RecipeField[] {
  const sheet = (input.sheet ?? {}) as { style?: unknown; palette?: Record<string, unknown>; body?: { motion?: Record<string, number> } };
  const style = input.style ?? sheet.style;
  const words = (name: string): string => name.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).replace(/ [A-Z]/g, (c) => c.toLowerCase());
  return [
    ...(typeof style === 'string' && styles.includes(style) ? [{ ...choice('style', 'Drawn in the style', 'Style', styles), default: style }] : []),
    ...Object.entries(sheet.palette ?? {})
      .filter(([name, value]) => /^[\w-]+$/.test(name) && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value))
      .map(([name]) => colour(`sheet.palette.${name}`, words(name), 'Colours')),
    ...Object.entries(sliders as Record<string, FaceSetting>).map(([name, s]) => ({ ...num(`adjust.${name}`, s.label, s.group, s.min!, s.max!, s.step), default: s.default })),
    ...(sheet.body ? MOTION.map(([name, label, low, high, standard]) => ({ ...num(`sheet.body.motion.${name}`, label, 'Movement', low, high, name === 'stoop' ? 1 : 0.01), default: standard })) : []),
  ];
}

/** Every setting of the character recipe. The tool's typed input and the editor's controls both come from this list. */
export const CHARACTER_FIELDS: RecipeField[] = [
  choice('style', 'Who it is', 'Kind', CHARACTER_STYLES),
  choice('faceStyle', 'Whose head', 'Kind', FACE_STYLES),
  num('seed', 'Variation', 'Kind', 1, 9999, 1),
  num('proportions.height', 'Height (mm)', 'Proportions', 600, 2600, 10),
  num('proportions.headSize', 'Head size', 'Proportions', 0.7, 2.2),
  num('proportions.neckLength', 'Neck length', 'Proportions', 0.4, 1.6),
  num('proportions.neckGirth', 'Neck thickness', 'Proportions', 0.6, 1.6),
  num('proportions.torsoLength', 'Torso length', 'Proportions', 0.6, 1.4),
  num('proportions.legLength', 'Leg length', 'Proportions', 0.45, 1.4),
  num('proportions.armLength', 'Arm length', 'Proportions', 0.55, 1.4),
  num('proportions.shoulderWidth', 'Shoulder width', 'Proportions', 0.7, 1.45),
  num('proportions.hipWidth', 'Hip width', 'Proportions', 0.7, 1.45),
  num('proportions.handSize', 'Hand size', 'Proportions', 0.7, 1.8),
  num('proportions.footSize', 'Foot size', 'Proportions', 0.7, 1.8),
  num('proportions.girth', 'Body thickness', 'Proportions', 0.75, 1.45),
  num('physique.muscle', 'Muscles', 'Build', 0, 2),
  num('physique.belly', 'Belly', 'Build', 0, 1.2),
  num('physique.chest', 'Chest', 'Build', 0.8, 1.3),
  num('physique.waist', 'Waist', 'Build', 0.75, 1.3),
  num('physique.seat', 'Seat', 'Build', 0.8, 1.25),
  num('physique.knots', 'Knotted joints', 'Build', 0, 1.5),
  num('physique.toes', 'Toes', 'Build', 2, 6, 1),
  choice('hair.style', 'Hair style', 'Hair', HAIR_STYLES),
  colour('hair.color', 'Hair colour', 'Hair'),
  num('hair.length', 'Length', 'Hair', 0.5, 1.8),
  num('hair.volume', 'Volume', 'Hair', 0.4, 1.8),
  choice('outfit.wear', 'Clothes', 'Outfit', ['jacket', 'tunic', 'suit']),
  choice('outfit.feet', 'Feet', 'Outfit', ['laced', 'soft', 'bare']),
  choice('outfit.cuffs', 'Round the wrists', 'Outfit', ['none', 'leather', 'wraps']),
  choice('outfit.fabric', 'Tunic made of', 'Outfit', ['cloth', 'leather']),
  colour('outfit.top', 'Top', 'Outfit'),
  colour('outfit.under', 'Shirt or scarf', 'Outfit'),
  colour('outfit.trousers', 'Trousers', 'Outfit'),
  colour('outfit.boots', 'Boots and cuffs', 'Outfit'),
  colour('outfit.belt', 'Belt', 'Outfit'),
  num('outfit.sleeves', 'Sleeve length', 'Outfit', 0, 1),
  num('outfit.hem', 'Tunic length', 'Outfit', 0.1, 1),
  num('outfit.flare', 'Tunic width', 'Outfit', 0.3, 2),
  num('outfit.legs', 'Trouser length', 'Outfit', 0.35, 1),
  num('outfit.loose', 'Loose trousers', 'Outfit', 0, 1.5),
  num('outfit.bootTop', 'Boot height', 'Outfit', 0.25, 0.85),
  num('outfit.beltWidth', 'Belt width (mm)', 'Outfit', 20, 90, 1),
  num('outfit.ragged', 'Torn hems (mm)', 'Outfit', 0, 45, 1),
  num('outfit.worn', 'Wear and dirt', 'Outfit', 0, 1),
  num('motion.bounce', 'Bounce', 'Movement', 0, 3),
  num('motion.swing', 'Arm swing', 'Movement', 0, 2.5),
  num('motion.sway', 'Sway', 'Movement', 0, 3),
  num('motion.stoop', 'Stoop (degrees)', 'Movement', -10, 45, 1),
  num('motion.tempo', 'Tempo', 'Movement', 0.4, 2),
  ...headFields('face'),
  ...headFields('skin'),
  num('textureSize', 'Texture size', 'Detail', 256, 2048, 256),
];

/** The settings as a typed, nested object: what the make_humanoid tool accepts. */
export function characterShape(): Record<string, z.ZodType> {
  const value = (f: RecipeField): z.ZodType => {
    if (f.type === 'color') return z.string().regex(/^#[0-9a-fA-F]{6}$/).optional();
    if (f.type === 'boolean') return z.boolean().optional();
    if (f.type === 'choice') return z.enum(f.options as [string, ...string[]]).optional();
    return z.number().min(f.min ?? -Infinity).max(f.max ?? Infinity).optional().describe(f.label);
  };
  const top: Record<string, z.ZodType> = {};
  const groups: Record<string, Record<string, z.ZodType>> = {};
  for (const field of CHARACTER_FIELDS) {
    const [head, leaf] = field.key.split('.') as [string, string?];
    if (leaf === undefined) top[head] = value(field);
    else (groups[head] ??= {})[leaf] = value(field);
  }
  for (const [name, shape] of Object.entries(groups)) top[name] = z.strictObject(shape).optional();
  return top;
}
