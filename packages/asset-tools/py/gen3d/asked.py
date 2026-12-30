"""What a description asks of a body beyond who it is: how far its muscles stand out, and what its skin has. Read from the words before "wearing";
person.py says it again to every picture, and body.py, neck.py and torso.py build and paint by it. Words that are not here still reach the pictures.
A word counts for what it stands before: "a soft voice", "a strong jaw" and "an old scar" say nothing about the body."""

import re

import base_body

# how far the muscles stand out: 0 is the plain default, -1 soft all over, 1 a bodybuilder's
BUILD = {
    **dict.fromkeys(("soft", "flabby", "doughy", "plump", "chubby", "fat", "obese", "overweight"), -1.0),
    **dict.fromkeys(("heavy", "heavyset", "heavy-set", "stout", "paunch", "belly"), -0.6),
    "lean": 0.25,
    **dict.fromkeys(("athletic", "toned", "fit", "sporty", "strong", "wiry"), 0.35),
    **dict.fromkeys(("muscular", "muscled", "muscly", "muscles", "sinewy", "defined", "well-defined", "powerful", "powerfully", "burly", "beefy", "brawny", "buff"), 0.7),
    **dict.fromkeys(("chiseled", "chiselled", "ripped", "shredded", "hulking", "bodybuilder"), 1.0),
}
ROUND = {"plump", "chubby", "fat", "obese", "overweight", "heavy", "heavyset", "heavy-set", "stout", "paunch", "belly"}
MORE, LESS = {"very", "extremely", "really", "heavily", "highly", "hugely", "incredibly", "massively", "many", "covered", "lots"}, {"slightly", "somewhat", "rather", "fairly", "lightly", "faint", "faintly", "few", "some", "light"}
# what skin may have: the words for it, and whether they are things on it (they may have a place) or a kind of skin
SKIN = {
    "freckles": ("freckle", "freckles", "freckled", "freckly"), "moles": ("mole", "moles"), "scars": ("scar", "scars", "scarred"), "birthmark": ("birthmark", "birthmarks"),
    "tattoos": ("tattoo", "tattoos", "tattooed"), "wrinkles": ("wrinkle", "wrinkles", "wrinkled", "wrinkly", "lined"), "leathery": ("leathery",), "rough": ("rough", "weathered"),
    "scaly": ("scaly", "scales", "scaled"), "warty": ("warty", "warts"), "spotted": ("spotted", "spots"), "mottled": ("mottled",), "striped": ("striped", "stripes"),
}
OF = {word: key for key, words in SKIN.items() for word in words}
FACE = {"face", "faced", "cheek", "cheeks", "brow", "brows", "browed", "eyebrow", "eyebrows", "forehead", "nose", "nosed", "chin", "jaw", "jawed", "jawline", "lip", "lips", "mouth", "eye", "eyes", "eyed", "temple", "temples", "ear", "ears", "eared", "head", "skull", "scalp", "features", "cheekbones", "neck", "throat"}
PLACES = {
    "chest": "chest", "collarbone": "chest", "collarbones": "chest", "shoulder": "shoulder", "shoulders": "shoulder", "arm": "arm", "arms": "arm", "forearm": "forearm", "forearms": "forearm", "back": "back", "belly": "belly", "stomach": "belly", "abdomen": "belly", "waist": "side",
    "side": "side", "ribs": "side", "hip": "side", "hips": "side", "leg": "thigh", "legs": "thigh", "thigh": "thigh", "thighs": "thigh", "knee": "knee", "knees": "knee", "shin": "shin", "shins": "shin", "calf": "calf", "calves": "calf",
    "body": "body", "torso": "body", "skin": "body", "hand": "hand", "hands": "hand",
}
WHO = {"man", "woman", "male", "female", "lady", "gentleman", "person", "human", "elf", "orc", "goblin", "alien", "creature", "adult", "build", "built", "body", "bodied", "figure", "frame", "physique", "skin", "skinned", "arms", "arm", "legs", "chest", "torso", "back", "shoulders", "shouldered", "muscles", "limbs", "warrior", "fighter", "soldier", "knight", "king", "queen", "wizard", "witch", "monk"}
# what else a word may stand before: then it is no word for the body
MARK_NOUNS = {"scar", "scars", "tattoo", "tattoos", "birthmark", "birthmarks", "mole", "moles", "freckle", "freckles", "wrinkle", "wrinkles", "spots", "stripes", "scales", "warts"}
MARK_ADJS = set(OF) - MARK_NOUNS
PREPS = {"on", "across", "over", "down", "along", "around", "through", "under", "below", "above", "near"}
LOC_FILL = {"his", "her", "their", "its", "the", "a", "an", "one", "both", "left", "right", "upper", "lower", "middle", "side", "of", "whole", "and"} | set(PLACES) | FACE
OTHER = FACE | MARK_NOUNS | {"hair", "haired", "beard", "bearded", "moustache", "mustache", "stubble", "curls", "waves", "lashes", "eyelashes", "voice", "smile", "gaze", "look", "expression", "hand", "hands", "finger", "fingers", "tail", "horn", "horns", "horned", "tusk", "tusks", "tusked", "teeth",
                "cloak", "coat", "armour", "armor", "shirt", "boots", "hat", "leather", "jacket", "trousers", "gloves", "robe", "robes", "dress", "cape", "belt", "sword", "axe", "shield", "bag", "helmet", "cloth", "clothes", "fur", "scarf", "vest", "tunic", "suit"}
