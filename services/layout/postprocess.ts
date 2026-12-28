/**
 * Model output -> normalised boxes.
 *
 * DocLayout-YOLO is a YOLOv10 derivative, which is NMS-free by construction:
 * the head already emits one box per object. So postprocessing is only a
 * confidence filter plus undoing the letterbox — no NMS, no anchor decoding.
 *
 * Output layout is [1, N, 6] where each row is [x1, y1, x2, y2, conf, cls] in
 * input-space (1024x1024) pixels.
 */
import type { Detection, NormBox } from "@/types"

import type { Letterbox } from "@/services/layout/preprocess"

const ROW_STRIDE = 6

export interface PostprocessOptions {
  confThreshold: number
  classNames: Record<number, string>
  /** When set, only these class labels are returned. */
  keepLabels?: string[]
}

export function postprocess(
  output: Float32Array,
  dims: readonly number[],
  box: Letterbox,
  { confThreshold, classNames, keepLabels }: PostprocessOptions,
): Detection[] {
  const rows = dims.length === 3 ? dims[1] : Math.floor(output.length / ROW_STRIDE)
  const keep = keepLabels ? new Set(keepLabels) : null
  const detections: Detection[] = []

  for (let i = 0; i < rows; i++) {
    const offset = i * ROW_STRIDE
    const confidence = output[offset + 4]
    if (!(confidence >= confThreshold)) continue

    const label = classNames[output[offset + 5] | 0] ?? String(output[offset + 5] | 0)
    if (keep && !keep.has(label)) continue

    // Undo the letterbox: remove the centering pad, then divide out the scale.
    const x1 = (output[offset] - box.padX) / box.gain
    const y1 = (output[offset + 1] - box.padY) / box.gain
    const x2 = (output[offset + 2] - box.padX) / box.gain
    const y2 = (output[offset + 3] - box.padY) / box.gain

    const normalised: NormBox = [
      clamp01(x1 / box.originalWidth),
      clamp01(y1 / box.originalHeight),
      clamp01(x2 / box.originalWidth),
      clamp01(y2 / box.originalHeight),
    ]
    if (normalised[2] <= normalised[0] || normalised[3] <= normalised[1]) continue

    detections.push({ box: normalised, label, confidence })
  }

  // Highest confidence first, matching the reference's YoloResult ordering.
  return detections.sort((a, b) => b.confidence - a.confidence)
}

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value)
