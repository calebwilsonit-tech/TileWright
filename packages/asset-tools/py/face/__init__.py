# SPDX-License-Identifier: GPL-3.0-or-later
"""Characters worked out by the engine's own code, ready to animate: the 52 ARKit face shapes and a skeleton, whatever they look like.

Two ways of making one, which share only contract.py:
  measured/  a human or human-like creature head from anatomical measurements, rendered realistically
  drawn/     anything that can be drawn: free outlines, given features and a style, all in one sheet (see drawn/guide.md)"""


def make(args=None, folder=None, armature=None, collection=None, eyes_at=None):
    """Build a character in Blender from the asset tool's arguments: a "sheet" (drawn), or "style", "face" and "skin" (measured)."""
    import json

    from . import blender, inside

    args = args or {}
    if "sheet" in args:
        from .drawn import build

        character = build(args)
    else:
        from .measured.build import build

        character = build(args, blender.occlusion)
    inside.refuse(character.checks)
    made = blender.put(character, folder, armature, collection, eyes_at)
    made["skeleton"]["tw_face"] = json.dumps(character.made_from)
    made["skeleton"]["tw_marks"] = json.dumps(made["landmarks"])
    return made
