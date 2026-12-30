"""gen3d/person.py without any model: what the worker refuses by itself, whom it dresses, and what the pictures are asked for."""

import json
import subprocess
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).parent
PY = HERE.parent / "py/gen3d"
sys.path.insert(0, str(PY))
# the wording needs none of these; a computer without the Local method has none of them
fakes = {"numpy": {}, "PIL": {"Image": None}, "strands": {"GREEN": "paint the hair green"}}
for name, inside in fakes.items():
    sys.modules[name] = types.ModuleType(name)
    vars(sys.modules[name]).update(inside)
import asked as wish  # noqa: E402
import base_body  # noqa: E402
import person  # noqa: E402

cases = json.loads((HERE / "base-body.cases.json").read_text(encoding="utf-8"))


def refusal(call):
    try:
        call()
    except SystemExit as e:
        return str(e)
    return None


# the worker decides as the engine does
for prompt, age, sex, kind, bare in cases["made"]:
    assert base_body.read(prompt) == {"age": age, "sex": sex, "kind": kind, "bare": bare}, (prompt, base_body.read(prompt))
    s = person.subject(prompt, False, True)
    said = person.clothes(s)
    if bare:
        assert s["base"] is True and not s["worn"] and person.BLANK in s["text"], prompt
    else:
        # a colour here is what body.py takes as cloth to be found on the body: no underwear, no character
        assert s["base"] == person.GREY and s["worn"] == person.BASE[sex] and s["worn"] in s["text"] and s["worn"] in said, prompt
        assert (" bra " in s["worn"]) == (sex == "woman"), prompt
    assert s["kind"] == kind and all(f"{age} years old" in x and "fully grown adult" in x for x in (s["who"], s["text"], said)), prompt
for why, prompts in cases["refused"].items():
    for prompt in prompts:
        assert why in (base_body.read(prompt).get("problem") or ""), (prompt, base_body.read(prompt))
        assert why in (refusal(lambda: person.subject(prompt, False, True)) or ""), prompt

# nobody's picture is undressed, and nothing is begun for a job that is refused, however the worker is started
with tempfile.TemporaryDirectory() as tmp:
    person.step = person.draw = lambda *a, **k: (_ for _ in ()).throw(AssertionError("something was started"))
    for more, why in (({"drawing": "a.png"}, "words only"), ({"photo": "a.png"}, "words only"), ({"sheet": {"body": {}}}, "words only"), ({"prompt": "a 16 year old man"}, "adults only"), ({"prompt": None}, "Say in a few words"), ({"prompt": "a man without garments"}, "Leave the clothes out")):
        job = {"prompt": "a 40 year old man", "base": True, "out": tmp + "/out", "glb": tmp + "/a.glb", **more}
        assert why in (refusal(lambda: person.forms(Path(tmp) / "out", job)) or ""), more
        assert not (Path(tmp) / "out").exists(), more
        (Path(tmp) / "job.json").write_text(json.dumps(job))
        start = f"import sys, types, runpy\nfor n in ('numpy', 'PIL'): sys.modules[n] = types.ModuleType(n)\nsys.modules['PIL'].Image = None\nsys.path.insert(0, {str(PY)!r})\n"
        for stage in ("forms", "paint", "check"):
            done = subprocess.run([sys.executable, "-I", "-B", "-c", start + f"sys.argv = ['person.py', {stage!r}, {tmp + '/job.json'!r}]\nrunpy.run_path({str(PY / 'person.py')!r}, run_name='__main__')"], capture_output=True, text=True)
            assert done.returncode and why in done.stderr and not (Path(tmp) / "out").exists(), (stage, more, done.stderr)

    # the sides of the body are carved by the words for the body, whether the hair was asked for after them or not
    asked = []
    person.draw = lambda label, folder, jobs: (asked.append(jobs), folder.mkdir(exist_ok=True), (folder / "batch.json").write_text(json.dumps(jobs)))
    for n, prompt in enumerate(("a 40 year old man with short grey hair", "a bald 40 year old man")):
        at = Path(tmp) / str(n)
        at.mkdir()
        person.pictures(at, {"prompt": prompt, "base": True}, person.subject(prompt, False, True))
        assert ("green" in asked[-1][-1]["prompt"]) == (n == 0)
        assert person.sculpted(at / "pictures").startswith("Turn this photograph into a matte white clay sculpture"), prompt
        for j in asked[-1]:
            if Path(j["out"]).stem in ("portrait", "bald", "front", "back"):
                assert "a fully grown adult with a mature adult face and adult proportions, 40 years old" in j["prompt"], j

# the words are followed: how strong, what on the skin, where, and what is said not to be there
build = lambda text: wish.read(text)["build"]  # noqa: E731
at = lambda text, kind="realistic": {k: [tuple(q) for q in m["at"]] for k, m in wish.read(text, kind)["marks"].items()}  # noqa: E731
scale = [build(f"a {w} man") for w in ("fat", "heavy", "tall", "athletic", "muscular", "very muscular")]
assert scale == sorted(scale) and len(set(scale)) == 6 and scale[2] == 0 and scale[0] == -1 and scale[-1] == 1, scale
assert build("a lean, muscular man") > build("a muscular man") > build("a slightly muscular man") > build("a lean man") > 0
for text in ("a man with a strong jaw and thin lips", "a woman with soft brown hair", "a man, not muscular", "a man wearing a heavy coat", "a man with a soft and gentle face"):
    assert build(text) == 0, (text, build(text))