BREAK = {"with", "of", "has", "is", "are", "but", "who", "in", "on", "over", "across", "at", "having"}
# where a thing is: "on his left shoulder", "across the cheek and nose"
WHERE = re.compile(r" (?:all )?(?:on|across|over|down|along|around|through|under|below|above|near) ((?:[a-z]+ ){0,3}?)(" + "|".join(sorted(set(PLACES) | FACE, key=len, reverse=True)) + r")\b((?: and (?:(?:his|her|their|its|the) )?(?:(?:left|right|upper|lower) )?(?:" + "|".join(sorted(set(PLACES) | FACE, key=len, reverse=True)) + r")\b)*)")
NONE = re.compile(r"\b(?:no|without|not|never|free of|hardly|barely|lacking)\b(?:(?! (?:with|has|but|and an?|and with)\b)[^,.;:])*")


def _where(rest):
    """The places a thing is at, by what follows it: [(place, "left" | "right" | None)], a face's as "face"."""
    m = WHERE.match(rest)
    if not m or set(m[1].split()) - {"his", "her", "their", "its", "the", "a", "one", "both", "left", "right", "upper", "lower", "middle", "of", "whole"}:
        return []
    out = [(m[2], m[1])] + [(w.split()[-1], w) for w in m[3].split(" and ") if w.strip()]
    side = lambda x: next((s for s in ("left", "right") if s in x.split()), None)  # noqa: E731
    first = side(out[0][1])  # "on her left cheek and shoulder"
    return [("face" if w in FACE else PLACES[w], side(x) or first) for w, x in out]


