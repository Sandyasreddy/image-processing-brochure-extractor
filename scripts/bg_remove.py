#!/usr/bin/env python3
"""
Background removal for master plans.

A Python sidecar rather than TypeScript because the algorithm genuinely needs
OpenCV: connected-component labelling, Lab colour distance and a guided filter
have no `sharp` equivalent, and hand-rolling them would be worse code than a
process boundary.

    bg_remove.py <in.png> <out.png>

Prints one JSON object to stdout describing what it did, and writes an RGBA PNG
only when it decided to act. Everything is measured on the image, so the caller
can show a human *why* a suggestion looks the way it does.

Two methods, because brochures use two different kinds of background:

  flat        The plan sits on a page colour. The background colour is known
              from the border, so this is keying, not guessing.
  desaturated The plan is printed over greyscale aerial context. The plan is
              then the only saturated thing in the frame.

Neither is a fallback for the other — they are gated on a measurement, and an
image matching neither is left alone. A full-bleed 3D render has no background
to remove, and removing one anyway is damage.
"""

import json
import sys

import cv2
import numpy as np
from scipy import ndimage

# How close to the border colour still counts as background, in Lab distance.
# Higher eats into pale plan content: measured, 42 punched holes through
# landscaped zones that 18 left alone.
FLAT_TOLERANCE = 18
# Fraction of the border that must match its own modal colour before the flat
# method applies. Measured over 31 real master plans this separates cleanly:
# keyable plans score 97-100%, full-bleed renders 6-23%.
FLAT_GATE = 0.80
# The desaturated method needs BOTH: a large saturation gap, and a background
# that is actually greyscale. The gap alone is not enough — measured, a colour
# photograph of a city scores a gap of 100 purely from sky against foliage, and
# was wrongly keyed until the median was added. Medians measured over real
# images: plan-over-grey 9, city photo 53, 3D renders 73 and 113.
SAT_GAP_GATE = 90
SAT_MEDIAN_GATE = 25
SAT_THRESHOLD = 40

ELL = lambda n: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (n, n))


def border_pixels(bgr, band=6):
    return np.concatenate(
        [
            bgr[:band].reshape(-1, 3),
            bgr[-band:].reshape(-1, 3),
            bgr[:, :band].reshape(-1, 3),
            bgr[:, -band:].reshape(-1, 3),
        ]
    )


def to_lab(bgr_pixels):
    return cv2.cvtColor(bgr_pixels.reshape(-1, 1, 3).astype(np.uint8), cv2.COLOR_BGR2LAB).astype(
        np.float32
    ).reshape(-1, 3)


def measure(bgr):
    """Everything both gates need, in one pass, so the caller can see the numbers."""
    edges = border_pixels(bgr)
    bg = np.median(edges, axis=0)
    lab_b = to_lab(np.array([bg]))[0]
    border_match = float((np.linalg.norm(to_lab(edges) - lab_b, axis=1) < FLAT_TOLERANCE).mean())

    sat = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)[:, :, 1].astype(np.float32)
    sat_median = float(np.median(sat))
    sat_gap = float(np.percentile(sat, 90) - sat_median)
    return bg, border_match, sat_gap, sat_median


def refine(bgr, blob):
    """
    Turn a coarse binary mask into a clean alpha.

    A morphological close has no idea where the edge is — it dilates and erodes,
    so it overshoots into the background and rounds every corner. The guided
    filter uses the image itself as a guide and pulls the mask back onto real
    edges; its radius must exceed how far the close overshot or it cannot reach.
    """
    guided = cv2.ximgproc.guidedFilter(
        guide=bgr, src=(blob * 255).astype(np.uint8), radius=12, eps=1e-2 * 255 * 255
    ).astype(np.float32)
    # The filter leaves a long, gentle ramp. Narrow it so the cut is crisp but
    # still anti-aliased — a hard threshold would put the staircase back.
    return (np.clip((guided / 255 - 0.40) / 0.20, 0, 1) * 255).astype(np.uint8)


