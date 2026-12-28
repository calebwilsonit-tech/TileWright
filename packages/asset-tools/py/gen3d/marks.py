"""Named points on any face: MediaPipe's face landmarker (Apache-2.0, already shipped with the engine) looks at pictures of a mesh, and each
point it finds is looked up on the mesh itself. Used on the generated head and on ours, so the same number means the same place on both."""

import os
from pathlib import Path

import numpy as np

import gl

FINDERS = Path(os.environ["TW_FINDERS"])  # the engine's own MediaPipe models
_finder = None

# groups of points, by MediaPipe's numbers. "Left" is the character's left, which a viewer sees on the right.
LEFT_EYE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 466, 388, 387, 386, 385, 384, 398]
RIGHT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 246, 161, 160, 159, 158, 157, 173]
LIPS_OUT = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 185, 40, 39, 37, 0, 267, 269, 270, 409]
LIPS_IN = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 191, 80, 81, 82, 13, 312, 311, 310, 415]
BROWS = [276, 283, 282, 295, 285, 300, 293, 334, 296, 336, 46, 53, 52, 65, 55, 70, 63, 105, 66, 107]
NOSE = [1, 2, 4, 5, 6, 19, 94, 97, 98, 99, 64, 60, 75, 240, 59, 166, 219, 48, 115, 220, 45, 275, 440, 344, 278, 439, 392, 289, 305, 290, 294, 327, 326, 328, 168, 197, 195]
FACE = [1, 4, 5, 6, 168, 197, 195, 33, 133, 362, 263, 61, 291, 0, 17, 152, 105, 334, 107, 336, 98, 327, 2]  # those that mean the same on every head
OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]


def find(picture):
    """(478, 2) pixels of the face in an RGB picture, or None."""
    global _finder
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    if _finder is None:
        _finder = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=BaseOptions(model_asset_path=str(FINDERS / "face_landmarker.task")), num_faces=1, min_face_detection_confidence=0.2, min_face_presence_confidence=0.2))
    got = _finder.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(picture))).face_landmarks
    if not got:
        return None
    h, w = picture.shape[:2]
    return np.array([(p.x * w, p.y * h) for p in got[0]])


def lift(xy, buffers, cam):
    """Pixels to places on the mesh: (points, how much to trust each: 0 off the mesh or edge-on)."""
    h, w = buffers["mask"].shape
    x, y = np.clip(np.round(xy[:, 0] - 0.5).astype(int), 0, w - 1), np.clip(np.round(xy[:, 1] - 0.5).astype(int), 0, h - 1)
    p, n = buffers["pos"][y, x].astype(float), buffers["nrm"][y, x]
    look = cam["eye"] - p
    trust = np.clip(np.abs((n * look).sum(1)) / np.linalg.norm(look, axis=1), 0, 1) ** 2  # a generated mesh may have its inside out
    return p, trust * buffers["mask"][y, x]


def on_mesh(mesh, frame, pictures=None, angles=(0, -28, 28), size=1024, colours=False):
    """The 478 points in 3D, from several sides. `pictures`: {angle: RGB picture drawn over that exact view}; without one, the plain
    clay or the mesh's own colours are looked at. Returns (points, trust)."""
    total, weight, seen = np.zeros((478, 3)), np.zeros(478), []
    for a in angles:
        cam = gl.camera(a, 0, **frame)
        b = mesh.draw(cam, (size, size))
        if pictures is not None and a in pictures:
            im = pictures[a]
        elif colours:
            im = shaded(b, cam)
        else:
            im = gl.clay(b, cam)
        xy = find(im)
        if xy is None:
            continue
        s = size / im.shape[0]
        p, t = lift(xy * s, b, cam)
        if a:  # from the side only that side is trusted
            t = t * np.clip(0.5 + np.sign(a) * p[:, 0] / 20, 0, 1)
        total += p * t[:, None]
        weight += t
        seen.append(a)
    if not seen:
        raise SystemExit("no face could be found on the model")
    return total / np.maximum(weight, 1e-6)[:, None], np.clip(weight, 0, 1)


def shaded(b, cam):
    grey = gl.clay(b, cam, colour=(0.75,) * 3).astype(float) / 255
    c = np.where(b["mask"][..., None], np.clip(b["col"], 0, 1) * grey**1.0 * 1.25, 0.93)
    return (np.clip(c, 0, 1) * 255).astype(np.uint8)
