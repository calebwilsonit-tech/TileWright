"""A person from words or a drawing: the generated head on the engine's own moving one, its hair, and a body, each step in a process of
its own so that all graphics memory and RAM is free again for the next.

    python person.py forms job.json       pictures, 3D forms, the head finished and painted; the body ready to be thinned
      (Blender: tw_person.py "thin", for body/job.json)
    python person.py paint job.json       body and hair painted, and everything put together
      (Blender: tw_person.py "finish")
    python person.py check job.json       the finished file read back: 52 face shapes, 55 bones, 710 mouth poses

The job: {"out": folder, "glb": the finished file, "prompt", "drawing", "seed", "texture", "base"}. "base": a base body to put clothes on, an adult
in plain tight underwear (BASE), or, for what is clearly no human, one smooth blank surface. What it may be asked for is checked here again, by
the same rules as in base-body.ts (base_body.py): this file can be started by hand."""

import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

import asked
import base_body

STUDIO = "Even, soft, shadowless studio light, plain mid-grey backdrop, sharp focus"
SIDES = ("half-left", "half-right", "side-left", "side-right", "back-left", "back-right")
# how shiny things of a colour are: worn leather shines, cloth does not
CLOTH = [["#5a3018", 0.45], ["#7a4526", 0.5]] + [[c, 0.9] for c in ("#4f4f28", "#3a3a1c", "#2c4a7a", "#5b7fae", "#8d93a0", "#e4e2de", "#1c1c20", "#7c2424", "#c0392b", "#2f6b46", "#6b4a86", "#c9a227", "#b9a98c")]

# what a base body wears: always these words, never the caller's
GREY = "#5b626c"
BASE = {"man": "plain tight-fitting seamless slate-grey boxer briefs with a flat plain front", "woman": "a plain tight-fitting seamless slate-grey bra with full coverage and plain matching full-coverage briefs"}
BLANK = "a smooth blank body like a shop mannequin's: one plain unbroken surface of its own skin from neck to feet, smooth and flat on the chest and between the legs"
# said wherever the figure is drawn, with its age. FLUX.2 klein is distilled and takes no negative prompt, and naming what must not be there in the
# prompt itself can bring it about: so it is told only what is there
GROWN = "a fully grown adult with a mature adult face and adult proportions"
FORMED = ("leathery", "rough", "scaly", "warty", "scars")  # skin a sculptor has to carve
BEHIND = {"muscular": ", with clear muscles in shoulders, back, arms and legs", "very muscular": ", with big, sharply defined muscles in shoulders, back, arms and legs", "soft": ", soft and smooth all over"}
FIGURE = "plain neutral reference for the default body of a video game"


def step(label, script, *args):
    print(label, flush=True)
    with open("person.log", "a") as log:  # what it measured; what went wrong is said aloud
        log.write(f"\n== {label}\n")
        log.flush()
        if subprocess.run([sys.executable, "-E", "-s", "-u", script + ".py", *map(str, args)], stdout=log).returncode:
            raise SystemExit(f"Stopped at: {label}")


