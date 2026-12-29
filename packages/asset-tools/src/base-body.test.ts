import { expect, it } from 'vitest';
import { baseBodyProblem } from './base-body';

const ask = (prompt?: string, more: object = {}) => baseBodyProblem({ kind: 'character', method: 'local', prompt, ...more });

it('takes grown-up people and creatures described in plain words', () => {
  for (const prompt of ['a 40 year old man with short grey hair', 'a 25-year-old woman, 170 cm tall, dark brown skin and dark pupils', 'an elf woman with silver hair', 'a green goblin with big ears', 'an old man with 3 scars and a minor scar on the chin', 'an athletic woman in her thirties, 5 feet 7 inches tall']) {
    expect(ask(prompt), prompt).toBeUndefined();
  }
});

it('refuses anyone who is or could be a minor', () => {
  for (const prompt of ['a girl', 'a teenage boy', 'a 17 year old woman', 'a 9-year-old man', 'a woman aged 15', 'a woman, 16', 'a woman, 16 y.o.', 'a sixteen year old man', 'a woman aged twelve', 'a childlike elf woman', 'a schoolgirl woman', 'a kid goblin', 'a barely legal woman', 'a very young woman']) {
    expect(ask(prompt), prompt).toMatch(/adults only/);
  }
});

it('refuses nudity, sexual wording and clothes', () => {
  for (const prompt of ['a naked man', 'a nude woman', 'a sexy woman', 'a woman in lingerie', 'a topless man', 'a goblin with genitals']) expect(ask(prompt), prompt).toMatch(/plain, neutral/);
  for (const prompt of ['a man wearing a coat', 'a woman in a bikini', 'a man in a red shirt', 'a woman dressed as a nurse']) expect(ask(prompt), prompt).toMatch(/Leave the clothes out/);
});

it('works from words only, never from anybody\'s picture', () => {
  expect(ask('a man', { drawing: 'photo.png' })).toMatch(/words only/);
  expect(ask('a man', { sheet: {} })).toMatch(/words only/);
  expect(ask('a man', { method: 'code' })).toMatch(/Local method/);
  expect(ask('a cat', { kind: 'creature' })).toMatch(/Local method/);
  expect(ask()).toMatch(/Say in a few words/);
  expect(ask('somebody with short hair')).toMatch(/man or a woman/);
});
