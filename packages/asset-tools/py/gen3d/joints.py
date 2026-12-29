"""Where a generated body bends. MediaPipe's pose and hand finders (Apache-2.0, shipped with the engine) look at pictures of it from the
front, and every joint they name is put in the middle of the limb there: half way between the surface seen from the front and from behind.
Returns the engine's own bones (character/skeleton.py), moved to this body. Millimetres, floor at 0, Y up, facing +Z."""

import os
from pathlib import Path

import numpy as np

import gl

FINDERS = Path(os.environ["TW_FINDERS"])  # the engine's own MediaPipe models
FINGERS = {"Thumb": (1, 2, 3, 4), "Index": (5, 6, 7, 8), "Middle": (9, 10, 11, 12), "Ring": (13, 14, 15, 16), "Little": (17, 18, 19, 20)}


def _finder(kind, **more):
    from mediapipe.tasks.python import BaseOptions, vision

    if kind == "pose":
        return vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(base_options=BaseOptions(model_asset_path=str(FINDERS / "pose_landmarker_lite.task")), min_pose_detection_confidence=0.3))
    return vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(base_options=BaseOptions(model_asset_path=str(FINDERS / "hand_landmarker.task")), num_hands=1, min_hand_detection_confidence=0.15, min_hand_presence_confidence=0.15))


def _look(finder, picture):
    import mediapipe as mp

    got = finder.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(picture)))
    many = getattr(got, "pose_landmarks", None) or getattr(got, "hand_landmarks", None)
    h, w = picture.shape[:2]
    return None if not many else np.array([(p.x * w, p.y * h, getattr(p, "visibility", 1) or 0) for p in many[0]])


def middle(mesh, xy, cam, size, reach=6):
    """The place inside the body under each pixel: between the nearest surface there and the furthest one of the same limb."""
    front = mesh.draw(cam, (size, size))
    back = mesh.draw(cam, (size, size), behind=True)
    out = []
    ys, xs = np.nonzero(front["mask"])
    for x, y in xy[:, :2]:
        i = np.argmin((xs + 0.5 - x) ** 2 + (ys + 0.5 - y) ** 2)
        a, b = front["pos"][ys[i], xs[i]], back["pos"][ys[i], xs[i]]
        out.append((a + b) / 2)
    return np.array(out, float)


