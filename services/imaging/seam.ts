/**
 * Deterministic seam detection for splitting a crop that holds two distinct
 * images side by side.
 *
 * This exists because the vision model's own bounding boxes are not usable for
 * this: it generates coordinates as language rather than measuring pixels, and
 * on real data it has missed regions entirely, returned the same region under
 * two labels, and produced coordinates outside the image. This pass measures.
 *
 * The constants are tuned against real brochures — a smaller minGapWidth starts
 * finding false seams in a floor plan's own internal whitespace.
 */
import sharp from "sharp"

import { SEAM } from "@/lib/constants"

export type Axis = "vertical" | "horizontal"

export interface SeamSplit {
  axis: Axis
  /** Regions along the split axis, as normalised [start, end] pairs. */
  regions: [number, number][]
}

/** Per-column (or per-row) variance of a greyscale image. */
async function projectVariance(
  source: Buffer | string,
  axis: Axis,
): Promise<{ variance: Float64Array; across: number; along: number }> {
  const { data, info } = await sharp(source, { failOn: "none" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width, height } = info
  // "along" is the axis we scan for gaps; "across" is what we average over.
  const along = axis === "vertical" ? width : height
  const across = axis === "vertical" ? height : width

  const variance = new Float64Array(along)
  for (let i = 0; i < along; i++) {
    let sum = 0
    let sumSquares = 0
    for (let j = 0; j < across; j++) {
      const value = axis === "vertical" ? data[j * width + i] : data[i * width + j]
      sum += value
      sumSquares += value * value
    }
    const mean = sum / across
    variance[i] = sumSquares / across - mean * mean
  }
  return { variance, across, along }
}

/**
 * Find the regions either side of any wide low-variance gutter.
 * Returns null when the image is one continuous thing.
 */
export async function findSeam(
  source: Buffer | string,
  axis: Axis = "vertical",
): Promise<SeamSplit | null> {
  const { variance, along } = await projectVariance(source, axis)

  let peak = 0
  for (const value of variance) if (value > peak) peak = value
  if (peak <= 0) return null
  const threshold = peak * SEAM.varianceThreshFrac

  // Collect runs of low-variance columns wide enough to be a real gutter.
  const gaps: [number, number][] = []
  let start: number | null = null
  for (let i = 0; i < along; i++) {
    const isGap = variance[i] < threshold
    if (isGap && start === null) start = i
    else if (!isGap && start !== null) {
      if (i - start >= SEAM.minGapWidth) gaps.push([start, i])
      start = null
    }
  }
  if (start !== null && along - start >= SEAM.minGapWidth) gaps.push([start, along])

  // A gutter touching an edge is just a margin, not a seam between two images.
  const interior = gaps.filter(([from, to]) => from > 0 && to < along)
  if (interior.length === 0) return null

  const bounds = [0, ...interior.flat(), along].sort((a, b) => a - b)
  const regions: [number, number][] = []
  let cursor = 0
  for (const edge of bounds) {
    if (edge > cursor + SEAM.minRegionSize) regions.push([cursor / along, edge / along])
    cursor = Math.max(cursor, edge)
  }

  return regions.length >= 2 ? { axis, regions } : null
}

/**
 * Try a vertical split first (side-by-side is the common layout), then
 * horizontal. Returns null when neither finds a clean seam.
 */
export async function findBestSeam(source: Buffer | string): Promise<SeamSplit | null> {
  return (await findSeam(source, "vertical")) ?? (await findSeam(source, "horizontal"))
}

/** Turn a split into normalised boxes covering the original image. */
export function seamToBoxes(split: SeamSplit): [number, number, number, number][] {
  return split.regions.map(([from, to]) =>
    split.axis === "vertical" ? [from, 0, to, 1] : [0, from, 1, to],
  )
}
