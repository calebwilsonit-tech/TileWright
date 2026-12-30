"""Run with system Python (CI) or the local model installation's Python. No weights or GPU are used."""

import io
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import urllib.error
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py/gen3d"))
os.environ.setdefault("TW_GEN3D", str(Path(__file__).parent))

from comfy import Comfy, ComfyJobError, Graph, is_gpu_oom
from generate import coarse, squared, with_decode_fallback
from pipeline import MAX_DRAWING_DIM, prepare_front, references

REQUIRE_VISION = os.environ.get("TW_REQUIRE_VISION") == "1"

try:
    import cv2  # noqa: F401
    import numpy as np
    from PIL import Image
    from scipy.ndimage import distance_transform_edt  # noqa: F401

    import gl
    from object_paint import align, observe
    from picture import load_references

    HAS_VISION = True
except ImportError:
    if REQUIRE_VISION:
        raise
    HAS_VISION = False


def decode_failure(kind, message):
    return ComfyJobError([{"node_type": "VaeDecodeShapeTrellis", "exception_type": kind, "exception_message": message}])


def _minimal_png_header(width, height):
    """Syntactically valid PNG header with arbitrary dimensions and zero pixel allocation."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IEND", b"")


def _fake_comfy(log_path, ask_side_effect, poll_returns=None):
    comfy = Comfy.__new__(Comfy)
    comfy.log = Path(log_path)
    comfy.process = Mock()
    if poll_returns is None:
        comfy.process.poll.return_value = None
    elif isinstance(poll_returns, list):
        comfy.process.poll.side_effect = poll_returns
    else:
        comfy.process.poll.return_value = poll_returns
    comfy.ask = Mock(side_effect=ask_side_effect)
    return comfy


class TurnaroundTests(unittest.TestCase):
    def test_each_orbit_edit_uses_a_picture_of_the_same_object(self):
        front, left, back, right = references({"kind": "vehicle", "prompt": "A gold coupe", "drawing": "style.png"}, 7)
        self.assertEqual([p["out"] for p in (front, left, back, right)],
                         ["front.png", "left.png", "back.png", "right.png"])
        self.assertEqual(front["like"], ["style.png"])
        self.assertEqual(left["like"], ["front.png"])
        self.assertEqual(back["like"], ["front.png", "left.png"])
        self.assertIn("A gold coupe", back["prompt"])
        self.assertEqual(right["like"], ["front.png", "left.png"])
        self.assertEqual(right["mirror_like"], ["left.png"])
        self.assertEqual(left["mirror_like"], [])
        self.assertEqual(back["mirror_like"], [])

    def test_drawing_only_does_not_force_front_regeneration(self):
        jobs = references({"kind": "prop", "drawing": "art/lamp.png"}, 3)
        self.assertEqual([p["out"] for p in jobs], ["left.png", "back.png", "right.png"])
        self.assertEqual(jobs[0]["like"], ["front.png"])
        self.assertEqual(jobs[1]["like"], ["front.png", "left.png"])
        self.assertEqual(jobs[2]["like"], ["front.png", "left.png"])
        self.assertEqual(jobs[2]["mirror_like"], ["left.png"])
        # Whitespace-only prompt is treated the same as drawing-only.
        blank_jobs = references({"kind": "prop", "drawing": "art/lamp.png", "prompt": "   "}, 3)
        self.assertEqual([p["out"] for p in blank_jobs], ["left.png", "back.png", "right.png"])

    def test_native_fallback_decodes_the_first_latent_without_invalid_upsampling(self):
        build = Mock(side_effect=[decode_failure("torch.OutOfMemoryError", "CUDA allocation failed"), {"peakVramMB": 4000}])
        self.assertEqual(with_decode_fallback(1024, build), ({"peakVramMB": 4000}, 512))
        self.assertEqual([c.args for c in build.call_args_list], [(1024,), (512,)])
        for size in (512, 1024):
            graph = Graph()
            coarse(graph, Mock(give=str), {"front": "a.png", "left": "b.png"}, 5, size, colour=True)
            nodes = {step["class_type"]: step["inputs"] for step in graph.steps.values()}
            self.assertEqual("Trellis2UpsampleStage" in nodes, size == 1024)
            self.assertEqual(nodes["VaeDecodeShapeTrellis"]["samples"], nodes["Trellis2TextureStage"]["shape_latent"])
            self.assertIn("left", nodes["TilewrightViews"])

    def test_unrelated_error_is_not_retried(self):
        build = Mock(side_effect=decode_failure("ValueError", "Bad weights"))
        with self.assertRaisesRegex(ComfyJobError, "VaeDecodeShapeTrellis: Bad weights"):
            with_decode_fallback(1024, build)
        build.assert_called_once_with(1024)

    def test_oom_classification_rejects_generic_accelerator_and_cuda_errors(self):
        # True memory allocation failures qualify as OOM
        for msg in (
            "torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB",
            "RuntimeError: CUDA allocation failed",
            "CUBLAS_STATUS_ALLOC_FAILED",
            "std::bad_alloc",
            "not enough memory on device",
            "Worker killed by OOM",
        ):
            self.assertTrue(is_gpu_oom(msg), msg)
        # Generic CUDA / AcceleratorError failures and benign alloc config lines must NOT classify as OOM
        for msg in (
            "torch.AcceleratorError: CUDA error: device-side assert triggered",
            "RuntimeError: CUDA error: an illegal memory access was encountered",
            "PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True\nAcceleratorError: invalid kernel",
            "Allocated 3.2 GB VRAM\nCUDA error: invalid configuration argument",
        ):
            self.assertFalse(is_gpu_oom(msg), msg)

        non_oom_err = decode_failure("AcceleratorError", "CUDA error: device-side assert triggered")
        self.assertFalse(non_oom_err.gpu_oom)
        true_oom_err = decode_failure("AcceleratorError", "CUDA out of memory")
        self.assertTrue(true_oom_err.gpu_oom)

        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "comfy.log"
            # Aborted worker with non-OOM AcceleratorError raises plain SystemExit (not ComfyJobError)
            log.write_text("PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True\ntorch.AcceleratorError: CUDA error: device-side assert triggered\n")
            c = _fake_comfy(log, [{"prompt_id": "job-1"}], poll_returns=1)
            with self.assertRaises(SystemExit) as ctx:
                c.run(Graph(), say=lambda *_: None, poll_interval=0, retry_interval=0)
            self.assertNotIsInstance(ctx.exception, ComfyJobError)
            self.assertIn("ComfyUI stopped", str(ctx.exception))

            # Aborted worker with real OOM raises ComfyJobError(gpu_oom=True)
            log.write_text("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 1.50 GiB\n")
            c_oom = _fake_comfy(log, [{"prompt_id": "job-2"}], poll_returns=1)
            with self.assertRaises(ComfyJobError) as ctx_oom:
                c_oom.run(Graph(), say=lambda *_: None, poll_interval=0, retry_interval=0)
            self.assertTrue(ctx_oom.exception.gpu_oom)

    def test_history_polling_fails_fast_on_4xx_and_bounds_transient_retries(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "comfy.log"
            log.write_text("")

            # Permanent HTTP 404 aborts immediately on the first history poll (no retries)
            err_404 = urllib.error.HTTPError("http://127.0.0.1/history/j1", 404, "Not Found", {}, io.BytesIO(b"missing"))
            c404 = _fake_comfy(log, [{"prompt_id": "j1"}, err_404])
            with self.assertRaisesRegex(SystemExit, "HTTP 404"):
                c404.run(Graph(), say=lambda *_: None, poll_interval=0, retry_interval=0, max_poll_errors=5)
            self.assertEqual(c404.ask.call_count, 2)

            # Consecutive connection errors abort after max_poll_errors attempts
            c_conn = _fake_comfy(log, [{"prompt_id": "j2"}, ConnectionError("reset"), ConnectionError("reset"), ConnectionError("reset")])
            with self.assertRaisesRegex(SystemExit, "3 consecutive connection errors"):
                c_conn.run(Graph(), say=lambda *_: None, poll_interval=0, retry_interval=0, max_poll_errors=3)
            self.assertEqual(c_conn.ask.call_count, 4)

            # Transient error followed by a healthy poll resets the streak and succeeds
            done_payload = {"j3": {"status": {"completed": True, "status_str": "success"}, "outputs": {}}}
            c_ok = _fake_comfy(log, [{"prompt_id": "j3"}, ConnectionError("blip"), {}, done_payload])
            files, _ = c_ok.run(Graph(), say=lambda *_: None, poll_interval=0, retry_interval=0, max_poll_errors=2)
            self.assertEqual(files, {})
            self.assertEqual(c_ok.ask.call_count, 4)

    @unittest.skipUnless(HAS_VISION, "requires numpy/PIL/cv2/scipy")
    def test_load_references_mirrors_only_listed_images(self):
        with tempfile.TemporaryDirectory() as tmp:
            front_path = Path(tmp) / "front.png"
            left_path = Path(tmp) / "left.png"
            # Left half red, right half blue so mirroring is immediately distinguishable.
            img = np.zeros((16, 16, 3), np.uint8)
            img[:, :8] = (220, 20, 20)
            img[:, 8:] = (20, 20, 220)
            Image.fromarray(img).save(front_path)
            Image.fromarray(img).save(left_path)
            loaded = load_references({"like": [str(front_path), str(left_path)], "mirror_like": [str(left_path)]})
            front_arr, left_arr = np.asarray(loaded[0]), np.asarray(loaded[1])
            self.assertGreater(int(front_arr[8, 2, 0]), 200)
            self.assertGreater(int(front_arr[8, 13, 2]), 200)
            # Mirrored left image flips red and blue halves.
            self.assertGreater(int(left_arr[8, 2, 2]), 200)
            self.assertGreater(int(left_arr[8, 13, 0]), 200)

    @unittest.skipUnless(HAS_VISION, "requires numpy/PIL/cv2/scipy")
    def test_prepare_front_preserves_transparent_cutout_and_handles_opaque_drawing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rgba = np.zeros((32, 32, 4), np.uint8)
            rgba[8:24, 8:24] = (40, 180, 90, 255)
            cut_src = root / "cut.png"
            Image.fromarray(rgba).save(cut_src)
            ready = prepare_front(cut_src, root / "front.png", root / "front-cut.png")
            self.assertTrue(ready)
            front = np.asarray(Image.open(root / "front.png"))
            self.assertEqual(tuple(front[0, 0]), (255, 255, 255))
            self.assertEqual(tuple(front[16, 16]), (40, 180, 90))
            cut = np.asarray(Image.open(root / "front-cut.png"))
            self.assertEqual(int(cut[0, 0, 3]), 0)
            self.assertEqual(int(cut[16, 16, 3]), 255)

            opaque_src = root / "opaque.png"
            Image.fromarray(np.full((32, 32, 3), 120, np.uint8)).save(opaque_src)
            self.assertFalse(prepare_front(opaque_src, root / "front2.png", root / "front2-cut.png"))
            self.assertFalse((root / "front2-cut.png").exists())

    @unittest.skipUnless(HAS_VISION, "requires numpy/PIL/cv2/scipy")
    def test_prepare_front_preserves_rgb_on_semi_transparent_foreground(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Uniform semi-transparent foreground (no pixel with alpha >= 242) must keep its RGB!
            rgba = np.zeros((32, 32, 4), np.uint8)
            rgba[8:24, 8:24] = (220, 50, 25, 190)
            semi_src = root / "semi.png"
            Image.fromarray(rgba).save(semi_src)
            ready = prepare_front(semi_src, root / "front.png", root / "front-cut.png")
            self.assertTrue(ready)
            cut = np.asarray(Image.open(root / "front-cut.png"))
            self.assertEqual(tuple(int(v) for v in cut[16, 16]), (220, 50, 25, 190))
            self.assertEqual(tuple(int(v) for v in cut[0, 0]), (220, 50, 25, 0))

            # Mixed drawing: semi-transparent region alongside an opaque accent must also preserve its own RGB.
            mixed = rgba.copy()
            mixed[10:14, 10:14] = (40, 180, 90, 255)
            mixed_src = root / "mixed.png"
            Image.fromarray(mixed).save(mixed_src)
            self.assertTrue(prepare_front(mixed_src, root / "front_m.png", root / "front_m-cut.png"))
            cut_m = np.asarray(Image.open(root / "front_m-cut.png"))
            self.assertEqual(tuple(int(v) for v in cut_m[20, 20]), (220, 50, 25, 190))
            self.assertEqual(tuple(int(v) for v in cut_m[12, 12]), (40, 180, 90, 255))

    @unittest.skipUnless(HAS_VISION, "requires numpy/PIL/cv2/scipy")
    def test_prepare_front_bounds_resolution_and_rejects_bad_format_aspect_or_bomb(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Oversized drawing (3000x2000) is downscaled cleanly to <= MAX_DRAWING_DIM on the long edge
            big = np.zeros((2000, 3000, 4), np.uint8)
            big[400:1600, 600:2400] = (180, 120, 60, 255)
            big_src = root / "big.png"
            Image.fromarray(big).save(big_src)
            self.assertTrue(prepare_front(big_src, root / "front.png", root / "front-cut.png"))
            for out_path in (root / "front.png", root / "front-cut.png"):
                with Image.open(out_path) as out_im:
                    self.assertLessEqual(max(out_im.size), MAX_DRAWING_DIM)
                    self.assertEqual(out_im.size, (MAX_DRAWING_DIM, round(2000 * MAX_DRAWING_DIM / 3000)))

            # Pathological aspect ratio (2000x100 = 20:1) fails cleanly
            strip_src = root / "strip.png"
            Image.fromarray(np.full((100, 2000, 3), 120, np.uint8)).save(strip_src)
            with self.assertRaisesRegex(ValueError, "aspect ratio"):
                prepare_front(strip_src, root / "s.png", root / "s-cut.png")

            # Decompression bomb / huge pixel-count PNG header (12,000x12,000) fails cleanly before pixel decode
            bomb_src = root / "bomb.png"
            bomb_src.write_bytes(_minimal_png_header(12000, 12000))
            with self.assertRaisesRegex(ValueError, "exceeds"):
                prepare_front(bomb_src, root / "b.png", root / "b-cut.png")

            # Non-PNG/JPEG/WebP format (e.g. BMP) is rejected cleanly
            bmp_src = root / "bad.bmp"
            Image.fromarray(np.full((32, 32, 3), 120, np.uint8)).save(bmp_src, format="BMP")
            with self.assertRaisesRegex(ValueError, "Unsupported drawing format"):
                prepare_front(bmp_src, root / "u.png", root / "u-cut.png")

    @unittest.skipUnless(HAS_VISION, "requires numpy/PIL/cv2/scipy")
    def test_squared_resizes_directly_without_oversized_intermediate(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tall = np.zeros((1600, 400, 4), np.uint8)
            tall[100:1500, 100:300] = (50, 150, 220, 255)  # 200x1400
            wide = np.zeros((400, 1600, 4), np.uint8)
            wide[100:300, 100:1500] = (220, 150, 50, 255)  # 1400x200
            p_tall, p_wide = root / "front.png", root / "left.png"
            Image.fromarray(tall).save(p_tall)
            Image.fromarray(wide).save(p_wide)

            real_resize = Image.Image.resize
            requested_sizes = []

            def spy_resize(self_im, size, *args, **kwargs):
                requested_sizes.append(size)
                return real_resize(self_im, size, *args, **kwargs)

            out_dir = root / "out"
            out_dir.mkdir()
            with patch.object(Image.Image, "resize", spy_resize):
                res = squared({"front": p_tall, "left": p_wide}, out_dir, side=512, clear=True)
            self.assertGreaterEqual(len(requested_sizes), 2)
            # Pillow's RGBA resize internally premultiplies via RGBa and invokes resize with the same target size;
            # either way, no intermediate resize may exceed the output `side` box (the old code requested 9800x1400).
            for w, h in requested_sizes:
                self.assertLessEqual(w, 512)
                self.assertLessEqual(h, 512)
            for p in res.values():
                with Image.open(p) as im:
                    self.assertEqual(im.size, (512, 512))

    @unittest.skipUnless(HAS_VISION, "requires numpy/PIL/cv2/scipy")
    def test_align_preserves_aspect_ratio_without_non_uniform_stretch(self):
        # Tall reference (10x40) vs wide silhouette (40x10): uniform scaling must NOT stretch into 40x10.
        ref = np.zeros((64, 64, 4), np.uint8)
        ref[12:52, 27:37] = (200, 60, 40, 255)
        silhouette = np.zeros((64, 64), np.bool_)
        silhouette[27:37, 12:52] = True
        framed, overlap = align(ref, silhouette)
        self.assertIsNotNone(framed)
        self.assertLess(overlap, 0.2)
        ys, xs = np.nonzero(framed[..., 3] > 128)
        out_w = int(xs.max() - xs.min() + 1)
        out_h = int(ys.max() - ys.min() + 1)
        # Uniform scaling inside a 40x10 box keeps width <= height (aspect 1:4 -> ~3x10, never 40x10).
        self.assertLessEqual(out_w, 5)
        self.assertEqual(out_h, 10)

    @unittest.skipUnless(HAS_VISION, "requires numpy/PIL/cv2/scipy")
    def test_reference_colour_only_paints_the_visible_surface_without_depth_bleed(self):
        camera = gl.camera(distance=3)
        # 0: visible on surface; 1: occluded behind surface; 2: foreground vertex landing on background pixel;
        # 3: background vertex right next to a closer occluder pixel (occlusion edge bleed test).
        verts = np.array([
            [0.0, 0.0, 0.0],
            [0.0, 0.0, -0.2],
            [0.0, 0.0, 0.2],
            [0.05, 0.0, 0.0],
        ])
        mask = np.zeros((64, 64), np.bool_)
        mask[8:56, 8:56] = True
        image = np.zeros((64, 64, 4), np.uint8)
        image[mask] = (0, 128, 128, 255)
        pos = np.zeros((64, 64, 3), np.float32)
        # Place a closer occluder immediately adjacent to vertex 3's projected pixel.
        xy3, _ = gl.project(verts[3:4], camera, (64, 64))
        x3, y3 = int(xy3[0, 0]), int(xy3[0, 1])
        pos[y3, x3 + 1] = (0.0, 0.0, 0.25)
        mesh = Mock(norm=np.tile([0.0, 0.0, 1.0], (len(verts), 1)))
        mesh.draw.return_value = {"mask": mask, "pos": pos}
        rgb, weight = np.zeros((len(verts), 3)), np.zeros(len(verts))
        self.assertAlmostEqual(observe(mesh, verts, camera, image, 1.0, rgb, weight), 1.0)
        np.testing.assert_allclose(rgb[0] / weight[0], (0, 0.21586, 0.21586), atol=1e-5)
        self.assertEqual(weight[1], 0.0)
        self.assertEqual(weight[2], 0.0)
        self.assertEqual(weight[3], 0.0)


if __name__ == "__main__":
    unittest.main()