def find(mesh, verts, picture=None, size=1280, say=print):
    """{name: place} for the body and both hands. `picture(buffers, cam)`: how the mesh is drawn; plain clay without one."""
    draw = picture or gl.clay
    fr = gl.frame(verts, 12.0, 1.03)
    cam = gl.camera(0, 0, **fr)
    got = _look(_finder("pose"), draw(mesh.draw(cam, (size, size)), cam))
    if got is None:
        raise SystemExit("no body could be found on the model")
    p = middle(mesh, got, cam, size)
    at = {}
    for side, k in (("left", 0), ("right", 1)):
        for name, i in (("UpperArm", 11), ("LowerArm", 13), ("Hand", 15), ("UpperLeg", 23), ("LowerLeg", 25), ("Foot", 27), ("Heel", 29), ("Tip", 31)):
            at[side + name] = p[i + k]
        # the finder cannot tell from the front how far a foot reaches: the mesh can
        foot = verts[(verts[:, 1] < verts[:, 1].min() + 60) & (np.abs(verts[:, 0] - at[side + "Foot"][0]) < 110)]
        at[side + "Tip"] = np.array([np.median(foot[foot[:, 2] > foot[:, 2].max() - 60, 0]), 24.0, foot[:, 2].max()])
    hands = _finder("hand")
    unit = np.clip(np.ptp(verts[:, 1]) / 1650, 0.75, 1.3)  # a tall body's hands are looked for in larger windows
    for side, s in (("left", 1), ("right", -1)):
        wrist, elbow = at[side + "Hand"], at[side + "LowerArm"]
        along = (wrist - elbow) / np.linalg.norm(wrist - elbow)
        for up, turn, reach in ((0, 0, 260), (0, 180, 260), (0, 90 * s, 260), (0, 45 * s, 260), (0, 0, 340), (0, 180, 340), (-20, 150 * s, 280), (20, 30 * s, 280), (0, 0, 220), (0, 180, 300), (0, -45 * s, 260)):
            c = gl.camera(turn, up, centre=wrist + along * 80 * unit, distance=2000.0, fov=np.degrees(2 * np.arctan(reach * unit / 2 / 2000)))
            b = mesh.draw(c, (768, 768))
            im = draw(b, c)
            # fingers up, as the finder likes them
            view = c["view"][:3, :3] @ along
            q = int(np.round((np.degrees(np.arctan2(view[0], view[1]))) / 90)) % 4
            xy = _look(hands, np.rot90(im, q).copy())
            if xy is None:
                continue
            for _ in range(q):
                xy[:, :2] = np.stack([767 - xy[:, 1], xy[:, 0]], 1)  # back to the picture as it was drawn
            h = middle(mesh, xy, c, 768)
            size_ = np.linalg.norm(h[12] - h[0])
            if not 110 < size_ / unit < 260 or np.linalg.norm(h[0] - wrist) > 90 * unit:
                continue
            palm = h[9] - h[0]
            if np.linalg.norm(palm) < 0.33 * size_ or palm @ along < 0.7 * np.linalg.norm(palm):  # a hand bent back on its arm was misread
                continue
            say(f"joints: {side} hand seen from {turn} degrees, {size_:.0f} mm long")
            at[side + "Hand"] = h[0]
            for finger, ids in FINGERS.items():
                for name, i in zip(("Metacarpal", "Proximal", "Distal", "Tip") if finger == "Thumb" else ("Proximal", "Intermediate", "Distal", "Tip"), ids):
                    at[f"{side}{finger}{name}"] = h[i]
            break
        else:
            say(f"joints: the {side} hand's fingers were not found")
    for side, other in (("left", "right"), ("right", "left")):
        if f"{side}MiddleTip" not in at:
            at |= guessed(at, side, other)
    return at


def guessed(at, side, other):
    """A fist, a mitten or a claw still gets the engine's finger bones: the other hand's joints mirrored, or those of the engine's own hand."""
    wrist, out = at[side + "Hand"], {}
    if f"{other}MiddleTip" in at:
        for name, p in at.items():
            if name.startswith(tuple(other + f for f in FINGERS)):
                out[side + name[len(other):]] = wrist + (p - at[other + "Hand"]) * (-1, 1, 1)
        return out
    from character.skeleton import FINGERS as HAND
    from character.skeleton import THUMB

    along = wrist - at[side + "LowerArm"]
    along /= np.linalg.norm(along)
    thumb = np.array([0.0, 0, 1]) - along[2] * along  # an arm held out, its thumb forward
    thumb /= np.linalg.norm(thumb)
    palm = np.cross(along, thumb)
    palm *= -np.sign(palm[0] or 1) * (1 if side == "left" else -1)  # towards the thigh
    turn = np.stack([along, thumb, palm])
    unit = lambda v: np.asarray(v, float) / np.linalg.norm(v)  # noqa: E731
    base, lengths, ways, _ = THUMB
    p = np.array(base)
    for name, way, long in zip(("Metacarpal", "Proximal", "Distal", "Tip"), (*ways, ways[-1]), (*lengths, 0)):
        out[f"{side}Thumb{name}"] = wrist + p @ turn
        p = p + unit(way) * long
    for finger, (knuckle, lengths, spread, _) in HAND.items():
        p = np.array(knuckle)
        for name, long in zip(("Proximal", "Intermediate", "Distal", "Tip"), (*lengths, 0)):
            out[f"{side}{finger}{name}"] = wrist + p @ turn
            p = p + unit((1, spread, 0)) * long
    return out


