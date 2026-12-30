"""Project the turnaround onto a finished object, using the learned colour where no picture sees it."""

import sys

import cv2
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

import gl
import raw
from paint import lin, warp_by_outline
from turn import TURN


def align(image, silhouette):
    """Match the framing with uniform scaling before nudging local features along the silhouette."""
    source = Image.fromarray(image)
    box = source.getchannel("A").point(lambda alpha: 255 * (alpha > 128)).getbbox()
    if box is None or not silhouette.any():
        return None, 0.
    x, y, w, h = cv2.boundingRect(silhouette.astype(np.uint8))
    cropped = source.crop(box)
    sw, sh = cropped.size
    scale = min(w / sw, h / sh)
    nw = min(w, max(1, round(sw * scale)))
    nh = min(h, max(1, round(sh * scale)))
    ox = x + (w - nw) // 2
    oy = y + (h - nh) // 2
    framed = np.zeros((*silhouette.shape, 4), np.uint8)
    framed[oy:oy + nh, ox:ox + nw] = np.asarray(cropped.resize((nw, nh), Image.LANCZOS))
    alpha = framed[..., 3] > 128
    overlap = np.count_nonzero(alpha & silhouette) / np.count_nonzero(alpha | silhouette)
    if overlap < 0.45:
        return framed, overlap
    aligned = warp_by_outline(framed, alpha, silhouette)
    return aligned, overlap


def observe(mesh, verts, camera, reference, scale, rgb, weight):
    size = reference.shape[1], reference.shape[0]
    visible = mesh.draw(camera, size)
    image, overlap = align(reference, visible["mask"])
    if image is None or overlap < 0.45:
        return overlap
    forward = camera["view"][2, :3]
    depth = np.where(visible["mask"], (camera["eye"] - visible["pos"]) @ forward, 1e9).astype(np.float32)
    # Reject vertices right beside a closer occluder silhouette so foreground colour cannot bleed behind it.
    near = cv2.erode(depth, np.ones((3, 3), np.uint8))
    margin = cv2.distanceTransform((visible["mask"] & (image[..., 3] > 128)).astype(np.uint8), cv2.DIST_L2, 5)
    tol = scale * 0.004
    for start in range(0, len(verts), 100_000):
        part = slice(start, start + 100_000)
        points = verts[part]
        xy, z = gl.project(points, camera, size)
        in_bounds = (xy[:, 0] >= 0) & (xy[:, 0] < size[0]) & (xy[:, 1] >= 0) & (xy[:, 1] < size[1]) & (z > 0)
        x, y = np.clip(np.floor(xy).astype(int), 0, np.array(size) - 1).T
        direction = camera["eye"] - points
        facing = np.clip((mesh.norm[part] * direction).sum(1) / np.maximum(np.linalg.norm(direction, axis=1), 1e-9), 0, 1)
        # Match both sides of depth: neither occluded vertices nor foreground vertices landing on a background pixel may sample it.
        seen = in_bounds & visible["mask"][y, x] & (np.abs(z - depth[y, x]) < tol) & ((z - near[y, x]) < tol * 4)
        trust = facing ** 6 * np.clip(margin[y, x] / 3, 0, 1) * seen * overlap ** 2
        colour = lin(image[y, x, :3].astype(np.float32) / 255)
        rgb[part] += colour * trust[:, None]
        weight[part] += trust
    return overlap


def paint(source, coarse, out, views):
    verts, tris, _ = raw.load(source, True)
    scale = float(np.ptp(verts, axis=0).max())
    mesh = gl.Mesh(verts, tris)
    rgb, weight = np.zeros_like(verts, dtype=np.float32), np.zeros(len(verts), np.float32)
    frame = gl.frame(verts)
    try:
        for side, path in views.items():
            reference = np.asarray(Image.open(path).convert("RGBA"))
            camera = gl.camera(TURN[side], **frame, aspect=reference.shape[1] / reference.shape[0])
            overlap = observe(mesh, verts, camera, reference, scale, rgb, weight)
            print(f"paint: {side} silhouette overlap {overlap:.0%}")
    finally:
        mesh.free()

    # Fill unobserved creases and the underside from the learned surface rather than stretching an image around them.
    good = weight > 0.002
    rgb[good] /= weight[good, None]
    missing = ~good
    if missing.any():
        rough, _, colour = raw.load(coarse, True)
        tree = cKDTree(rough)
        _, nearest = tree.query(verts[missing], workers=-1)
        rgb[missing] = colour[nearest]
        if good.any():
            distance, index = cKDTree(verts[good]).query(verts[missing], workers=-1)
            mix = np.clip(1 - distance / (scale * 0.025), 0, 1)[:, None]
            rgb[missing] = rgb[missing] * (1 - mix) + rgb[good][index] * mix
    print(f"paint: projected {good.mean():.0%} of vertices", flush=True)
    raw.save(out, verts, tris, rgb)


if __name__ == "__main__":
    paint(*sys.argv[1:4], dict(zip(TURN, sys.argv[4:], strict=True)))
