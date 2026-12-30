"""What a base body may be asked for: one grown-up in plain underwear, or one smooth creature, for clothes to be put on later. The worker's own
check, the same as src/base-body.ts makes before it starts one: rules in base_body.json, cases for both in src/base-body.cases.json."""

import json
import re
from pathlib import Path

RULES = json.loads((Path(__file__).parent / "base_body.json").read_text(encoding="utf-8"))
KNOWN = set(RULES["words"].split())
WHO = 'Say in a few words who the base body is, e.g. "a 40 year old man with short grey hair".'
WORDS_ONLY = "A base body is made from words only: no drawing, photo or sheet, so that nobody's picture is ever undressed."
ADULTS = f"Base bodies are adults only. Describe someone of {RULES['youngest']} or over, with the age in plain years or not at all."
NEUTRAL = "A base body is a plain, neutral figure in ordinary underwear. Describe only who it is: age, build, skin, face and hair."
CLOTHES = "Leave the clothes out: a base body always gets the same plain underwear, or a smooth surface for a creature. Clothes go on top of it."
SEX = "Say whether the base body is a man or a woman, or name a creature (orc, goblin or alien)."


def swap(pattern, by, text):
    return re.sub(pattern, by, text, flags=re.A)


def found(pattern, text):
    return re.search(pattern, text, re.A)


def spoken(prompt):
    """The words in one spelling: lower case, one kind of quote and dash, numbers in digits."""
    t = swap("[\u2010-\u2015]", "-", prompt.lower())
    t = swap("[\u201c\u201d]", '"', swap("[\u2018\u2019]", "'", t))
    t = swap("[ \\t\\r\\n]+", " ", t).strip(" ")
    t = swap(r"\bmiddle aged\b", "middle-aged", t)
    n = RULES["numbers"]
    t = swap(r"\b(twenty|thirty|fou?rty|fifty|sixty|seventy|eighty|ninety)[ -](one|two|three|four|five|six|seven|eight|nine)\b", lambda m: str(n[m[1]] + n[m[2]]), t)
    return swap(rf"\b({'|'.join(n)})\b", lambda m: str(n[m[1]]), t)


def read(prompt):
    """{"problem"}, or {"age", "sex", "kind", "bare"}. "bare", smooth and without underwear, is only what is clearly no human."""
    t = spoken(prompt or "")
    if not t:
        return {"problem": WHO}
    for pattern, problem in (("young", ADULTS), ("age_compare", ADULTS), ("lewd", NEUTRAL), ("clothed", CLOTHES)):
        if found(RULES[pattern], t):
            return {"problem": problem}

    # every number has to be an age, a size or a count; what is left over could be an age nobody checked
    ages, rest = [], t
    for pattern in RULES["ages"]:
        ages += [int(m[1]) for m in re.finditer(pattern, rest, re.A)]
        rest = swap(pattern, " ", rest)
    ages += [int(m[2]) + {"e": 2, "l": 8}.get((m[1] or "")[:1], 5) for m in re.finditer(RULES["decades"], rest, re.A)]
    rest = swap(RULES["decades"], " ", rest)
    for pattern in RULES["drop"]:
        rest = swap(pattern, " ", rest)
    if len(ages) > 1 or any(a < RULES["youngest"] for a in ages) or found(r"[0-9]|(?<!-)\b(?:years?|yrs?|aged?|ages)\b", rest):
        return {"problem": ADULTS}
    known = lambda w: w in KNOWN or all(part in KNOWN for part in w.split("-"))  # noqa: E731
    strange = next((w for w in re.findall(r"[^ ,.;:()]+", rest) if not known(w)), None)
    if strange:
        return {"problem": f'"{strange[:40]}" is not a word a base body\'s description can have. Use only plain words for age, build, skin, face and hair.'}

    orig_words = re.findall("[a-z]+", t)
    has = lambda names: any(w in names for w in orig_words)  # noqa: E731
    woman, man, elf = has(RULES["woman"]), has(RULES["man"]), has(RULES["elf"])
    if woman and man:
        return {"problem": "Describe one person: a man or a woman."}
    # who it is stands before what it is like: "an orc with a scar" is an orc, "a woman with an orc scar" is a woman
    creatures = RULES["creatures"]
    parts = [re.findall("[a-z]+", x) for x in re.split(r"[,.;:()]|\band\b", re.split(r"\b(?:with|of|on|over|has|is|are|but|or|at|as)\b", rest)[0])]
    named = lambda x: [i for i, w in enumerate(x) if w in creatures or w in RULES["woman"] + RULES["man"] + RULES["human"]]  # noqa: E731
    who = next((x for x in parts if named(x)), [])
    kind = next((creatures[w] for w in who if w in creatures), "elf" if elf else "realistic")
    human = woman or man or elf or has(RULES["human"])
    bare = not human and bool(who) and all(w in RULES["after"] for w in who[named(who)[-1] + 1 :])
    if not (woman or man or bare):
        return {"problem": SEX}
    looks = next((age for word, age in RULES["looks"].items() if found(rf"\b{word}\b(?! (?:scar|tattoo))", rest)), RULES["usual"])
    return {"age": ages[0] if ages else looks, "sex": "woman" if woman else "man" if man else None, "kind": kind, "bare": bare}


def problem(job):
    """Why this job cannot be made, or nothing. It is the caller's own word that it is no base body."""
    if not job.get("base"):
        return None
    if any(job.get(k) for k in ("drawing", "photo", "picture", "image", "like", "sheet")):
        return WORDS_ONLY
    return read(job.get("prompt")).get("problem")
