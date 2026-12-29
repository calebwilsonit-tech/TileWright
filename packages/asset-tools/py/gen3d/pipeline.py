"""One child at a time. Each step returns all VRAM and RAM before the next process starts."""
import json
from pathlib import Path
import subprocess
import sys


ORBIT = {
    "left": "Exact left side profile, camera square to the side at mid-height. The front points LEFT on the page.",
    "back": "Straight-on rear view at mid-height. The back faces the camera with symmetrical perspective. Features attached to the front are hidden behind the object.",
    "right": "Exact right side profile at mid-height. Keep the supplied camera and orientation, with the front pointing RIGHT on the page. Make any mirrored markings read normally.",
}
STUDIO = "One complete object, centred, entirely visible, detailed volumetric 3D render, even neutral studio light, plain white background, no floor, no cast shadow."


def step(label, script, *args):
    print(label, flush=True)
    subprocess.run([sys.executable, "-E", "-s", "-u", script + ".py", *args], check=True)


def references(job, seed):
    drawing = job.get("drawing")
    prompt = job.get("prompt") or "Recreate exactly this subject, preserving the colours and silhouette."
    if drawing and job.get("prompt"):
        prompt += " Use the reference drawing's style and colour palette for this new subject."
    front = {"out": "front.png", "prompt": f"{prompt} Straight-on front view at the object's mid-height. {STUDIO}",
             "seed": seed, "like": [drawing] if drawing else []}
    if job["kind"] == "character":
        front["prompt"] = (prompt + " An adult humanoid standing in a symmetric A pose, straight legs, feet apart, arms away from torso, hands open, high collar. "
                           "Single complete object, front view, centred, entirely visible, detailed volumetric 3D render, even studio light, white background, no floor, no shadow.")
        return [front]
    subject = job.get("prompt") or "The object shown in the input pictures."
    other = []
    for i, (side, direction) in enumerate(ORBIT.items(), 1):
        # Give the editor the target orientation. With an unflipped profile it often draws the same side twice.
        reference = {"left": ["front.png"], "right": ["left.png"]}.get(side, ["front.png", "left.png"])
        other.append({"out": f"{side}.png", "seed": seed + i, "like": reference,
                      "mirror_like": side == "right",
                      "prompt": (f"{direction} Show the exact same object in a 3D model turnaround. "
                                 f"{subject} Preserve its design, proportions, materials and colours. "
                                 f"Only show parts and markings visible from this angle. {STUDIO}")})
    return [front, *other]


def make(job):
    person = job["kind"] == "character"
    seed = str(job.get("seed", 1))
    Path("picture.json").write_text(json.dumps(references(job, int(seed))))
    sides = ("front",) if person else ("front", *ORBIT)
    cuts = {side: f"{side}-cut.png" for side in sides}
    orbit = [arg for side in sides for arg in (f"--{side}", cuts[side])]
    step("1/6 Drawing the subject with FLUX" if person else "1/6 Drawing a turnaround with FLUX", "picture", "--batch", "picture.json")
    step("2/6 Separating the backgrounds", "matte", *(arg for side in sides for arg in (f"{side}.png", cuts[side])))
    step("3/6 Building the coloured Pixal3D form", "generate", "form.glb", *orbit, "--seed", seed, "--colour", "--fine", "0")
    step("4/6 Refining with Direct3D-V3", "generate", "fine.glb", *orbit, "--seed", seed, "--coarse", "form-coarse.glb", "--fine", "1024")
    step("5/6 Closing the surface", "solid", "fine.glb", "solid.glb", "768")
    if person:
        step("6/6 Transferring colour", "raw", "tint", "solid.glb", "form-coarse.glb", "painted.glb")
        step("Scaling the model", "level", "painted.glb", job["out"], "1.8", "standing")
    else:
        step("6/6 Projecting the reference colours", "object_paint", "solid.glb", "form-coarse.glb", "painted.glb", *cuts.values())
        step("Scaling the model", "level", "painted.glb", job["out"], str(job.get("height", 1)))


if __name__ == "__main__":
    make(json.loads(Path(sys.argv[1]).read_text()))