def draw(label, folder, jobs):
    """All pictures of one go in one process: the models are read once. A later one may start from an earlier one."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "batch.json").write_text(json.dumps(jobs))
    step(label, "picture", "--batch", folder / "batch.json")


# --- whom to draw -----------------------------------------------------------------------------------------------------

def checked(job):
    refused = base_body.problem(job)
    if refused:
        raise SystemExit(refused)


def subject(prompt, drawing=False, base=False):
    """What the pictures have to be told, read from the person's words."""
    checked({"base": base, "prompt": prompt, "drawing": drawing})
    text = " ".join((prompt or "").split()).rstrip(".")
    words = set(re.findall("[a-z]+", text.lower()))
    noun = next((n for n, names in (("woman", {"woman", "female", "lady", "she", "her", "queen", "witch", "princess", "heroine"}), ("man", {"man", "male", "gentleman", "he", "his", "king", "wizard", "monk"})) if words & names), "person")
    kind = next((k for k in ("elf", "orc", "goblin", "alien") if words & {k, k + "s", {"elf": "elven", "orc": "orcish"}.get(k, k)}), "realistic")
    drawn = drawing or bool(words & {"stylised", "stylized", "cartoon", "anime", "toon", "toy", "painted", "comic", "clay", "claymation"})
    # clothes would hide the neck the head is joined at: they are told to the body's picture only
    looks, *worn = re.split(r",?\s*\b(?:wearing|dressed in|clad in|clothed in|dressed as)\b\s*", text, maxsplit=1)
    bald = bool(re.search(r"\b(bald|hairless|shaven head|shaved head|no hair)\b", text.lower()))
    hair = next((m.group(0).strip() for m in re.finditer(r"[^,.;]*\bhair\b[^,.;]*", looks)), "")
    hair = re.sub(r"^.*\b(?:with|and)\s+(?=.*\bhair\b)", "", hair)
    who = looks or "the character in the picture"
    person = noun if kind == "realistic" else kind
    grown = ""
    if base:
        # whom it shows and what it wears comes from the checked words, not from one that stands somewhere in them: only what is clearly no human goes without
        it = base_body.read(prompt)
        kind, noun = it["kind"], it["sex"] or "person"
        person = " ".join([kind] * (kind != "realistic") + [noun] * (noun != "person"))
        grown = f"{GROWN}, {it['age']} years old"
        plain = who.replace(hair, "a completely shaved bald head") if hair else who + ", completely shaved bald head"  # hair on the shoulders would hide them
        worn = [] if it["bare"] else [BASE[noun]]
        text = f"{plain}, {grown}, {'wearing only ' + worn[0] if worn else 'with ' + BLANK}, bare feet; {FIGURE}"
        who = f"{who}, {grown}"
    wish = asked.read(looks, kind)
    seen = who  # a portrait shows no chest: a scar told to it that is there would end up on the face
    for part in wish["drop"]:
        seen = re.sub(rf"(?i)(?:,? (?:and|with)|,)? ?{re.escape(part.removeprefix('with ').removeprefix('and '))}( and (?=[a-z]))?", lambda m: " with " if m[1] else "", seen, count=1)
    skin = asked.marks(wish, face=True)
    return {
        "asked": wish, "seen": asked.pictured(re.sub(" +", " ", seen)),
        "kind": kind, "noun": person, "base": base and (GREY if worn else True), "grown": grown, "bald": bald, "drawn": drawn, "who": who, "text": asked.pictured(text or who) if wish["marks"] else text or who, "worn": worn[0] if worn else "",
        "hair": hair or "hair", "photograph": "3D character render" if drawn else "photograph",
        "skin": ("Clean skin in the character's own style" if drawn else "Real human skin with pores, fine lines, subtle redness" if kind == "realistic" else f"Real {kind} skin with pores and fine lines in its own colour") + (f", with {', '.join(skin)} exactly as in the render," if skin else ""),
        "scalp": "closely shaved head with a trace of short stubble" if bald and noun == "man" and kind == "realistic" else "smooth bald head of bare skin without any stubble",
    }


def clothes(s):
    extra = [*filter(None, [asked.build(s["asked"])]), *asked.marks(s["asked"])]
    extra = f"with {', '.join(extra)}, " if extra else ""
    if s["base"]:
        return f"an adult {s['noun']}, {s['grown']}, {extra}" + (f"wearing only {s['worn']}" if s["worn"] else f"with {BLANK}") + ", bare hands and feet"
    article = "an" if s["noun"][0] in "aeiou" else "a"
    return (f"{article} {s['noun']} {extra}wearing {s['worn']}" if s["worn"] else s["text"]) + ("" if re.search("glove|gauntlet|mitten", s["text"].lower()) else ", bare hands")


