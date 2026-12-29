"""Run with the local model installation's Python. No weights or GPU are used."""

import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py/gen3d"))
os.environ.setdefault("TW_GEN3D", str(Path(__file__).parent))

from comfy import ComfyJobError, Graph
from generate import coarse, with_decode_fallback
import gl
from object_paint import observe
from pipeline import references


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
        self.assertEqual(right["like"], ["left.png"])
        self.assertTrue(right["mirror_like"])
        self.assertFalse(left["mirror_like"])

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

    def test_reference_colour_only_paints_the_visible_surface(self):
        camera = gl.camera(distance=3)
        verts = np.array([[0., 0., 0.], [0., 0., -0.2]])
        mask = np.zeros((48, 48), np.bool_)
        mask[8:40, 6:42] = True
        image = np.zeros((48, 48, 4), np.uint8)
        image[mask] = (0, 128, 128, 255)
        mesh = Mock(norm=np.array([[0., 0., 1.], [0., 0., 1.]]))
        mesh.draw.return_value = {"mask": mask, "pos": np.zeros((48, 48, 3))}
        rgb, weight = np.zeros((2, 3)), np.zeros(2)
        self.assertAlmostEqual(observe(mesh, verts, camera, image, 1, rgb, weight), 1.)
        np.testing.assert_allclose(rgb[0] / weight[0], (0, 0.21586, 0.21586), atol=1.e-5)
        self.assertEqual(weight[1], 0.)


if __name__ == "__main__":
    unittest.main()
