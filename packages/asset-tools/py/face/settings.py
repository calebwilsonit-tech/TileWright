# SPDX-License-Identifier: GPL-3.0-or-later
"""What can be asked of the recipe. 1 is the measured adult average; distances are millimetres."""

FACE = {
    "width": 1.0, "jawWidth": 1.0, "chinWidth": 1.0, "chinForward": 0.0, "chinLength": 0.0, "cheekbones": 1.0, "cheekFullness": 1.0,
    "browRidge": 1.0, "foreheadSlope": 0.0, "muzzle": 1.0, "neck": 1.0,
    "noseWidth": 1.0, "noseLength": 1.0, "noseProjection": 1.0, "noseBridge": 1.0,
    "mouthWidth": 1.0, "upperLip": 1.0, "lowerLip": 1.0, "eyeSize": 1.0, "eyeOpen": 1.0, "eyeTilt": 2.2, "lidFold": 1.0,
    "earSize": 1.0, "earFlare": 1.0, "folds": 1.0, "asymmetry": 1.0,
}


def face_settings(given=None):
    unknown = set(given or {}) - set(FACE)
    if unknown:
        raise SystemExit(f"Unknown face settings: {', '.join(sorted(unknown))}. There are: {', '.join(FACE)}.")
    return {**FACE, **(given or {})}
