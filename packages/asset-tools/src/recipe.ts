import { z } from 'zod';
import heads from '../py/character/heads.json';
import table from '../py/face/measured/settings.json';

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
export const CHARACTER_STYLES = ['realistic', 'stylised', 'cartoon', 'goblin', 'lowpoly'] as const;
export const FACE_STYLES = [...Object.keys(table.styles), ...Object.keys(heads)];
export const HAIR_STYLES = ['short', 'crop', 'swept', 'curly', 'bob', 'bald'] as const;

const num = (key: string, label: string, group: string, min: number, max: number, step = 0.01): RecipeField => ({ key, label, group, type: 'number', min, max, step });
const colour = (key: string, label: string, group: string): RecipeField => ({ key, label, group, type: 'color' });

interface FaceSetting {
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

/** Every setting of the character recipe. The tool's typed input and the editor's controls both come from this list. */
export const CHARACTER_FIELDS: RecipeField[] = [
  { key: 'style', label: 'Art style', group: 'Style', type: 'choice', options: [...CHARACTER_STYLES] },
  { key: 'faceStyle', label: 'Head from style', group: 'Style', type: 'choice', options: [...FACE_STYLES] },
  num('seed', 'Variation', 'Style', 1, 9999, 1),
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
  { key: 'hair.style', label: 'Hair style', group: 'Hair', type: 'choice', options: [...HAIR_STYLES] },
  colour('hair.color', 'Hair colour', 'Hair'),
  num('hair.length', 'Length', 'Hair', 0.5, 1.8),
  num('hair.volume', 'Volume', 'Hair', 0.4, 1.8),
  num('hair.recede', 'Receding', 'Hair', 0, 1),
  colour('outfit.top', 'Top', 'Outfit'),
  colour('outfit.under', 'Under layer', 'Outfit'),
  colour('outfit.trousers', 'Trousers', 'Outfit'),
  colour('outfit.boots', 'Boots', 'Outfit'),
  colour('outfit.belt', 'Belt', 'Outfit'),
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
