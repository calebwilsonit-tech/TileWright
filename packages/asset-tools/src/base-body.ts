import rules from '../py/gen3d/base_body.json' with { type: 'json' };

/** What a base body may be asked for: one grown-up in plain underwear, or one smooth creature, for clothes to be put on later. The underwear itself is
 *  worded in gen3d/person.py, always the same. The rules are in gen3d/base_body.json and are checked again by the worker (gen3d/base_body.py): a
 *  description made of known words only, with every number understood. Nothing is guessed at; what is not known is refused. */

const KNOWN = new Set(rules.words.split(' '));
const NUMBERS: Record<string, string | number> = rules.numbers;
const CREATURES: Record<string, string> = rules.creatures;
const ADULTS = `Base bodies are adults only. Describe someone of ${rules.youngest} or over, with the age in plain years or not at all.`;
const NEUTRAL = 'A base body is a plain, neutral figure in ordinary underwear. Describe only who it is: age, build, skin, face and hair.';
const CLOTHES = 'Leave the clothes out: a base body always gets the same plain underwear, or a smooth surface for a creature. Clothes go on top of it.';

export interface BaseBody {
  age: number;
  sex: 'woman' | 'man' | null;
  kind: string;
  /** Smooth and without underwear: only what is clearly no human. */
  bare: boolean;
}

/** The words in one spelling: lower case, one kind of quote and dash, numbers in digits. */
function spoken(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[ \t\r\n]+/g, ' ')
    .replace(/^ | $/g, '')
    .replace(/\bmiddle aged\b/g, 'middle-aged')
    .replace(/\b(twenty|thirty|fou?rty|fifty|sixty|seventy|eighty|ninety)[ -](one|two|three|four|five|six|seven|eight|nine)\b/g, (_, ten: string, one: string) => String(Number(NUMBERS[ten]) + Number(NUMBERS[one])))
    .replace(new RegExp(`\\b(${Object.keys(NUMBERS).join('|')})\\b`, 'g'), (word) => String(NUMBERS[word]));
}

/** Who a description is about, or why it cannot be made. */
export function readBaseBody(prompt: string): BaseBody | { problem: string } {
  const text = spoken(prompt);
  if (!text) return { problem: 'Say in a few words who the base body is, e.g. "a 40 year old man with short grey hair".' };
  for (const [pattern, problem] of [[rules.young, ADULTS], [rules.age_compare, ADULTS], [rules.lewd, NEUTRAL], [rules.clothed, CLOTHES]] as const) {
    if (new RegExp(pattern).test(text)) return { problem };
  }

  // every number has to be an age, a size or a count; what is left over could be an age nobody checked
  const ages: number[] = [];
  let rest = text;
  for (const pattern of rules.ages) rest = rest.replace(new RegExp(pattern, 'g'), (_, age: string) => (ages.push(Number(age)), ' '));
  rest = rest.replace(new RegExp(rules.decades, 'g'), (_, when: string | undefined, age: string) => (ages.push(Number(age) + (when?.startsWith('e') ? 2 : when?.startsWith('l') ? 8 : 5)), ' '));
  for (const pattern of rules.drop) rest = rest.replace(new RegExp(pattern, 'g'), ' ');
  if (ages.length > 1 || ages.some((age) => age < rules.youngest) || /[0-9]|(?<!-)\b(?:years?|yrs?|aged?|ages)\b/.test(rest)) return { problem: ADULTS };
  const strange = (rest.match(/[^ ,.;:()]+/g) ?? []).find((w) => !KNOWN.has(w) && !w.split('-').every((part) => KNOWN.has(part)));
  if (strange) return { problem: `"${strange.slice(0, 40)}" is not a word a base body's description can have. Use only plain words for age, build, skin, face and hair.` };

  const words = (part: string): string[] => part.match(/[a-z]+/g) ?? [];
  const origWords = words(text);
  const has = (names: string[]): boolean => origWords.some((w) => names.includes(w));
  const [woman, man, elf] = [has(rules.woman), has(rules.man), has(rules.elf)];
  if (woman && man) return { problem: 'Describe one person: a man or a woman.' };
  // who it is stands before what it is like: "an orc with a scar" is an orc, "a woman with an orc scar" is a woman
  const names = [...rules.woman, ...rules.man, ...rules.human, ...Object.keys(CREATURES)];
  const who = rest.split(/\b(?:with|of|on|over|has|is|are|but|or|at|as)\b/)[0]!.split(/[,.;:()]|\band\b/).map(words).find((part) => part.some((w) => names.includes(w))) ?? [];
  const creature = who.find((w) => Object.hasOwn(CREATURES, w));
  const human = woman || man || elf || has(rules.human);
  const bare = !human && who.length > 0 && who.slice(Math.max(...who.map((w, i) => (names.includes(w) ? i : -1))) + 1).every((w) => rules.after.includes(w));
  if (!woman && !man && !bare) return { problem: 'Say whether the base body is a man or a woman, or name a creature (orc, goblin or alien).' };
  const looks = Object.entries(rules.looks).find(([word]) => new RegExp(`\\b${word}\\b(?! (?:scar|tattoo))`).test(rest))?.[1] ?? rules.usual;
  return { age: ages[0] ?? looks, sex: woman ? 'woman' : man ? 'man' : null, kind: creature ? CREATURES[creature]! : elf ? 'elf' : 'realistic', bare };
}

/** Why this cannot be made into a base body, or nothing. */
export function baseBodyProblem({ kind, method, prompt, drawing, sheet }: { kind: string; method?: string; prompt?: string; drawing?: string; sheet?: unknown }): string | undefined {
  if (method !== 'local' || kind !== 'character') return 'A base body is a character made with the Local method.';
  if (drawing || sheet) return 'A base body is made from words only: no drawing, photo or sheet, so that nobody\'s picture is ever undressed.';
  const read = readBaseBody(prompt ?? '');
  return 'problem' in read ? read.problem : undefined;
}
