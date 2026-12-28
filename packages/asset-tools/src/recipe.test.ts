import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHARACTER_FIELDS, CHARACTER_STYLES, changeRecipe, nextVersion, readRecipe, recipeFile, setValue, type Recipe } from './recipe';
import { assetToolSpec } from './specs';

const recipe: Recipe = { tool: 'make_humanoid', input: { name: 'ada', proportions: { headSize: 1.1 } }, fields: CHARACTER_FIELDS };
const py = (file: string): string => fs.readFileSync(new URL(`../py/${file}`, import.meta.url), 'utf8');

describe('model recipes', () => {
  it('change values by dotted key without touching the original', () => {
    const next = changeRecipe(recipe, { 'proportions.headSize': 1.4, 'outfit.top': '#aa2222', 'hair.style': 'bob' });
    expect(next).toMatchObject({ name: 'ada', proportions: { headSize: 1.4 }, outfit: { top: '#aa2222' }, hair: { style: 'bob' } });
    expect(recipe.input).toEqual({ name: 'ada', proportions: { headSize: 1.1 } });
  });

  it('refuse unknown keys, wrong types and values out of range', () => {
    expect(() => changeRecipe(recipe, { 'proportions.wings': 2 })).toThrow(/no setting/);
    expect(() => changeRecipe(recipe, { 'proportions.headSize': 9 })).toThrow(/from 0.7 to 2.2/);
    expect(() => changeRecipe(recipe, { 'outfit.top': 'red' })).toThrow(/colour/);
    expect(() => changeRecipe(recipe, { style: 'voxel' })).toThrow(/one of/);
    expect(() => setValue({}, '__proto__.polluted', true)).toThrow();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('name each new version and find the sidecar', () => {
    expect(nextVersion('ada', () => false)).toBe('ada-v2');
    expect(nextVersion('ada-v2', (n) => n === 'ada-v3')).toBe('ada-v4');
    expect(recipeFile('assets/models/ada.glb')).toBe('assets/models/ada.recipe.json');
    expect(() => readRecipe('{"tool":1}')).toThrow(/recipe/);
  });

  it('keep the style list in step with the styles the recipe has', () => {
    const looks = [...py('character/looks.py').matchAll(/^ {4}"(\w+)": \{$/gm)].map((m) => m[1]);
    expect(looks).toEqual([...CHARACTER_STYLES]);
  });

  it('give every style only settings the tool itself would accept', () => {
    const ask = ['import json, sys', "sys.path.insert(0, 'character')", 'import looks', 'print(json.dumps(looks.LOOKS))'].join('; ');
    const python = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', ask], { cwd: fileURLToPath(new URL('../py', import.meta.url)), encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    if (python.error) return; // no Python on this machine: the test with a real Blender builds them all
    const looks = JSON.parse(python.stdout) as Record<string, Record<string, unknown>>;
    const table = JSON.parse(py('face/measured/settings.json')) as { styles: object };
    for (const [style, { what, ...settings }] of Object.entries(looks)) {
      expect(what, style).toBeTruthy();
      expect(Object.keys(table.styles), style).toContain(style);
      const checked = assetToolSpec('make_humanoid')!.schema.safeParse({ name: 'x', style, ...settings });
      expect(checked.error?.issues, style).toBeUndefined();
    }
  });

  it('give the tool a typed input made from the same list, with the head recipe\'s own settings', () => {
    const schema = assetToolSpec('make_humanoid')!.schema;
    expect(schema.safeParse({ name: 'ada', style: 'goblin', face: { eyeScale: 1.2 }, skin: { tone: '#88aa55' } }).success).toBe(true);
    expect(schema.safeParse({ name: 'ada', face: { eyeScale: 9 } }).success).toBe(false);
    expect(schema.safeParse({ name: 'ada', face: { nothing: 1 } }).success).toBe(false);
    const table = JSON.parse(py('face/measured/settings.json')) as { face: object; skin: object };
    const keys = CHARACTER_FIELDS.map((f) => f.key);
    for (const name of Object.keys(table.face)) expect(keys).toContain(`face.${name}`);
    for (const name of Object.keys(table.skin)) expect(keys).toContain(`skin.${name}`);
  });
});