def pictures(at, job, s):
    """The portrait, the same without hair, the whole figure from the front and from behind, and clay versions that show the sculptor the form."""
    drawing, seed = job.get("drawing"), int(job.get("seed", 1))
    like = [drawing] if drawing else []
    same = " Exactly the character in the picture: the same face, colours and drawing style, given full volume, light and depth." if drawing else ""
    kind = "Straight-on front portrait " + ("as a detailed 3D character render" if s["drawn"] else "photograph")
    full = "Full-length front " + ("3D character render" if s["drawn"] else "photograph")
    lens = "Even, soft, shadowless studio light from all around, plain mid-grey backdrop, " + ("sharp focus everywhere, clean detailed surfaces." if s["drawn"] else "colour-accurate 85 mm reference photograph for a 3D artist, sharp focus everywhere, natural skin with pores and small imperfections, no make-up, no retouching.")
    clay = lambda what, more: f"Turn this photograph into a matte white clay {what}, soft studio light from the upper left showing the form, plain mid-grey backdrop.{more}"  # noqa: E731
    bust = clay("bust of exactly the same head with smooth blank eyeballs. Same camera, same outline, same position and size to the pixel. Clean, smooth, freshly sculpted plain white clay: crisp eyelids, lip line, nostrils, ear folds, cheekbones, jaw and neck muscles; no moles, no spots, no pits, no cracks, no wrinkles beyond the gentle natural ones, no colour, no paint", "")
    figure = clay("sculpture of exactly the same clothed figure: same camera, same outline, same position and size to the pixel, every seam, pocket, button, cloth fold, belt, lace, finger and strand group carved crisply in plain white clay, no colour, no paint, no print", "")
    if s["base"]:
        carved = "every muscle, collarbone, elbow, knee, finger and toe" + (" and the edges of the plain underwear, the cloth itself perfectly smooth and flat without folds or contours," if s["worn"] else "")
        figure = figure.replace("clothed figure", "figure").replace("every seam, pocket, button, cloth fold, belt, lace, finger and strand group", carved)
    level = asked.level(s["asked"])
    if s["base"] and level == "soft":
        figure = figure.replace("every muscle, collarbone,", "the soft rounded forms of the body, collarbone,")
    elif s["base"] and level in ("muscular", "very muscular"):
        figure = figure.replace("every muscle,", "every single muscle with deep clear lines between them,")
    if s["asked"]["marks"].get("wrinkles", {}).get("much", 0) >= 0.2:
        bust = bust.replace("no wrinkles beyond the gentle natural ones", "every wrinkle and fold of the face as deep as in the photograph")
    if any(q[0] in ("face", "body") for k in FORMED for q in s["asked"]["marks"].get(k, {"at": []})["at"]):
        bust = bust.replace("Clean, smooth, freshly sculpted", "Freshly sculpted").replace("no moles, no spots, no pits, no cracks, ", "the skin's own relief carved as in the photograph, ")
    shown = f" Clearly to be seen on it: {asked.pictured(', '.join(lines))}." if (lines := asked.marks(s["asked"], face=False)) else ""
    if s["base"] and level in BEHIND:
        shown = f" The body has {asked.build(s['asked'])}.{shown}"
    p = at / "pictures"
    head, body = [1024, 1280], [1024, 1536]
    jobs = [
        {"out": "portrait", "like": like, "size": head, "seed": seed, "prompt": f"{kind} of {s['seen']}, head, bare neck and bare collarbones in frame, no hat and nothing over the face, face exactly frontal and level, both ears visible, relaxed neutral expression, mouth gently closed, eyes open looking into the camera.{same} {lens}"},
        {"out": "bald", "like": [p / "portrait.png"], "size": head, "seed": seed, "prompt": f"Edit the {s['photograph']}: the same {s['noun']}{', ' + s['grown'] + ',' if s['base'] else ''} with a completely shaved, smooth bald head: no hair on the scalp or sideburns, bare skin over the whole skull, same face, same eyebrows, same neutral expression, bare neck and shoulders. Same straight-on frontal view, same framing and size. {STUDIO}, natural skin."},
        {"out": "bald-clay", "like": [p / "bald.png"], "size": head, "seed": seed + 1, "prompt": bust},
        {"out": "front", "like": like, "size": body, "seed": seed, "prompt": f"{full}, head to feet all in frame, of {s['text']}. The {s['noun']} stands upright and symmetrical facing the camera in an A-pose: straight arms held out and down at 40 degrees from the body, palms facing back, fingers straight and slightly apart, empty hands, legs straight, feet shoulder-width apart. {'The proportions of the character in the picture.' if drawing else 'Realistic adult proportions.' if not s['drawn'] else ''}{shown}{same} {lens}"},
        {"out": "back", "like": [p / "front.png"], "size": body, "seed": seed, "prompt": f"{'3D character render' if s['drawn'] else 'Photograph'} of this same {s['noun']}{', ' + s['grown'] + ',' if s['base'] else ''} seen exactly from behind, exactly the same {'body, skin colour and build' + (', wearing the same ' + s['worn'].removeprefix('a ') + ' with clean sharp edges' if s['worn'] else '') if s['base'] else 'clothes, colours, build and footwear'}, same A-pose with straight arms held out and down, whole figure head to feet in frame, same distance and size, plain mid-grey backdrop, even shadowless studio light" + (f". It is the back of a {level} {s['noun']}{BEHIND[level]}" if s["base"] and level in BEHIND else "")},
        {"out": "front-clay", "like": [p / "front.png"], "size": body, "seed": seed, "prompt": figure},
        {"out": "back-clay", "like": [p / "back.png"], "size": body, "seed": seed, "prompt": figure},
    ]
    if not s["bald"]:
        import strands

        jobs.append({"out": "hair-green", "like": [p / "portrait.png"], "size": head, "seed": seed, "prompt": strands.GREEN})
    draw("Drawing the person with FLUX", p, [{**j, "out": str(p / f"{j['out']}.png"), "like": [str(x) for x in j["like"]]} for j in jobs])


