"""Install only the engine's pinned Linux pipeline. No project files, tokens or user-supplied URLs."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent


def fetch(root, item, progress=print, request=urllib.request.urlopen):
    dest = root / item["path"]
    dest.parent.mkdir(parents=True, exist_ok=True)
    partial = dest.with_name(dest.name + ".part")
    size = item["size"]

    def valid(file):
        if not file.exists() or file.stat().st_size != size:
            return False
        with file.open("rb") as stream:
            digest = hashlib.sha256()
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
            return digest.hexdigest() == item["sha256"]

    if valid(dest):
        progress(f"Verified {item['path']}")
        return
    offset = partial.stat().st_size if partial.exists() else 0
    if offset < size:
        headers = {"Range": f"bytes={offset}-"} if offset else {}
        with request(urllib.request.Request(item["url"], headers=headers), timeout=120) as response:
            if response.status == 200:
                offset = 0
            elif response.status != 206 or not response.headers.get("Content-Range", "").startswith(f"bytes {offset}-"):
                raise ValueError("Invalid download range")
            with partial.open("ab" if offset else "wb") as out:
                last = -1
                while data := response.read(1024 * 1024):
                    if out.tell() + len(data) > size:
                        raise ValueError("Download larger than expected")
                    out.write(data)
                    percent = out.tell() * 100 // size
                    if percent != last:
                        progress(f"{item['path']} {percent}%")
                        last = percent
    if partial.stat().st_size < size:
        raise ValueError("Download interrupted. Resume to continue.")
    if not valid(partial):
        partial.unlink()
        raise ValueError(f"SHA-256 mismatch for {item['path']}. Resume to retry.")
    partial.replace(dest)


def install(root):
    items = json.loads((HERE / "manifest.json").read_text())
    for item in items[:2]:
        fetch(root, item)
    print("Setting up the private Python environment")
    uv = root / "uv"
    with zipfile.ZipFile(root / "uv.whl") as wheel:
        script, = [s for s in wheel.namelist() if s.endswith("/scripts/uv")]
        with wheel.open(script) as src, uv.open("wb") as dest:
            shutil.copyfileobj(src, dest)
    uv.chmod(0o700)
    env = dict(os.environ, UV_CACHE_DIR=str(root / "cache/uv"), UV_PYTHON_INSTALL_DIR=str(root / "python"),
               UV_CONCURRENT_DOWNLOADS="1", UV_HTTP_TIMEOUT="900", UV_NO_CONFIG="1")
    python = root / "venv/bin/python"
    if not python.exists():
        subprocess.run([uv, "venv", "--managed-python", "--python", "3.12.16", root / "venv"], check=True, env=env)
    # the list is complete; MediaPipe would only add a second copy of OpenCV
    subprocess.run([uv, "pip", "install", "--python", python, "--no-deps", "--require-hashes", "--only-binary", ":all:",
                    "--extra-index-url", "https://download.pytorch.org/whl/cu130", "--index-strategy", "unsafe-best-match",
                    "-r", HERE / "requirements.txt"], check=True, env=env)
    subprocess.run([python, "-I", "-c", "import cv2, mediapipe, moderngl, torch; from diffusers import Flux2KleinPipeline; assert torch.cuda.is_available(), 'CUDA unavailable'"], check=True)
    print("Unpacking the separate ComfyUI server")
    with tarfile.open(root / "comfy.tar.gz") as archive:
        folder = root / archive.getnames()[0].split("/")[0]
        archive.extractall(root, filter="data")
        if (root / "ComfyUI").exists():
            shutil.rmtree(root / "ComfyUI")
        folder.rename(root / "ComfyUI")
    for index, item in enumerate(items[2:], 1):
        fetch(root, item, lambda line: print(f"{index}/{len(items)-2} {line}"))


if __name__ == "__main__":
    install(Path(sys.argv[1]))
