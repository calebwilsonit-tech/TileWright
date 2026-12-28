"""Cuts the subject out of pictures: BiRefNet (MIT). `python matte.py in.png out.png [in2 out2 …]` writes RGBA with clean edge colours."""

import os
import sys
from pathlib import Path

os.environ.setdefault("HF_HUB_OFFLINE", "1")
import numpy as np
import torch
from PIL import Image

HOME = Path(os.environ["TW_GEN3D"])


def cut(jobs, size=1024):
    from scipy.ndimage import distance_transform_edt
    from transformers import AutoModelForImageSegmentation

    # its model code is the publisher's own file at the pinned revision, read through before use (no network, no pickles)
    net = AutoModelForImageSegmentation.from_pretrained(HOME / "models/birefnet", trust_remote_code=True, use_safetensors=True).cuda().half().eval()
    mean, std = torch.tensor([0.485, 0.456, 0.406]).view(3, 1, 1), torch.tensor([0.229, 0.224, 0.225]).view(3, 1, 1)
    for src, out in jobs:
        im = Image.open(src).convert("RGB")
        x = torch.from_numpy(np.asarray(im.resize((size, size), Image.LANCZOS)).copy()).permute(2, 0, 1) / 255
        with torch.no_grad():
            a = net(((x - mean) / std)[None].cuda().half())[-1].sigmoid()[0, 0].float().cpu().numpy()
        a = np.asarray(Image.fromarray((a * 255).astype(np.uint8)).resize(im.size, Image.LANCZOS)) / 255.0
        rgb = np.asarray(im).copy()
        near = distance_transform_edt(a < 0.95, return_distances=False, return_indices=True)  # the backdrop's colour does not stay on the edge
        rgb = np.where((a < 0.95)[..., None], rgb[tuple(near)], rgb)
        Image.fromarray(np.dstack([rgb, (np.clip((a - 0.03) / 0.94, 0, 1) * 255).astype(np.uint8)])).save(out)
    del net
    torch.cuda.empty_cache()


if __name__ == "__main__":
    a = sys.argv[1:]
    cut(list(zip(a[::2], a[1::2])))
