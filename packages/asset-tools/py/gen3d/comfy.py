"""Runs a list of ComfyUI steps on this machine, without its web page: ComfyUI (GPL-3.0) is a separate program that we start, hand a job to,
and stop. It listens to this computer only, with its paid online steps and all add-ons switched off but one step of ours (comfy_views.py).

    with Comfy() as c:
        g = Graph()
        image = g.LoadImage(image=c.give("front.png"))
        g.SaveGLB(mesh=…, filename_prefix="x")
        files, facts = c.run(g)          # facts: seconds and the most graphics memory used"""

import json
import os
import re
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

HOME = Path(os.environ["TW_GEN3D"])
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    PORT = sock.getsockname()[1]
WORK = Path.cwd() / "comfy-work"

HISTORY_MAX_CONSECUTIVE_ERRORS = 10
_OOM_PATTERN = re.compile(
    r"(?i)("
    r"outofmemoryerror"
    r"|out\s+of\s+memory"
    r"|(?<![a-z])oom(?![a-z])"
    r"|not\s+enough\s+memory"
    r"|insufficient\s+(?:gpu\s+|cuda\s+|video\s+)?memory"
    r"|memory\s+allocation\s+failed"
    r"|(?:cuda|gpu|hip|memory)?\s*allocation\s+failed"
    r"|(?:failed|unable|cannot|can't)\s+to\s+alloc(?:ate)?"
    r"|bad_alloc"
    r"|alloc_failed"
    r")"
)


def is_gpu_oom(text):
    """Return True only when text indicates an actual memory-allocation / OOM failure."""
    return bool(text and _OOM_PATTERN.search(text))


class Graph:
    """`g.NodeName(input=value, …)` adds a step and returns it; `step[1]` is its second result, the step itself its first."""

    def __init__(self):
        self.steps = {}

    def __getattr__(self, kind):
        def add(**inputs):
            name = str(len(self.steps) + 1)
            link = lambda v: v[0].link if isinstance(v, Step) else v.link if isinstance(v, Out) else v  # noqa: E731
            self.steps[name] = {"class_type": kind, "inputs": {k.replace("__", "."): link(v) for k, v in inputs.items() if v is not None}}
            return Step(name)

        return add


class Out:
    def __init__(self, link):
        self.link = link


class Step:
    def __init__(self, name):
        self.name = name

    def __getitem__(self, i):
        return Out([self.name, i])


class ComfyJobError(SystemExit):
    def __init__(self, errors):
        self.summary = "\n".join(f"{e.get('node_type')}: {e.get('exception_message') or e.get('exception_type')}" for e in errors)
        self.gpu_oom = any(
            is_gpu_oom(e.get("exception_type") or "") or is_gpu_oom(e.get("exception_message") or "")
            for e in errors
        )
        trace = "\n".join("".join(e.get("traceback") or [])[-1200:] for e in errors)
        super().__init__("ComfyUI failed: " + (self.summary or "no node error reported") + "\n" + trace)