def skeleton(at, head=None):
    """{bone: (head, tail, parent)} in the engine's names. `head`: the fitted head's own bones, already in place."""
    out = {}
    hips = (at["leftUpperLeg"] + at["rightUpperLeg"]) / 2
    chest = (at["leftUpperArm"] + at["rightUpperArm"]) / 2
    leg = np.linalg.norm(at["leftUpperLeg"] - at["leftFoot"])
    base = hips + (0, 0.035 * leg, 0)
    neck = head["neck"][0] if head else chest + (0, 60, 0)
    line = lambda t: base + (np.array([0, neck[1], neck[2]]) - base) * t  # noqa: E731
    stops = [base * (0, 1, 1), line(0.2) * (0, 1, 1), line(0.45) * (0, 1, 1), line(0.72) * (0, 1, 1), np.array([0, neck[1], neck[2]])]
    for (name, parent), a, b in zip((("hips", None), ("spine", "hips"), ("chest", "spine"), ("upperChest", "chest")), stops, stops[1:]):
        out[name] = (a, b, parent)
    for name, v in (head or {}).items():
        out[name] = (v[0], v[1], {"neck": "upperChest", "head": "neck"}.get(name, "head"))
    for side, s in (("left", 1), ("right", -1)):
        g = lambda n: at[side + n]  # noqa: E731
        shoulder, elbow, wrist = g("UpperArm"), g("LowerArm"), g("Hand")
        out[f"{side}Shoulder"] = (np.array([s * 22, shoulder[1] + 4, shoulder[2] + 15]), shoulder, "upperChest")
        out[f"{side}UpperArm"] = (shoulder, elbow, f"{side}Shoulder")
        out[f"{side}LowerArm"] = (elbow, wrist, f"{side}UpperArm")
        out[f"{side}Hand"] = (wrist, at[f"{side}MiddleProximal"], f"{side}LowerArm")
        for finger in FINGERS:
            names = ("Metacarpal", "Proximal", "Distal", "Tip") if finger == "Thumb" else ("Proximal", "Intermediate", "Distal", "Tip")
            parent = f"{side}Hand"
            for a, b in zip(names, names[1:]):
                out[f"{side}{finger}{a}"] = (at[f"{side}{finger}{a}"], at[f"{side}{finger}{b}"], parent)
                parent = f"{side}{finger}{a}"
        ankle, tip = g("Foot"), g("Tip")
        ball = ankle + (tip - ankle) * 0.72
        ball[1] = 28
        knee = forward_knee(g("UpperLeg"), g("LowerLeg"), ankle)
        out[f"{side}UpperLeg"] = (g("UpperLeg"), knee, "hips")
        out[f"{side}LowerLeg"] = (knee, ankle, f"{side}UpperLeg")
        out[f"{side}Foot"] = (ankle, ball, f"{side}LowerLeg")
        out[f"{side}Toes"] = (ball, ball + (tip - ankle) * (1, 0, 1) * 0.35 + (0, -4, 0), f"{side}Foot")
    return {k: (np.asarray(a, float), np.asarray(b, float), c) for k, (a, b, c) in out.items()}


def forward_knee(hip, knee, ankle):
    """A knee never bends backwards, but the middle of a baggy trouser leg may lie behind the line from hip to ankle. Straightened from there the
    legs would stay bent for good."""
    t = (hip[1] - knee[1]) / max(hip[1] - ankle[1], 1e-6)
    line = hip[2] + (ankle[2] - hip[2]) * t + 0.012 * np.linalg.norm(hip - ankle)
    return np.array([knee[0], knee[1], max(knee[2], line)])


def draw_bones(picture, bones, cam):
    """The bones drawn over a picture of the body, to look at."""
    import cv2

    im = picture.copy()
    h, w = im.shape[:2]
    for name, (a, b, _) in bones.items():
        (x0, y0), (x1, y1) = gl.project(np.array([a, b]), cam, (w, h))[0]
        cv2.line(im, (int(x0), int(y0)), (int(x1), int(y1)), (220, 60, 30), 2, cv2.LINE_AA)
        cv2.circle(im, (int(x0), int(y0)), 4, (20, 90, 220), -1, cv2.LINE_AA)
    return im
