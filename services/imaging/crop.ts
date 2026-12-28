/**
 * Cropping always happens on the full-resolution original. A normalised box is
 * turned into pixels here, at the point of use, against the dimensions of the
 * specific image being cut — never carried around as pixels.
 */
import sharp from "sharp"

import type { NormBox, PixelBox } from "@/types"

export interface CropResult {
  png: Buffer
  width: number
  height: number
  /** Where the crop was actually taken, after clamping to the image bounds. */
  box: PixelBox
}

/** Normalised box -> integer pixel box, clamped to the image and never empty. */
export function toPixelBox(box: NormBox, width: number, height: number): PixelBox {
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value)))
  const x1 = clamp(box[0] * width, width)
  const y1 = clamp(box[1] * height, height)
  const x2 = clamp(box[2] * width, width)
  const y2 = clamp(box[3] * height, height)
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
}

export function toNormBox(box: PixelBox, width: number, height: number): NormBox {
  return [box[0] / width, box[1] / height, box[2] / width, box[3] / height]
}

/**
 * Cut a normalised box out of a full-resolution image.
 *
 * `padding` expands the box by a fraction of its own size on every side, which
 * gives a detected figure a little breathing room — YOLO boxes tend to sit
 * tight against the content and clip captions or borders.
 */
export async function cropNormalised(
  source: Buffer | string,
  box: NormBox,
  { padding = 0 }: { padding?: number } = {},
): Promise<CropResult> {
  const image = sharp(source, { failOn: "none" })
  const meta = await image.metadata()
  const width = meta.width
  const height = meta.height
  if (!width || !height) throw new Error("cannot read source dimensions for crop")

  let target = box
  if (padding > 0) {
    const w = box[2] - box[0]
    const h = box[3] - box[1]
    target = [
      box[0] - w * padding,
      box[1] - h * padding,
      box[2] + w * padding,
      box[3] + h * padding,
    ]
  }

  const [x1, y1, x2, y2] = toPixelBox(target, width, height)
  const cropWidth = Math.max(1, x2 - x1)
  const cropHeight = Math.max(1, y2 - y1)

  const png = await image
    .extract({ left: x1, top: y1, width: cropWidth, height: cropHeight })
    .png({ compressionLevel: 6 })
    .toBuffer()

  return { png, width: cropWidth, height: cropHeight, box: [x1, y1, x2, y2] }
}
