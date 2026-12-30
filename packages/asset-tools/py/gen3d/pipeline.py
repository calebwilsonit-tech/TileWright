"""One child at a time. Each step returns all VRAM and RAM before the next process starts."""
import json
from pathlib import Path
import subprocess
import sys


ORBIT = {
    "left": "Exact left side profile, camera square to the side at mid-height. The front points LEFT on the page.",
    "back": "Straight-on rear view at mid-height. The back faces the camera with symmetrical perspective. Features attached to the front are hidden behind the object.",
    "right": "Exact right side profile at mid-height. Keep the supplied side profile's orientation with the front pointing RIGHT on the page, matching the front view's proportions and colours. Make any mirrored markings read normally.",
}
STUDIO = "One complete object, centred, entirely visible, detailed volumetric 3D render, even neutral studio light, plain white background, no floor, no cast shadow."


def step(label, script, *args):
    print(label, flush=True)
    subprocess.run([sys.executable, "-E", "-s", "-u", script + ".py", *args], check=True)


def prepare_front(drawing, front_path, cut_path):
    """Use a supplied drawing directly as front.png; preserve its alpha cutout if it already has one."""
    import numpy as np
    from PIL import Image
    from scipy.ndimage import distance_transform_edt

    rgba = Image.open(drawing).convert("RGBA")
    bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
    Image.alpha_composite(bg, rgba).convert("RGB").save(front_path)
    arr = np.asarray(rgba)
    alpha = arr[..., 3]
    transparent = alpha < 128
    opaque = alpha >= 128
    if transparent.mean() > 0.01 and opaque.mean() > 0.01:
        near = distance_transform_edt(alpha < 242, return_distances=False, return_indices=True)
        rgb = np.where((alpha < 242)[..., None], arr[..., :3][tuple(near)], arr[..., :3])
        Image.fromarray(np.dstack([rgb, alpha])).save(cut_path)
        return True
    return False


def references(job, seed):
    drawing = job.get("drawing")
    prompt_text = (job.get("prompt") or "").strip()
    drawing_only = bool(drawing) and not prompt_text
    prompt = prompt_text or "Recreate exactly this subject, preserving the colours and silhouette."
    if drawing and prompt_text:
        prompt += " Use the reference drawing's style and colour palette for this new subject."
    if job["kind"] == "character":
        front = {"out": "front.png",
                 "prompt": (prompt + " An adult humanoid standing in a symmetric A pose, straight legs, feet apart, arms away from torso, hands open, high collar. "
                            "Single complete object, front view, centred, entirely visible, detailed volumetric 3D render, even studio light, white background, no floor, no shadow."),
                 "seed": seed, "like": [drawing] if drawing else []}
        return [front]
    front = None if drawing_only else {
        "out": "front.png",
        "prompt": f"{prompt} Straight-on front view at the object's mid-height. {STUDIO}",
        "seed": seed,
        "like": [drawing] if drawing else [],
    }
    subject = prompt_text or "The object shown in the input pictures."
    other = []
    for i, (side, direction) in enumerate(ORBIT.items(), 1):
        # Give the editor the front view plus a mirrored left profile for the right side so proportions and colours match.
        reference = ["front.png"] if side == "left" else ["front.png", "left.png"]
        other.append({"out": f"{side}.png", "seed": seed + i, "like": reference,
                      "mirror_like": ["left.png"] if side == "right" else [],
                      "prompt": (f"{direction} Show the exact same object in a 3D model turnaround. "
                                 f"{subject} Preserve its design, proportions, materials and colours. "
                                 f"Only show parts and markings visible from this angle. {STUDIO}")})
    return other if front is None else [front, *other]


def make(job):
    person = job["kind"] == "character"
    seed = str(job.get("seed", 1))
    jobs = references(job, int(seed))
    Path("picture.json").write_text(json.dumps(jobs))
    sides = ("front",) if person else ("front", *ORBIT)
    cuts = {side: f"{side}-cut.png" for side in sides}
    orbit = [arg for side in sides for arg in (f"--{side}", cuts[side])]
    front_cut_ready = False
    if not person and job.get("drawing") and not (job.get("prompt") or "").strip():
        front_cut_ready = prepare_front(job["drawing"], Path("front.png"), Path(cuts["front"]))
    if jobs:
        step("1/6 Drawing the subject with FLUX" if person else "1/6 Drawing a turnaround with FLUX", "picture", "--batch", "picture.json")
    matte_sides = [side for side in sides if not (side == "front" and front_cut_ready)]
    if matte_sides:
        step("2/6 Separating the backgrounds", "matte", *(arg for side in matte_sides for arg in (f"{side}.png", cuts[side])))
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
