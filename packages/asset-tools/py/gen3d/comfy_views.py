# SPDX-License-Identifier: GPL-3.0-or-later
"""Runs inside ComfyUI (GPL), as a separate program from the engine: the one step of ours it loads.

ComfyUI keeps the picture features of every view in RAM for the whole job. The ones for colour are twice as wide and high as the ones for
form: 8 GB with four views. Here the colour step reads those of the form, made from the same pictures at half that size."""

from comfy_extras import nodes_trellis2 as theirs


class TilewrightViews:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip_vision_model": ("CLIP_VISION",), "fov": ("FLOAT", {"default": 20.0})}, "optional": {k: ("IMAGE",) for k in ("front", "left", "back", "right")}}

    RETURN_TYPES = ("CONDITIONING", "CONDITIONING")
    FUNCTION = "see"
    CATEGORY = "tilewright"

    def see(self, clip_vision_model, fov, **views):
        whole, form = theirs._naf_upsample, {}

        def once(model, features, pictures, size, target, *devices):
            if size not in form:
                form[size] = whole(model, features, pictures, size, (512, 512), *devices)
            return form[size]

        theirs._naf_upsample = once
        try:
            return tuple(theirs.Pixal3DMultiViewConditioning.execute(clip_vision_model, fov, **views).result)
        finally:
            theirs._naf_upsample = whole


NODE_CLASS_MAPPINGS = {"TilewrightViews": TilewrightViews}