assert at("a man with freckles and a scar on his left shoulder, no tattoos") == {"freckles": [("body", None)], "scars": [("shoulder", "left")]}
assert at("a woman with a scar on her left cheek and shoulder") == {"scars": [("face", "left"), ("shoulder", "left")]}
assert at("a man with a scarred face and tattooed forearms") == {"scars": [("face", None)], "tattoos": [("forearm", None)]}
assert at("a woman without freckles or scars, with a mole on her chin") == {"moles": [("face", None)]}
assert at("a scaly, leathery orc", "orc") == {"scaly": [("body", None)], "leathery": [("body", None)]}
assert not at("a man wearing scaly leathery armour") and not at("a woman with smooth skin, 60 years old") and not at("a 300 year old elf man", "elf") and not at("a man in a rough cloak")
assert wish.read("a man of 80")["marks"]["wrinkles"]["much"] > wish.read("a man of 55")["marks"]["wrinkles"]["much"] > 0 and not at("a man of 40")
# belly as mark location never triggers soft/heavy build; genuine belly build still does
for text in ("a man with a scar on the belly", "a man with a scar under the belly", "a man with a belly tattoo", "a man with a belly scar", "a man with a belly birthmark", "a man with a scarred belly"):
    got = wish.read(text)
    assert got["build"] == 0 and not got["round"], (text, got)
for text in ("a muscular man with a scar on the belly", "a muscular man with a scar across his belly", "a muscular man with a belly tattoo", "a muscular man with a belly birthmark", "a muscular man with freckles on his chest and belly"):
    got = wish.read(text)
    assert got["build"] == build("a muscular man") and not got["round"], (text, got)
assert at("a man with a belly tattoo") == {"tattoos": [("belly", None)]}
assert at("a woman with a scar under the left collarbone") == {"scars": [("chest", "left")]}
assert build("a man with a belly") == -0.6 and wish.read("a man with a belly")["round"]
# explicit wrinkle negation overrides age-derived default; rough face does not force whole-body wrinkles
for text in ("a man, 65 years old, no wrinkles", "a 70 year old woman without wrinkles", "an elderly man, not wrinkled", "a 65 year old man with rough skin, no wrinkles"):
    assert "wrinkles" not in wish.read(text)["marks"], (text, wish.read(text)["marks"])
for text in ("a man with a rough face", "a man with weathered cheeks"):
    assert "wrinkles" not in wish.read(text)["marks"], (text, wish.read(text)["marks"])
assert wish.read("a man with rough skin")["marks"]["wrinkles"]["much"] == 0.35
much = lambda text, k: wish.read(text)["marks"][k]["much"]  # noqa: E731
assert much("a very muscular man with freckles", "freckles") == 0.75 and much("a man covered in freckles", "freckles") == 1 == much("a man with lots of scars", "scars") and much("a man with a few scars", "scars") < 0.5
# and every picture is told
asked_ = []
person.draw = lambda label, folder, jobs: asked_.append({Path(j["out"]).stem: j["prompt"] for j in jobs})
for prompt in ("a tall man", "a very muscular man with freckles and a scar on his chest, black hair", "a wrinkled orc wearing a cloak"):
    person.pictures(Path("/nowhere"), {"prompt": prompt, "base": "cloak" not in prompt}, person.subject(prompt, False, "cloak" not in prompt))
plain, strong, old = asked_
assert "every muscle, collarbone" in plain["front-clay"] and "no wrinkles beyond" in plain["bald-clay"] and "Clearly" not in plain["front"]
assert "every single muscle" in strong["back-clay"] and "very muscular" in strong["back"] and "freckles" in strong["front"] and "scar on the chest" in strong["front"]
assert "scar" not in strong["portrait"] and "freckles" in strong["portrait"] and "black hair" in strong["portrait"], strong["portrait"]
assert "every wrinkle" in old["bald-clay"]
s = person.subject("a very muscular man with freckles wearing a vest")
assert "very muscular" in person.clothes(s) and "freckles" in person.clothes(s) and person.clothes(s).endswith("wearing a vest, bare hands")

assert wish.pictured("a scar on her left cheek and a mole") == "a pale healed scar on her cheek on the right side of the picture and a mole"
assert wish.pictured("an old scar on the right shoulder") == "an old scar on the shoulder on the left side of the picture"
assert wish.pictured("a man with short hair, left-handed") == "a man with short hair, left-handed"

# a character with clothes is as it was
s = person.subject("a woman with an orc scar wearing a red coat")
assert s["base"] is False and s["worn"] == "a red coat" and "grown" not in s["text"]
print("person: ok")