class Comfy:
    def __init__(self, log=None):
        for d in ("input/3d", "output", "temp", "user", "page", "nodes"):
            (WORK / d).mkdir(parents=True, exist_ok=True)
        (WORK / "page/index.html").write_text("no page")
        places = ["models:"]
        for kind in ("diffusion_models", "clip_vision", "vae", "background_removal"):
            dirs = [str(p) for p in sorted((HOME / "models").glob(f"*/{kind}"))]
            if dirs:
                places += [f"  {kind}: |"] + [f"    {d}" for d in dirs]
        shutil.copyfile(Path(__file__).with_name("comfy_views.py"), WORK / "nodes/comfy_views.py")
        places += ["  custom_nodes: |", f"    {WORK / 'nodes'}"]
        (WORK / "places.yaml").write_text("\n".join(places) + "\n")
        self.log = Path(log or WORK / "comfy.log")

    def __enter__(self):
        env = {**os.environ, "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1", "DO_NOT_TRACK": "1"}
        cmd = [str(HOME / "venv/bin/python"), "main.py", "--listen", "127.0.0.1", "--port", str(PORT), "--disable-api-nodes", "--disable-all-custom-nodes", "--whitelist-custom-nodes", "comfy_views.py", "--disable-auto-launch",
               "--front-end-root", str(WORK / "page"), "--input-directory", str(WORK / "input"), "--output-directory", str(WORK / "output"), "--temp-directory", str(WORK), "--user-directory", str(WORK / "user"), "--extra-model-paths-config", str(WORK / "places.yaml")]
        self.process = subprocess.Popen(cmd, cwd=HOME / "ComfyUI", env=env, stdout=self.log.open("w"), stderr=subprocess.STDOUT)
        for _ in range(240):
            if self.process.poll() is not None:
                raise SystemExit(f"ComfyUI stopped while starting:\n{self.log.read_text()[-3000:]}")
            try:
                self.ask("system_stats")
                return self
            except (urllib.error.URLError, ConnectionError, TimeoutError):
                time.sleep(0.5)
        self.__exit__()
        raise SystemExit("ComfyUI did not start")

    def __exit__(self, *_):
        self.process.terminate()
        try:
            self.process.wait(20)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()

    def ask(self, what, body=None):
        r = urllib.request.Request(f"http://127.0.0.1:{PORT}/{what}", None if body is None else json.dumps(body).encode(), {"Content-Type": "application/json"})
        return json.loads(urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r, timeout=30).read() or b"{}")

    def give(self, path, sub=""):
        """Copies a file to where ComfyUI reads from; returns its name there."""
        path = Path(path)
        name = f"{sub}{uuid.uuid4().hex[:8]}-{path.name}"
        shutil.copyfile(path, WORK / "input" / name)
        return name

    def run(self, graph, say=print, *, poll_interval=0.5, retry_interval=1.0, max_poll_errors=HISTORY_MAX_CONSECUTIVE_ERRORS):
        most, done = [0], threading.Event()

        def watch():
            while not done.wait(0.5):
                try:
                    got = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout
                except OSError:
                    break
                most[0] = max(most[0], int(got.split()[0] if got.split() else 0))

        threading.Thread(target=watch, daemon=True).start()
        start = time.time()
        try:
            try:
                job = self.ask("prompt", {"prompt": graph.steps})["prompt_id"]
            except urllib.error.HTTPError as e:
                raise SystemExit("ComfyUI refused the job:\n" + e.read().decode(errors="replace")[:3000])
            consecutive_errors = 0
            while True:
                if self.process.poll() is not None:
                    log_text = self.log.read_text() if self.log.exists() else ""
                    window = log_text[-24000:]
                    if is_gpu_oom(window):
                        raise ComfyJobError([{"node_type": "ComfyUI", "exception_type": "OutOfMemoryError", "exception_message": "GPU out of memory (worker aborted)", "traceback": [log_text[-1200:]]}])
                    raise SystemExit(f"ComfyUI stopped:\n{log_text[-3000:]}")
                try:
                    got = self.ask(f"history/{job}").get(job)
                except urllib.error.HTTPError as err:
                    if self.process.poll() is not None:
                        continue
                    if 400 <= err.code < 500 and err.code not in (408, 429):
                        try:
                            body = err.read().decode(errors="replace")[:1000]
                        except Exception:
                            body = ""
                        detail = f"\n{body}" if body else ""
                        raise SystemExit(f"ComfyUI history poll failed with HTTP {err.code}: {err.reason}{detail}")
                    consecutive_errors += 1
                    if consecutive_errors >= max_poll_errors:
                        raise SystemExit(f"ComfyUI history poll failed after {consecutive_errors} consecutive HTTP errors (last: HTTP {err.code} {err.reason})")
                    time.sleep(retry_interval)
                    continue
                except (TimeoutError, urllib.error.URLError, ConnectionError) as err:
                    if self.process.poll() is not None:
                        continue
                    consecutive_errors += 1
                    if consecutive_errors >= max_poll_errors:
                        raise SystemExit(f"ComfyUI history poll failed after {consecutive_errors} consecutive connection errors: {err}")
                    time.sleep(retry_interval)
                    continue
                consecutive_errors = 0
                if got and got.get("status", {}).get("completed") is not None and (got["status"]["completed"] or got["status"]["status_str"] == "error"):
                    break
                time.sleep(poll_interval)
        finally:
            done.set()
        if got["status"]["status_str"] != "success":
            what = [m[1] for m in got["status"]["messages"] if m[0] == "execution_error"]
            raise ComfyJobError(what)
        files = {}
        for node, out in got["outputs"].items():
            for items in out.values():
                for i in items if isinstance(items, list) else []:
                    if isinstance(i, dict) and "filename" in i:
                        files.setdefault(node, []).append(WORK / i.get("type", "output") / i.get("subfolder", "") / i["filename"])
        facts = {"seconds": round(time.time() - start, 1), "peakVramMB": most[0]}
        say(f"comfy: {facts}")
        return files, facts
