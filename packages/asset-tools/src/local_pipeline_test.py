"""Run with system Python (CI) or the local model installation's Python. No weights or GPU are used."""

import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py/gen3d"))
os.environ.setdefault("TW_GEN3D", str(Path(__file__).parent))

from comfy import ComfyJobError, Graph
from generate import coarse, with_decode_fallback
from pipeline import prepare_front, references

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
