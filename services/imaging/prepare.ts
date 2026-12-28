/**
 * Building the reduced-resolution copy sent to the vision model.
 *
 * The width is EXACT, never a cap. The server's GPU compute buffer grows to fit
 * the largest request it has ever seen and never shrinks for the life of the
 * process; constant-size requests keep it flat, varying ones creep upward until
 * an oversized one OOMs it. Nothing here may become "resize down to at most N".
 */
import sharp from "sharp"

import { VISION } from "@/lib/constants"

export interface PreparedImage {
  jpeg: Buffer
  base64: string
  /** Dimensions of the RESIZED image — what the prompt must be told about. */
  width: number
  height: number
  /** Dimensions of the original, for scaling any returned coordinates back up. */
  originalWidth: number
  originalHeight: number
}

export async function prepareForVision(
  source: Buffer | string,
  targetWidth: number = VISION.targetWidth,
): Promise<PreparedImage> {
  const image = sharp(source, { failOn: "none" })
  const meta = await image.metadata()
  const originalWidth = meta.width
  const originalHeight = meta.height
  if (!originalWidth || !originalHeight) {
    throw new Error("cannot read source dimensions for vision preprocessing")
  }

  const height = Math.max(1, Math.round((originalHeight * targetWidth) / originalWidth))
  const jpeg = await image
    .resize(targetWidth, height, { fit: "fill" })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: VISION.jpegQuality })
    .toBuffer()

  return {
    jpeg,
    base64: jpeg.toString("base64"),
    width: targetWidth,
    height,
    originalWidth,
    originalHeight,
  }
}

/**
 * Scale a box expressed in the resized image's pixels back to the original.
 * The model only ever sees the reduced copy, so anything it returns must come
 * through here before it touches a real file.
 */
export function scaleToOriginal(
  box: [number, number, number, number],
  prepared: Pick<PreparedImage, "width" | "height" | "originalWidth" | "originalHeight">,
): [number, number, number, number] {
  const sx = prepared.originalWidth / prepared.width
  const sy = prepared.originalHeight / prepared.height
  return [box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy]
}
