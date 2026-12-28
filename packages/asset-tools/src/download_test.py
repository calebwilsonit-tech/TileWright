"""Exercise the real installer with an in-memory publisher. No GPU, network or third-party Python modules."""
import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py/gen3d"))
from install import fetch
import pipeline


class Publisher(io.BytesIO):
    def __init__(self, data, start=0):
        super().__init__(data)
        self.status = 206 if start else 200
        self.headers = {"Content-Range": f"bytes {start}-5/6"}


class Downloads(unittest.TestCase):
    def test_drawing_and_style_reference(self):
        # Keep the real orchestrator, substituting only the expensive model calls.
        with tempfile.TemporaryDirectory() as temp, patch.object(pipeline, 'step') as step:
            old = os.getcwd()
            try:
                os.chdir(temp)
                for text in (None, 'a potter'):
                    step.reset_mock()
                    pipeline.make({'kind': 'character', 'prompt': text, 'drawing': 'reference.png', 'out': 'out.glb'})
                    jobs = json.loads(Path('picture.json').read_text())
                    self.assertEqual(jobs[0]['like'], ['reference.png'])
                    self.assertIn("style and colour" if text else "Recreate exactly", jobs[0]['prompt'])
                    self.assertIn("A pose", jobs[0]['prompt'])
                    self.assertEqual([call.args[1] for call in step.call_args_list],
                                     ['picture', 'matte', 'generate', 'generate', 'solid', 'raw', 'level'])
                    self.assertEqual(step.call_args.args[-3:], ('out.glb', '1.8', 'standing'))
            finally:
                os.chdir(old)

    def test_resume_verify_restart(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            item = {"path": "models/one.safetensors", "url": "https://example.invalid/test", "size": 6,
                    "sha256": hashlib.sha256(b"abcdef").hexdigest()}

            def get(data, start=0):
                def request(req, timeout):
                    self.assertEqual(req.get_header("Range"), "bytes=3-" if partial.exists() else None)
                    return Publisher(data, start)
                fetch(root, item, lambda _: None, request)

            final = root / item["path"]
            partial = Path(str(final) + ".part")
            with self.assertRaisesRegex(ValueError, "interrupted"):
                get(b"abc")
            self.assertFalse(final.exists())
            with self.assertRaisesRegex(ValueError, "range"):
                get(b"def", 2)
            get(b"def", 3)
            self.assertEqual(final.read_bytes(), b"abcdef")
            fetch(root, item, lambda _: None, lambda *_: self.fail("A verified file was downloaded twice"))
            final.unlink()
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                get(b"abc123")
            self.assertFalse(partial.exists())
            self.assertFalse(final.exists())
            partial.write_bytes(b"old")
            get(b"abcdef")  # server ignores Range
            self.assertEqual(final.read_bytes(), b"abcdef")


if __name__ == "__main__":
    unittest.main()