def read(prompt, kind="realistic", base=False):
    """{"build": -1..1, "round": heavy or not, "marks": {what: {"much": 0..1, "at": [[place, side]]}}, "age", "drop": what the portrait need not be told}."""
    raw = re.split(r"\b(?:wearing|dressed|clad|clothed)\b", base_body.spoken(prompt or ""))[0]
    negated = {w for m in NONE.finditer(raw) for w in re.findall(r"[a-z]+", m[0])}
    no_wrinkles = any(w in SKIN["wrinkles"] for w in negated)
    text = NONE.sub(" ", raw)
    words = [(m[0], m.start(), m.end()) for m in re.finditer(r"[a-z]+(?:-[a-z]+)*|[,.;:()]", text)]

    def is_place_target(i):
        """True when a body-part noun (e.g. belly) is the target of a location preposition or a skin-mark adjective."""
        if i > 0 and words[i - 1][0] in MARK_ADJS:
            return True
        for prev, _, _ in reversed(words[:i]):
            if prev in PREPS:
                return True
            if prev in LOC_FILL:
                continue
            return False
        return False

    def before(i):
        """What a word stands before: "body", a thing, or a place."""
        for w, _, _ in words[i + 1 :]:
            for part in reversed(w.split("-")):
                if part in OTHER and part not in ("neck", "throat"):
                    return part
                if part in WHO or part in PLACES:
                    return part
            if w in BREAK or not w[0].isalpha():
                return "body"
        return "body"

    def strength(i):
        near = [w for w, _, _ in words[max(0, i - 4) : i]]
        ends = lambda k, w: not w[0].isalpha() or w in BREAK | {"and"} and (k == 0 or near[k - 1] not in ("covered", "lots", "over"))  # noqa: E731  "covered in", "lots of"
        near = near[max((k + 1 for k, w in enumerate(near) if ends(k, w)), default=0) :]
        return "more" if any(w in MORE for w in near) else "less" if any(w in LESS for w in near) else None

    up, down, heavy, marks, drop, smooth = [], [], False, {}, [], False
    for i, (w, a, b) in enumerate(words):
        if w in BUILD and before(i) not in OTHER and not (w == "defined" and before(i) in FACE) and not (w in PLACES and is_place_target(i)):
            how, k = strength(i), BUILD[w]
            k = float(max(-1, min(1, k * {"more": 1.45, "less": 0.6, None: 1}[how])))
            (up if k > 0 else down).append(k)
            heavy |= w in ROUND
        key = OF.get(w)
        if w == "smooth" and before(i) in ("skin", "body"):
            smooth = True
        if not key:
            continue
        noun = w in ("freckle", "mole", "scar", "birthmark", "tattoo", "wrinkle") or w.endswith("s")
        at = _where(text[b:]) if noun else []
        if noun and not at and i > 0 and words[i - 1][0] in PLACES and PLACES[words[i - 1][0]] != "body":
            side = words[i - 2][0] if i > 1 and words[i - 2][0] in ("left", "right") else None
            at = [(PLACES[words[i - 1][0]], side)]
        if not noun:
            on = before(i)
            if on in FACE:
                at = [("face", None)]
            elif on in OTHER and on not in PLACES:
                continue
            elif on in PLACES and PLACES[on] != "body":
                at = [(PLACES[on], next((s for s in ("left", "right") if s in [x[0] for x in words[i + 1 : i + 3]]), None))]
        one = w in ("mole", "scar", "birthmark", "tattoo")
        much = {"more": 1.0, "less": 0.45, None: 0.75}[strength(i)]
        old = marks.setdefault(key, {"much": 0, "at": [], "one": True})
        # a single one without a place is seen on the face, where a portrait puts it
        for q in at or ([("face", None)] if one else [("body", None)]):
            q = list(q)
            if q not in old["at"]:
                old["at"].append(q)
        old["much"], old["one"] = max(old["much"], much), old["one"] and one
        if at and one and all(p != "face" for p, _ in at):
            m = WHERE.match(text[b:])
            if m:
                head = re.search(r"(?:, ?|and |with )*(?:\b(?:a|an|one|two|three|\d|long|short|deep|thin|small|large|big|old|faint|dark|round|black) )*$", text[:a])
                drop.append(text[head.start() : b + m.end()].strip(" ,"))
    age = _age(text, kind == "realistic")
    lines = 0.0 if smooth or no_wrinkles or age is None else max(0.0, min(1.0, (age - 45) / 35))
    if "wrinkles" in marks and any(p == "body" for p, _ in marks["wrinkles"]["at"]):
        lines = max(lines, marks["wrinkles"]["much"])
    if not no_wrinkles and "rough" in marks and any(p == "body" for p, _ in marks["rough"]["at"]):
        lines = max(lines, 0.35)
    marks.pop("wrinkles", None) if not lines else marks.update(wrinkles={"much": round(lines, 2), "at": [["body", None]], "one": False})
    lean = 0.1 if up and max(up) >= 0.55 and any(w == "lean" and before(i) not in OTHER for i, (w, _, _) in enumerate(words)) else 0
    build = min(1, max(up) + lean + 0.4 * min(down, default=0)) if up else min(down, default=0.0)
    return {"build": round(float(build), 2), "round": heavy, "marks": marks, "age": age, "drop": drop}