def cut(photo, matte, out, to=1.0):
    """A picture with the outline of its photo (a clay one takes its photo's), cut to the same rows."""
    outline = Image.open(matte).getchannel("A")
    im = Image.open(photo).convert("RGB").resize(outline.size)
    im.putalpha(outline)
    im.crop((0, 0, im.width, round(im.height * to))).save(out)


def hexa(c):
    return "#" + "".join(f"{int(np.clip(round(float(x)), 0, 255)):02x}" for x in c)


def looks_of(portrait, matte, s):
    """The person's colours, off the portrait: skin, lips, eyes, hair."""
    import cv2

    import marks

    im = np.asarray(Image.open(portrait).convert("RGB")).astype(float)
    p = marks.find(im.astype(np.uint8))
    if p is None:
        raise SystemExit("No face can be read in the portrait this description gives. Describe a face with two eyes, a nose and a mouth, or try another seed.")
    h, w = im.shape[:2]
    around = lambda ids, r: np.median(np.concatenate([im[max(0, int(y) - r) : int(y) + r, max(0, int(x) - r) : int(x) + r].reshape(-1, 3) for x, y in p[ids]]), 0)  # noqa: E731
    r = max(3, round(np.ptp(p[:, 0]) / 40))
    cheeks, brow = around([50, 280, 205, 425, 117, 346], r), around([151, 9, 108, 337], r)
    m = np.zeros((h, w), np.uint8)
    cv2.fillPoly(m, [p[marks.LIPS_OUT].astype(np.int32)], 1)
    cv2.fillPoly(m, [p[marks.LIPS_IN].astype(np.int32)], 0)
    lips = np.median(im[m > 0], 0)
    y, x = np.mgrid[:h, :w]
    iris = []
    for c in (468, 473):
        far = np.hypot(x - p[c][0], y - p[c][1]) / np.linalg.norm(p[c + 1 : c + 5] - p[c], axis=1).mean()
        iris.append(im[(far > 0.5) & (far < 0.85) & (y > p[c][1] - 2)])
    eyes = np.median(np.concatenate(iris), 0)
    look = {"tone": hexa((cheeks + brow) / 2 * (1.08, 1.04, 0.98)), "lipColor": hexa(lips * (1.07, 0.97, 0.92)), "eyeColor": hexa(eyes * (0.94, 0.91, 0.78))}
    # hair: just under the outline over the forehead; in its own shade it is darker than under the studio's lamps
    alpha = np.asarray(Image.open(matte).getchannel("A"))
    x0, face = int(p[10][0]), p[152][1] - p[10][1]
    top = int(np.argmax(alpha[:, x0] > 200))
    crown = np.median(im[top + int(0.02 * face) : top + int(0.10 * face), x0 - int(0.15 * face) : x0 + int(0.15 * face)].reshape(-1, 3), 0)
    if s["bald"] or np.linalg.norm(crown - brow) < 25:  # the brows' own colour
        light = im.mean(2)[p[marks.BROWS][:, 1].astype(int).clip(0, h - 1), p[marks.BROWS][:, 0].astype(int).clip(0, w - 1)]
        spots = im[p[marks.BROWS][:, 1].astype(int).clip(0, h - 1), p[marks.BROWS][:, 0].astype(int).clip(0, w - 1)]
        crown = np.median(spots[light <= np.median(light)], 0)
    look["hairColor"] = hexa(crown * (0.36 + 0.63 * crown.mean() / 255) * (1.1, 0.97, 0.86))
    look |= {"stubble": 0.35 if s["noun"] == "man" else 0, "hairCount": 0}
    if s["noun"] == "man":
        look["scalp"] = int(s["bald"])
    from face.measured.settings import TABLE

    look = {**TABLE["styles"][s["kind"]]["skin"], **look}
    if s["bald"] and s["noun"] != "man":
        look["scalp"] = 0
    return look