def key_flat(bgr, bg):
    """
    Background is what matches the border colour AND is reachable from the border.

    Connectivity is the whole trick. A white building roof is the same colour as
    a white page; without reachability, thresholding punches holes through every
    tower on the site.
    """
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    lab_b = to_lab(np.array([bg]))[0]
    near = np.linalg.norm(lab - lab_b, axis=2) < FLAT_TOLERANCE

    labels, _ = ndimage.label(near)
    touching = set(labels[0]) | set(labels[-1]) | set(labels[:, 0]) | set(labels[:, -1])
    touching.discard(0)
    outside = np.isin(labels, list(touching))

    blob = (~outside).astype(np.uint8)
    blob = cv2.morphologyEx(blob, cv2.MORPH_CLOSE, ELL(3))
    return blob


def key_desaturated(bgr):
    """The plan is the only saturated region; the surroundings are greyscale."""
    sat = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)[:, :, 1].astype(np.float32)
    m = (sat > SAT_THRESHOLD).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, ELL(9))
    labels, n = ndimage.label(m)
    if n == 0:
        return None
    sizes = ndimage.sum(m, labels, range(1, n + 1))
    blob = (labels == int(np.argmax(sizes)) + 1).astype(np.uint8)
    blob = cv2.morphologyEx(blob, cv2.MORPH_CLOSE, ELL(21))
    return ndimage.binary_fill_holes(blob).astype(np.uint8)


def main():
    if len(sys.argv) != 3:
        print(json.dumps({"ok": False, "reason": "usage: bg_remove.py <in> <out>"}))
        return 2

    src, dst = sys.argv[1], sys.argv[2]
    bgr = cv2.imread(src, cv2.IMREAD_COLOR)
    if bgr is None:
        print(json.dumps({"ok": False, "reason": "unreadable image"}))
        return 1

    bg, border_match, sat_gap, sat_median = measure(bgr)
    stats = {
        "borderMatch": round(border_match, 4),
        "satGap": round(sat_gap, 1),
        "satMedian": round(sat_median, 1),
        "width": int(bgr.shape[1]),
        "height": int(bgr.shape[0]),
    }

    if border_match > FLAT_GATE:
        method, blob = "flat", key_flat(bgr, bg)
    elif sat_gap > SAT_GAP_GATE and sat_median < SAT_MEDIAN_GATE:
        method, blob = "desaturated", key_desaturated(bgr)
    else:
        # Neither gate applies. A full-bleed render has no background, and
        # inventing one would remove real content.
        print(json.dumps({"ok": True, "applied": False, "reason": "no_background", **stats}))
        return 0

    if blob is None or blob.sum() == 0:
        print(json.dumps({"ok": True, "applied": False, "reason": "empty_mask", **stats}))
        return 0

    alpha = refine(bgr, blob)
    removed = float((alpha <= 8).mean())

    # A mask that keeps almost everything is not worth offering, and one that
    # keeps almost nothing is a failure rather than a suggestion.
    if removed < 0.02:
        print(json.dumps({"ok": True, "applied": False, "reason": "nothing_to_remove", **stats}))
        return 0
    if removed > 0.92:
        print(json.dumps({"ok": True, "applied": False, "reason": "mask_too_aggressive", **stats}))
        return 0

    rgba = cv2.cvtColor(bgr, cv2.COLOR_BGR2BGRA)
    rgba[:, :, 3] = alpha
    ys, xs = np.nonzero(alpha > 8)
    rgba = rgba[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    cv2.imwrite(dst, rgba)

    print(
        json.dumps(
            {
                "ok": True,
                "applied": True,
                "method": method,
                "removed": round(removed, 4),
                "outWidth": int(rgba.shape[1]),
                "outHeight": int(rgba.shape[0]),
                **stats,
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
