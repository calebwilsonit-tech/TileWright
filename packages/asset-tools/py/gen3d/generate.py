"""Pictures of something to a detailed 3D surface, on an 8 GB card.

    python generate.py out.glb --front a.png [--left b.png --back c.png --right d.png] [--fine 1024|1536|0] [--relief a-clay.png …] [--coarse mesh.glb]

    1 coarse   Pixal3D (MIT, TencentARC; TRELLIS.2 underneath) makes the whole thing from one to four pictures
    2 fine     Direct3D-V3 1.1 (MIT, DreamTech) carves the detail the pictures show into that surface, at 512, then 1024, then 1536 steps
               across. Its pictures may be plain-clay or relief versions of the same views, which it reads best ("--relief-front" …)

Pictures are cut-outs (RGBA) on nothing. Both models look through Meta's DINOv3 (its own licence: commercial use allowed, no military,
weapons, nuclear or spying uses)."""

import argparse
import json
import shutil
import tempfile
from pathlib import Path

from comfy import Comfy, ComfyJobError, Graph

SIDES = ("front", "left", "back", "right")


def squared(path, folder, side=1024, room=1.1, clear=False):
    """The cut-outs of one set of views are put in equal squares with the same scale, which the coarse model needs."""
    from PIL import Image

    ims = {k: Image.open(p).convert("RGBA") for k, p in path.items()}
    boxes = {k: im.getchannel("A").point(lambda a: 255 * (a > 8)).getbbox() for k, im in ims.items()}
    if missing := [k for k, box in boxes.items() if not box]:
        raise ValueError("No foreground in the " + ", ".join(missing) + " reference image")
    out = {}
    tall = max(b[3] - b[1] for b in boxes.values())
    for k, im in ims.items():
        l, t, r, b = boxes[k]
        cut = im.crop((l, t, r, b))
        cut = cut.resize((max(1, round(cut.width * tall / cut.height)), tall), Image.LANCZOS)  # every view is as tall as the front
        out[k] = cut
    size = max(max(c.size) for c in out.values()) * room
    for k, cut in out.items():
        s = side / size
        cut = cut.resize((max(1, round(cut.width * s)), max(1, round(cut.height * s))), Image.LANCZOS)
        im = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        im.paste(cut, ((side - cut.width) // 2, (side - cut.height) // 2))
        f = Path(folder) / f"{k}.png"
        if clear:  # for the painter: with its outline
            im.save(f)
            out[k] = f
            continue
        rgb = Image.new("RGB", im.size, (0, 0, 0))
        rgb.paste(im, mask=im.getchannel("A"))
        rgb.save(f)
        out[k] = f
    return out


def coarse(g, c, views, seed, up=1024, colour=False):
    model = g.UNETLoader(unet_name="pixal3d_multiview_int8_convrot.safetensors", weight_dtype="default")
    vae = g.VAELoader(vae_name="trellis_2_shape_vae_bf16.safetensors")
    eyes = g.CLIPVisionLoader(clip_name="dino_v3_L_naf_fp32.safetensors")
    pic = {k: g.LoadImage(image=c.give(p)) for k, p in views.items()}
    seen = g.TilewrightViews(clip_vision_model=eyes, fov=20.0, **pic)
    first = g.ModelSamplingSD3(model=g.RescaleCFG(model=g.CFGOverride(model=model, cfg=1.0, start_percent=0.667, end_percent=1.0), multiplier=0.7), shift=5.0)
    shape = g.RescaleCFG(model=g.CFGOverride(model=model, cfg=1.0, start_percent=0.769, end_percent=1.0), multiplier=0.5)
    sample = lambda m, p, n, l, steps, cfg, sch, s: g.KSampler(model=m, positive=p, negative=n, latent_image=l, seed=s, steps=steps, cfg=cfg, sampler_name="euler", scheduler=sch, denoise=1.0)  # noqa: E731
    blocks = g.VaeDecodeStructureTrellis2(samples=sample(first, seen[0], seen[1], g.EmptyTrellis2LatentStructure(batch_size=1), 12, 7.5, "normal", seed), vae=vae, resolution="32")
    a = g.Trellis2ShapeStage(positive=seen[0], negative=seen[1], voxel=blocks)
    condition = a
    latent = sample(shape, a[0], a[1], a[2], 20, 7.5, "normal", seed + 1)
    if up > 512:
        condition = g.Trellis2UpsampleStage(positive=a[0], negative=a[1], shape_latent=latent, vae=vae, target_resolution=up)
        latent = sample(shape, condition[0], condition[1], condition[2], 12, 7.5, "simple", seed + 1)
    mesh = g.VaeDecodeShapeTrellis(samples=latent, vae=vae)
    paint = None
    if colour:
        t = g.Trellis2TextureStage(positive=condition[0], negative=condition[1], shape_latent=latent)
        paint = g.VaeDecodeTextureTrellis(samples=sample(model, t[0], t[1], t[2], 12, 1.0, "normal", seed + 2), vae=g.VAELoader(vae_name="trellis_2_texture_vae_bf16.safetensors"), shape_subdivides=mesh[1])
    return mesh[0], paint


def closed(g, mesh, detail=512):
    return g.RemeshMesh(mesh=mesh, resolution=detail, sign_mode="solid", sign_mode__fill=20.0, sign_mode__qef=False, band=1.0, project_back=0.0, fix_poles=False, smooth_iters=2, drop_small_components=0.01, precluster_max_verts=20000000)


def fine(g, c, mesh, cutouts, seed, top=1024, steps=15, cfg=4.0):
    """`cutouts`: RGBA pictures by side; `mesh` already stands like the front one."""
    eyes = g.CLIPVisionLoader(clip_name="dino_v3_vit_h_bf16.safetensors")
    given = {}
    for k, p in cutouts.items():
        im = g.LoadImage(image=c.give(p))
        given[f"{k}_image"], given[f"{k}_mask"] = im[0], g.InvertMask(mask=im[1])
    seen, latent = g.Direct3DV3Conditioning(clip_vision=eyes, resolution="512", mesh=mesh, **given), None
    for size in (s for s in (512, 1024, 1536) if s <= top):
        if latent is not None:
            seen = g.Direct3DV3UpsampleStage(positive=seen[0], samples=latent, resolution=str(size))
        model = g.CFGOverride(model=g.UNETLoader(unet_name=f"direct3d_v3_1.1_{size}_bf16.safetensors", weight_dtype="default"), cfg=cfg, start_percent=0.1, end_percent=0.9)
        latent = g.KSampler(model=model, positive=seen[0], negative=seen[1], latent_image=seen[2], seed=seed, steps=steps, cfg=1.0, sampler_name="lcm", scheduler="simple", denoise=1.0)
    return g.Direct3DV3Decode(samples=latent)


def with_decode_fallback(resolution, build):
    """Reopen the model process on retry so the failed GPU allocations and cache are released."""
    try:
        return build(resolution), resolution
    except ComfyJobError as err:
        if not err.gpu_oom or resolution <= 512:
            raise
        print(f"{err.summary.splitlines()[0]}\nRetrying at the native 512 stage with the same references and seed.", flush=True)
    return build(512), 512


def make(out, views, relief=None, rough=None, top=1024, seed=1, colour=False, up=1024):
    out, facts = Path(out), {}
    out.parent.mkdir(parents=True, exist_ok=True)
    if rough is None:
        rough = out.with_name(out.stem + "-coarse.glb")
        with tempfile.TemporaryDirectory() as tmp:
            framed = squared(views, tmp)

            def build(resolution):
                with Comfy() as c:
                    g = Graph()
                    mesh, paint = coarse(g, c, framed, seed, resolution, colour)
                    if paint:
                        mesh = g.PaintMesh(mesh=mesh, voxel_colors=paint)
                    keep = g.SaveGLB(mesh=mesh, filename_prefix="coarse")
                    files, info = c.run(g)
                    shutil.copyfile(files[keep.name][0], rough)
                    return info

            facts["coarse"], up = with_decode_fallback(up, build)
    if top:
        def refine(resolution):
            with Comfy() as c:
                g = Graph()
                mesh = g.Get3DComponents(model_3d=g.Load3DAdvanced(model_file=c.give(rough, "3d/"), viewport_state={}, width=512, height=512))
                keep = g.SaveGLB(mesh=fine(g, c, closed(g, mesh), relief or views, seed, resolution), filename_prefix="fine")
                files, info = c.run(g)
                shutil.copyfile(files[keep.name][0], out)
                return info

        facts["fine"], top = with_decode_fallback(top, refine)
    out.with_suffix(".json").write_text(json.dumps({"views": {k: str(v) for k, v in views.items()}, "relief": {k: str(v) for k, v in (relief or {}).items()}, "seed": seed, "top": top, "up": up, **facts}, indent=1))
    return facts


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("out")
    for s in SIDES:
        p.add_argument(f"--{s}"), p.add_argument(f"--relief-{s}")
    p.add_argument("--coarse"), p.add_argument("--fine", type=int, choices=(0, 512, 1024, 1536), default=1024)
    p.add_argument("--seed", type=int, default=1), p.add_argument("--colour", action="store_true")
    p.add_argument("--up", type=int, choices=(512, *range(1024, 2049, 128)), default=1024)
    a = vars(p.parse_args())
    pick = lambda pre: {s: a[f"{pre}{s}"] for s in SIDES if a.get(f"{pre}{s}")}  # noqa: E731
    print(make(a["out"], pick(""), pick("relief_") or None, a["coarse"], a["fine"], a["seed"], a["colour"], a["up"]))