# --- the stages -------------------------------------------------------------------------------------------------------

def sculpted(folder):
    """What the pictures' clay versions were asked for: the sides of the figure are asked for in the same words."""
    return next(j["prompt"] for j in json.loads((folder / "batch.json").read_text()) if Path(j["out"]).stem == "back-clay")


def forms(at, job):
    checked(job)
    s = subject(job.get("prompt"), bool(job.get("drawing")), bool(job.get("base")))
    seed, pic, cuts, form = str(job.get("seed", 1)), at / "pictures", at / "cuts", at / "forms"
    head, hair, body = at / "head", at / "hair", at / "body"
    for d in (pic, cuts, form, head, hair, body):
        d.mkdir(parents=True, exist_ok=True)
    pictures(at, job, s)
    step("Separating the backgrounds", "matte", *[x for n in ("portrait", "bald", "front", "back") for x in (pic / f"{n}.png", pic / f"{n}-cut.png")])
    look = looks_of(pic / "portrait.png", pic / "portrait-cut.png", s)
    (head / "subject.json").write_text(json.dumps(s, indent=1))
    (head / "look.json").write_text(json.dumps(look, indent=1))
    bust = 0.88  # the shoulders below it would only take detail from the face
    for name, picture, matte, to in (("head", "bald", "bald", bust), ("head-clay", "bald-clay", "bald", bust), ("hair", "portrait", "portrait", bust), ("front", "front", "front", 1), ("back", "back", "back", 1), ("front-clay", "front-clay", "front", 1), ("back-clay", "back-clay", "back", 1)):
        cut(pic / f"{picture}.png", pic / f"{matte}-cut.png", cuts / f"{name}.png", to)
    if not s["bald"]:
        cut(pic / "hair-green.png", pic / "portrait-cut.png", cuts / "hair-green.png", bust)

    # the head first: when no face can be made of it, nothing else is worth making
    step("Head: rough form with Pixal3D", "generate", form / "head.glb", "--front", cuts / "head.png", "--seed", seed, "--colour", "--fine", "0")
    step("Head: fine form with Direct3D-V3", "generate", form / "head.glb", "--front", cuts / "head.png", "--relief-front", cuts / "head-clay.png", "--coarse", form / "head-coarse.glb", "--fine", "1024", "--seed", seed)
    step("Head: colour onto the fine form", "raw", "tint", form / "head.glb", form / "head-coarse.glb", form / "head-colour.glb")
    step("Head: finding the face", "scanhead", head, "scan", form / "head-colour.glb")
    step("Head: turning the face sliders to it", "scanhead", head, "fit", pic / "bald.png")
    step("Head: eyes, teeth, tongue and 52 face shapes onto it, and 710 mouth poses tested", "scanhead", head, "carry")
    photo(cuts / "head.png", at / "photos/head")
    step("Head: painting the front", "scanhead", head, "paint", at / "photos/head/front.png")

    step("Body: rough form", "generate", form / "body.glb", "--front", cuts / "front.png", "--back", cuts / "back.png", "--seed", seed, "--colour", "--fine", "0")
    step("Body: seen from its sides", "turn", form / "body-coarse.glb", pic)
    medium = "3D character render" if s["drawn"] else "photograph"
    what = f"Turn the rough 3D render in image 1 into a clean, sharp {medium} of {clothes(s)}, seen from exactly the same side as in image 1. Keep the outline, the pose, the size, the position of the arms, hands, legs and feet exactly as in image 1. Plain white background, soft even light, no shadow on the ground."
    jobs = [{"out": str(pic / f"{k}.png"), "like": [str(pic / f"{k}-rough.png")], "size": [1024, 1536], "seed": 1, "prompt": what} for k in ("left", "right")]
    jobs += [{"out": str(pic / f"{k}-clay.png"), "like": [str(pic / f"{k}.png")], "size": [1024, 1536], "seed": 1, "prompt": sculpted(pic)} for k in ("left", "right")]
    draw("Painting the other sides of head and body", at / "sides", jobs + json.loads((head / "jobs.json").read_text()))
    step("Separating the backgrounds", "matte", *[x for n in ("left", "right") for x in (pic / f"{n}.png", pic / f"{n}-cut.png")])
    for k in ("left", "right"):
        cut(pic / f"{k}.png", pic / f"{k}-cut.png", cuts / f"{k}.png")
        cut(pic / f"{k}-clay.png", pic / f"{k}-cut.png", cuts / f"{k}-clay.png")
    names = [j["out"] for j in json.loads((head / "jobs.json").read_text())]
    step("Head: painting it all round", "scanhead", head, "paint", at / "photos/head/front.png", *[f"{Path(n).stem}={n}" for n in names])

    views = [x for k in ("front", "left", "back", "right") for x in (f"--{k}", cuts / f"{k}.png")]
    relief = [x for k in ("front", "left", "back", "right") for x in (f"--relief-{k}", cuts / f"{k}-clay.png")]
    step("Body: form from four sides", "generate", form / "body4.glb", *views, "--seed", seed, "--colour", "--fine", "0")
    step("Body: fine form with Direct3D-V3", "generate", form / "body4.glb", *views, *relief, "--coarse", form / "body4-coarse.glb", "--fine", "1024", "--seed", seed)
    step("Body: colour onto the fine form", "raw", "tint", form / "body4.glb", form / "body4-coarse.glb", form / "body-colour.glb")
    step("Body: closing the surface", "solid", form / "body-colour.glb", form / "body-solid.glb", "1024")
    step("Body: under the head, joints found, hands sculpted", "body", body, "place", form / "body-solid.glb", head, cuts / "front.png")
    # what the painter is told of body and hair
    keep = f" Keep {', '.join(marked)} exactly as they are." if (marked := asked.marks(s["asked"], face=False)) else ""
    ask = {"ask": f"Turn this 3D render into a sharp high-resolution {medium} of {clothes(s)}, VIEW. Keep the exact outline, pose, size and position of everything. Repair smears and patches into clean natural skin{' and plain smooth cloth' if s['worn'] else ''}, in the same colours.{keep} Flat even studio light, no shadows, plain white background."} if s["base"] else {}
    (body / "look.json").write_text(json.dumps({**ask, "materials": [*([[GREY, 0.9]] if s["base"] else CLOTH), [look["tone"], 0.5], [hexa([int(look["tone"][i : i + 2], 16) * 0.85 for i in (1, 3, 5)]), 0.52]], "what": clothes(s)}))
    # words like "brown" leave the shade open, and the painter then takes a lighter one than the portrait has
    light = np.mean([int(look["hairColor"][i : i + 2], 16) for i in (1, 3, 5)]) / 255
    shade = next(name for most, name in ((0.09, "almost black"), (0.19, "very dark"), (0.32, "dark"), (0.55, "medium"), (2, "light")) if light < most)
    ask = f"Turn this 3D render into a sharp high-resolution {medium} of a {s['noun']} with {s['hair']}, VIEW, close-up of the head. Keep the exact outline of the hair, its pose, size and position. The hair is made of thousands of fine separate clean strands, natural and matte, {shade} in shade, exactly as {'dark' if light < 0.32 else 'light'} as in the 3D render, in the same cut, with the same waves, curls and direction as in the 3D render, no gel, no shine. Flat even studio light, no shadows, plain white background."
    (hair / "look.json").write_text(json.dumps({"ask": ask}))
    if not s["bald"]:
        step("Hair: form with Pixal3D", "generate", form / "hair.glb", "--front", cuts / "hair.png", "--seed", seed, "--colour", "--fine", "0")
        step("Hair: closing the surface", "solid", form / "hair-coarse.glb", form / "hair-solid.glb", "1024", "plug")
        step("Hair: seen from all sides", "strands", hair, "see", form / "hair-solid.glb")


