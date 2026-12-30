"""Words, or words and pictures, to a picture, on an 8 GB card: FLUX.2 klein 4B (Apache-2.0, weights and text encoder).

    python picture.py out.png "what to draw" [--like ref1.png ref2.png] [--size 1024 1024] [--seed 1] [--steps 4]
    python picture.py --batch jobs.json      # [{"out":…, "prompt":…, "like":[…], "size":[w,h], "seed":n}, …]

The text encoder (8 GB) and the painter (8 GB) are never in memory together, and each visits the card a layer at a time, so nothing is
squeezed to fewer bits."""

import argparse
import gc
import hashlib
import json
import os
import time
from pathlib import Path

os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

from PIL import Image, ImageOps


def _paths():
    home = Path(os.environ["TW_GEN3D"])
    return home / "models/flux2-klein-4b", home / "cache/words"


def load_references(job):
    """Load conditioning images for a job, mirroring all or only the explicitly named references."""
    mirror = job.get("mirror_like")
    like = []
    for p in job.get("like", []):
        im = Image.open(p).convert("RGB")
        if mirror is True or (isinstance(mirror, list) and p in mirror):
            im = ImageOps.mirror(im)
        like.append(im)
    return like


def clean():
    import torch

    gc.collect()
    torch.cuda.empty_cache()


def encode(prompts):
    """Each prompt's meaning, kept on disk so the same words are read only once."""
    import torch
    from diffusers import Flux2KleinPipeline
    from diffusers.hooks import apply_group_offloading

    model, words = _paths()
    gpu = torch.device("cuda")
    words.mkdir(parents=True, exist_ok=True)
    where = {p: words / f"{hashlib.sha256(p.encode()).hexdigest()[:24]}.safetensors" for p in prompts}
    missing = [p for p in where if not where[p].exists()]
    from safetensors.torch import load_file, save_file

    if missing:
        from transformers import AutoTokenizer, Qwen3ForCausalLM

        enc = Qwen3ForCausalLM.from_pretrained(model / "text_encoder", dtype=torch.bfloat16, use_safetensors=True)
        apply_group_offloading(enc, onload_device=gpu, offload_type="leaf_level")
        pipe = Flux2KleinPipeline.from_pretrained(model, transformer=None, vae=None, text_encoder=enc, tokenizer=AutoTokenizer.from_pretrained(model / "tokenizer"))
        for p in missing:
            with torch.no_grad():
                e = pipe.encode_prompt(prompt=p, device=gpu)[0]
            save_file({"e": e.cpu().contiguous()}, where[p])
        del pipe, enc
        clean()
    return {p: load_file(where[p])["e"] for p in where}


def draw(jobs):
    import torch
    from diffusers import AutoencoderKLFlux2, Flux2KleinPipeline, Flux2Transformer2DModel
    from diffusers.hooks import apply_group_offloading

    model, _ = _paths()
    gpu = torch.device("cuda")
    clock = time.time()
    torch.cuda.reset_peak_memory_stats()
    meaning = encode([j["prompt"] for j in jobs])
    print(f"picture: words read in {time.time() - clock:.0f} s")
    painter = Flux2Transformer2DModel.from_pretrained(model / "transformer", torch_dtype=torch.bfloat16, use_safetensors=True)
    apply_group_offloading(painter, onload_device=gpu, offload_type="block_level", num_blocks_per_group=1, use_stream=True, low_cpu_mem_usage=True)
    vae = AutoencoderKLFlux2.from_pretrained(model / "vae", torch_dtype=torch.bfloat16, use_safetensors=True).to(gpu)
    vae.enable_tiling()
    pipe = Flux2KleinPipeline.from_pretrained(model, transformer=painter, vae=vae, text_encoder=None, tokenizer=None)
    pipe.set_progress_bar_config(disable=True)
    for j in jobs:
        start = time.time()
        like = load_references(j)
        w, h = j.get("size", (1024, 1024))
        im = pipe(prompt_embeds=meaning[j["prompt"]].to(gpu, torch.bfloat16), image=like or None, width=w, height=h, guidance_scale=1.0, num_inference_steps=j.get("steps", 4), generator=torch.Generator("cpu").manual_seed(j.get("seed", 1))).images[0]
        Path(j["out"]).parent.mkdir(parents=True, exist_ok=True)
        im.save(j["out"])
        print(f"picture: {j['out']} {time.time() - start:.1f} s, peak {torch.cuda.max_memory_allocated() / 1e9:.2f} GB", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("out", nargs="?"), p.add_argument("prompt", nargs="?")
    p.add_argument("--batch"), p.add_argument("--like", nargs="*", default=[]), p.add_argument("--size", type=int, nargs=2, default=(1024, 1024))
    p.add_argument("--seed", type=int, default=1), p.add_argument("--steps", type=int, default=4)
    a = p.parse_args()
    draw(json.loads(Path(a.batch).read_text()) if a.batch else [vars(a)])
