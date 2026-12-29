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

# a character with clothes is as it was
s = person.subject("a woman with an orc scar wearing a red coat")
assert s["base"] is False and s["worn"] == "a red coat" and "grown" not in s["text"]
print("person: ok")