def _age(text, human):
    """How old, by a number or a word. An elf of 300 shows nothing of it: of who is no human only the word counts."""
    r = base_body.RULES
    if not human:
        text = re.sub(r"\d+[ -]?(?:years?[ -]?)?(?:old)?", " ", text)
    for pattern in r["ages"]:
        m = re.search(pattern, text)
        if m:
            return int(m[1])
    m = re.search(r["decades"], text)
    if m:
        return int(m[2]) + 5
    return next((age for word, age in r["looks"].items() if re.search(rf"\b{word}\b(?! (?:scars?|tattoos?|coat|cloak|boots|hat|armou?r)\b)", text)), None)


def pictured(text):
    """The words as the picture model has to hear them: its left is the picture's, not the person's, and a scar told to it plainly is a fresh wound."""
    other = {"left": "right", "right": "left"}
    places = "|".join(sorted((FACE | set(PLACES)) - {"skin", "body", "side", "head"}, key=len, reverse=True))
    at = lambda what, side: f"{what} on the {other[side.lower()]} side of the picture"  # noqa: E731
    text = re.sub(rf"(?i)\b(left|right) ((?:{places}) and (?:(?:his|her|their|the) )?(?:{places}))\b", lambda m: at(m[2], m[1]), text)
    text = re.sub(rf"(?i)\b(left|right) ({places})\b", lambda m: at(m[2], m[1]), text)
    return re.sub(r"(?i)(?<!healed )(?<!old )\bscar(s?)\b", r"pale healed scar\1", text)


def level(asked):
    k = asked["build"]
    return "soft" if k <= -0.45 else "very muscular" if k >= 0.9 else "muscular" if k >= 0.55 else "athletic" if k >= 0.2 else ""


BUILDS = {"soft": "a soft build with smooth rounded forms and hardly a muscle showing", "athletic": "an athletic build", "muscular": "a muscular build with clearly defined muscles", "very muscular": "a very muscular bodybuilder's build with big, sharply defined muscles on chest, belly, shoulders, arms, back and legs"}
SAID = {
    "freckles": "freckles", "moles": "moles", "scars": "scars", "birthmark": "a birthmark", "tattoos": "tattoos", "wrinkles": "the lines and looser skin of age", "leathery": "thick leathery creased skin", "rough": "rough weathered skin",
    "scaly": "skin of small reptile scales", "warty": "warts", "spotted": "large dark spots", "mottled": "mottled skin", "striped": "dark stripes",
}


def build(asked):
    """The build in words for a picture, or nothing when none was asked for."""
    name = level(asked)
    return ("a heavy, soft, rounded build" if name == "soft" and asked["round"] else BUILDS.get(name, "")) if name else ""


def marks(asked, face=None):
    """The skin's marks in words: ["freckles on the shoulder", …]. `face`: only those a face shows (True), only those a body shows (False), or all."""
    out = []
    for key, m in asked["marks"].items():
        at = [q for q in m["at"] if face is None or (q[0] in ("face", "body") if face else q[0] != "face")]
        if key == "wrinkles" and m["much"] < 0.2 or not at:
            continue
        place = " and ".join(dict.fromkeys(f"the {s + ' ' if s and p != 'face' else ''}{p}" for p, s in at if p != "body"))
        name = {"scars": "a scar", "moles": "a mole", "tattoos": "a tattoo"}.get(key, SAID[key]) if m["one"] else SAID[key]
        out.append(name + (f" on {place}" if place else ""))
    return out
