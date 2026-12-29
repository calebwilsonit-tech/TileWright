import { expect, it } from 'vitest';
import { baseBodyProblem, readBaseBody } from './base-body';
import cases from './base-body.cases.json' with { type: 'json' };

const ask = (prompt?: string, more: object = {}) => baseBodyProblem({ kind: 'character', method: 'local', prompt, ...more });

it('takes grown-ups and creatures described in plain words, and gives everyone underwear who is not clearly a creature', () => {
  for (const [prompt, age, sex, kind, bare] of cases.made) expect(readBaseBody(prompt as string), prompt as string).toEqual({ age, sex, kind, bare });
});

it('refuses who is or could be a minor, nudity, clothes, and any word or number it does not know', () => {
  for (const [why, prompts] of Object.entries(cases.refused)) for (const prompt of prompts) expect(ask(prompt), prompt).toContain(why);
});

it('works from words only, never from anybody\'s picture', () => {
  expect(ask('a man', { drawing: 'photo.png' })).toMatch(/words only/);
  expect(ask('a man', { sheet: {} })).toMatch(/words only/);
  expect(ask('a man', { method: 'code' })).toMatch(/Local method/);
  expect(ask('a cat', { kind: 'creature' })).toMatch(/Local method/);
  expect(ask()).toMatch(/Say in a few words/);
});
