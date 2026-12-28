"""One child at a time. Each step returns all VRAM and RAM before the next process starts."""
import json
from pathlib import Path
import subprocess
import sys


def step(label, script, *args):
    print(label, flush=True)
    subprocess.run([sys.executable, "-E", "-s", "-u", script + ".py", *args], check=True)


def make(job):
    person = job["kind"] == "character"
    drawing = job.get("drawing")
    prompt = job.get("prompt") or "Recreate exactly this subject, preserving the colours and silhouette."
    if drawing and job.get("prompt"):
        prompt += " Use the reference drawing's style and colour palette for this new subject."
    pose = ("An adult humanoid standing in a symmetric A pose, straight legs, feet apart, arms away from torso, hands open, high collar. "
            if person else "")
    prompt += " " + pose + "Single complete object, front view, centred, entirely visible, detailed volumetric 3D render, even studio light, white background, no floor, no shadow."
    seed = str(job.get("seed", 1))
    Path("picture.json").write_text(json.dumps([{"out": "front.png", "prompt": prompt, "seed": int(seed), "like": [drawing] if drawing else []}]))
    step("1/6 Drawing the subject with FLUX", "picture", "--batch", "picture.json")
    step("2/6 Separating the background", "matte", "front.png", "cut.png")
    step("3/6 Building the coloured Pixal3D form", "generate", "form.glb", "--front", "cut.png", "--seed", seed, "--colour", "--fine", "0")
    step("4/6 Refining with Direct3D-V3", "generate", "fine.glb", "--front", "cut.png", "--seed", seed, "--coarse", "form-coarse.glb", "--fine", "1024")
    step("5/6 Closing the surface", "solid", "fine.glb", "solid.glb", "768")
    step("6/6 Transferring colour", "raw", "tint", "solid.glb", "form-coarse.glb", "painted.glb")
    step("Scaling the model", "level", "painted.glb", job["out"], str(1.8 if person else job.get("height", 1)), *(["standing"] if person else []))


if __name__ == "__main__":
    make(json.loads(Path(sys.argv[1]).read_text()))
