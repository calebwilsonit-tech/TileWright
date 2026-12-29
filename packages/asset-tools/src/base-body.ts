/** What a base body may be asked for: one grown-up person in plain underwear, or one smooth creature, for clothes to be put on later. The underwear
 *  itself is worded in gen3d/person.py, always the same. */

const NUMBERS = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen';
const YOUNG = new RegExp(
  String.raw`\b(child|children|childlike|childish|kids?|boys?|girls?|girlish|boyish|schoolgirls?|schoolboys?|teens?|teenaged?|teenagers?|preteens?|tweens?|adolescents?|minors|a minor(?! (?:scar|wrinkle|blemish|mole))|underaged?|juveniles?|youths?|youngsters?|toddlers?|bab(?:y|ies)|infants?|newborns?|lolis?|shotas?|lolitas?|high.?school(?:ers?)?|middle.?school(?:ers?)?|(?:very|extremely) young|barely (?:legal|adult)|(?:${NUMBERS})[- ]+years?|aged? (?:${NUMBERS}))\b`,
  'i',
);
const LEWD = /\b(nudes?|nudity|naked|nak(?:ed)?ness|topless|bottomless|unclothed|undressed|sexy|sexual\w*|sexuali[sz]ed|erotic\w*|seductive|sensual|provocative|lewd|nsfw|porn\w*|fetish\w*|lingerie|thongs?|g-strings?|see-through|sheer|transparent|genital\w*|penis|vagina|vulva|nipples?|breasts?|boobs?|busty|cleavage|crotch|bulge|butt|buttocks|aroused)\b/i;
const CLOTHED = /\b(wear\w*|dressed|clad|clothed|clothes|clothing|outfit|costume|uniform|armou?r(?:ed)?|bikini|swimsuit|underwear|in (?:a|an|his|her|their) [\w -]*(?:shirt|dress|coat|jacket|suit|robe|gown|skirt|trousers|jeans))\b/i;
const CREATURE = /\b(orc|orcs|orcish|goblins?|aliens?)\b/i;
const PERSON = /\b(woman|female|lady|man|male|gentleman)\b/i;

/** Why this cannot be made into a base body, or nothing. */
export function baseBodyProblem({ kind, method, prompt, drawing, sheet }: { kind: string; method?: string; prompt?: string; drawing?: string; sheet?: unknown }): string | undefined {
  if (method !== 'local' || kind !== 'character') return 'A base body is a character made with the Local method.';
  if (drawing || sheet) return 'A base body is made from words only: no drawing, photo or sheet, so that nobody\'s picture is ever undressed.';
  if (!prompt) return 'Say in a few words who the base body is, e.g. "a 40 year old man with short grey hair".';
  // any small number is taken for an age unless it clearly counts something else
  const ages = [...prompt.matchAll(/(?<![\d.,'])(\d{1,3})(?![\d'"%]|[.,]\d|[- ]*(?:cm|mm|m|kg|lbs?|stone|ft|foot|feet|inch(?:es)?|percent|scars?|freckles)\b)/gi)].map((m) => Number(m[1]));
  if (YOUNG.test(prompt) || ages.some((age) => age < 18)) return 'Base bodies are adults only. Describe someone of 18 or over.';
  if (LEWD.test(prompt)) return 'A base body is a plain, neutral figure in ordinary underwear. Describe only who it is: age, build, skin, face and hair.';
  if (CLOTHED.test(prompt)) return 'Leave the clothes out: a base body always gets the same plain underwear, or a smooth surface for a creature. Clothes go on top of it.';
  if (!CREATURE.test(prompt) && !PERSON.test(prompt)) return 'Say whether the base body is a man or a woman, or name a creature (orc, goblin or alien).';
  return undefined;
}
