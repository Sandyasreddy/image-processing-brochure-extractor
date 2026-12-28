/**
 * Image -> model input tensor.
 *
 * Both choices below were settled by measuring against the Python/PyTorch
 * reference on 27 real brochure pages, not by reading documentation — the ONNX
 * exporter's example and ultralytics' own predict path disagree with each other.
 * Re-run scripts/parity-check.mts if you change either. The failure mode is
 * subtly worse boxes, never an error.
 *
 *  1. CHANNEL ORDER IS BGR. Measured: BGR finds the same figures as RGB with
 *     less than half the false positives (5 vs 12 spurious boxes at conf 0.25).
 *
 *  2. THE LETTERBOX PADS TO A STRIDE MULTIPLE, NOT A SQUARE. Brochure pages are
 *     wide (~4250x2550 at 300 DPI); padding those into a 1024 square makes ~40%
 *     of the model's input flat grey, which measurably degrades detection.
 *     Padding only to the next multiple of 32 keeps the input tight.
 */
import sharp from "sharp"

import { YOLO } from "@/lib/constants"

export interface Letterbox {
  tensor: Float32Array
  /** Scale applied to the original image to fit the box. */
  gain: number
  /** Centering pad, in input-space pixels. */
  padX: number
  padY: number
  originalWidth: number
  originalHeight: number
  /** Padded input dimensions — the tensor's W and H. */
  boxWidth: number
  boxHeight: number
}

export async function letterbox(input: Buffer | string): Promise<Letterbox> {
  const image = sharp(input, { failOn: "none" })
  const meta = await image.metadata()
  const originalWidth = meta.width
  const originalHeight = meta.height
  if (!originalWidth || !originalHeight) {
    throw new Error("cannot read image dimensions for layout detection")
  }

  // Scale the long side to imgsz, preserving aspect ratio.
  const gain = Math.min(YOLO.imgsz / originalWidth, YOLO.imgsz / originalHeight)
  // Round as cv2.resize does, so coordinates line up with the reference.
  const resizedWidth = Math.round(originalWidth * gain)
  const resizedHeight = Math.round(originalHeight * gain)

  const boxWidth = Math.ceil(resizedWidth / YOLO.stride) * YOLO.stride
  const boxHeight = Math.ceil(resizedHeight / YOLO.stride) * YOLO.stride
  const padX = (boxWidth - resizedWidth) / 2
  const padY = (boxHeight - resizedHeight) / 2

  const { data } = await image
    .resize(resizedWidth, resizedHeight, { fit: "fill", kernel: "linear" })
    .extend({
      top: Math.floor(padY),
      bottom: Math.ceil(padY),
      left: Math.floor(padX),
      right: Math.ceil(padX),
      background: {
        r: YOLO.letterboxFill,
        g: YOLO.letterboxFill,
        b: YOLO.letterboxFill,
        alpha: 1,
      },
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  // HWC RGB uint8 -> CHW BGR float32 normalised to [0,1].
  const plane = boxWidth * boxHeight
  const tensor = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    const src = i * 3
    tensor[i] = data[src + 2] / 255 // B
    tensor[plane + i] = data[src + 1] / 255 // G
    tensor[2 * plane + i] = data[src] / 255 // R
  }

  return { tensor, gain, padX, padY, originalWidth, originalHeight, boxWidth, boxHeight }
}