def photo(cutout, folder, **more):
    """The very squares the 3D model was shown, larger, for the painter."""
    from generate import squared

    folder.mkdir(parents=True, exist_ok=True)
    squared({"front": cutout, **more}, folder, side=2048, clear=True)


def paint(at, job):
    body, hair, head, cuts, shots = at / "body", at / "hair", at / "head", at / "cuts", at / "photos"
    hairy = (hair / "jobs.json").exists()
    # the 3D model saw the figure's four sides in squares of one size
    photo(cuts / "front.png", shots / "body", **{k: cuts / f"{k}.png" for k in ("left", "back", "right")})
    known = [f"front={shots / 'body/front.png'}", f"back={shots / 'body/back.png'}"]
    step("Painting the body", "body", body, "paint", body / "look.json", *known)
    jobs = json.loads((body / "jobs.json").read_text())
    step("Hands: seen from all sides", "hands", body, "show", head)
    fingers = json.loads((body / "hand-jobs.json").read_text())
    draw("Painting the other sides of body, hands and hair", at / "sides", jobs + fingers + (json.loads((hair / "jobs.json").read_text()) if hairy else []))
    step("Painting the body all round", "body", body, "paint", body / "look.json", *known, *[f"{Path(j['out']).stem}={j['out']}" for j in jobs])
    step("Hands: painting them", "hands", body, "paint", head, *[f"{Path(j['out']).stem.removeprefix('hand-')}={j['out']}" for j in fingers])
    if hairy:
        for k in ("hair", "hair-green"):
            photo(cuts / f"{k}.png", shots / k)
        step("Hair: strand by strand", "strands", hair, "grow", head, shots / "hair/front.png", shots / "hair-green/front.png")
    grown = (hair / "cards.npz").exists()
    step("Putting head, hair and body together", "body", body, "join", head, at / "stored", job.get("texture") or 4096, *([hair] if grown else []))


def check(at, job):
    step("Reading the finished file back: bones, face shapes and 710 mouth poses", "check_person", job["glb"], at / "stored", at / "facts.json")


if __name__ == "__main__":
    task = json.loads(Path(sys.argv[2]).read_text())
    checked(task)
    folder = Path(task["out"])
    folder.mkdir(parents=True, exist_ok=True)
    {"forms": forms, "paint": paint, "check": check}[sys.argv[1]](folder, task)
