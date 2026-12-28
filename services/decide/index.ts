/**
 * What happens to a classified figure.
 *
 * The bias is deliberate and asymmetric: a spurious crop is cheap because the
 * next step discards it, but a lost master plan is expensive because nobody
 * finds out. So anything uncertain goes to a human rather than to the output.
 */
import { isKeepCategory, MIN_FIGURE_SHORT_SIDE } from "@/lib/constants"
import type { Category, Classification, PipelineSettings } from "@/types"

export type Decision =
  | { action: "approve"; category: Category }
  | { action: "discard"; category: Category; reason: string }
  | { action: "split"; reasons: string[] }
  | { action: "review"; reasons: string[] }

export function decide(
  classification: Classification,
  settings: PipelineSettings,
  /** The figure's own pixel size. Optional so old callers keep working. */
  size?: { width: number; height: number },
): Decision {
  const { category, confidence, quality, issue, peoplePresent } = classification

  /**
   * Too small to be anything, decided on pixels before the model's opinion is
   * consulted. A north arrow, a bullet, a tiny icon: the model is shown a blurry
   * upscale with nothing in it and guesses. Measured, it called a 101x79 north
   * arrow floor_plan. Pixels do not guess.
   */
  if (size && Math.min(size.width, size.height) < MIN_FIGURE_SHORT_SIDE) {
    return {
      action: "discard",
      category: "other",
      reason: `too small to be a deliverable (${size.width}x${size.height}, short side under ${MIN_FIGURE_SHORT_SIDE}px)`,
    }
  }

  /**
   * Only master_plan, floor_plan and gallery are ever written to the output.
   * This is a hard rule rather than a setting, so no configuration can put a
   * logo or a stray graphic into a deliverable folder.
   *
   * Discard is a category decision, not a quality one: a logo is still a logo
   * when the model is unsure, and nobody wants it in the review queue.
   */
  if (!isKeepCategory(category)) {
    return { action: "discard", category, reason: `"${category}" is not one of the three kept categories` }
  }
  if (settings.discardCategories.includes(category)) {
    return { action: "discard", category, reason: `category "${category}" is switched off in settings` }
  }

  const reasons: string[] = []

  /**
   * A gallery image is meant to show the property. The model is asked to put an
   * image where a person is the subject into "people" (which is discarded), but
   * it under-calls that for incidental figures — someone walking through an
   * elevation render. Those are not auto-approvable: a human decides whether to
   * crop the person out or drop the image.
   */
  if (category === "gallery" && peoplePresent) {
    reasons.push("people visible in a gallery image — crop them out or discard")
  }

  if (confidence < settings.confidenceThreshold) {
    reasons.push(
      `confidence ${confidence.toFixed(2)} is below the ${settings.confidenceThreshold.toFixed(2)} threshold`,
    )
  }
  if (quality === "poor") reasons.push("model reported poor quality")

  switch (issue) {
    case "none":
      break
    case "two_distinct_images":
      // Splittable without a human: the seam pass measures pixels rather than
      // trusting the model's own coordinates, which are not pixel-accurate.
      return { action: "split", reasons: [...reasons, "two distinct images in one crop"] }
    case "tiled_repeat":
      // No reliable automatic fix exists for this. Both the model's clean_bbox
      // and an autocorrelation pass were tried against real data and both
      // failed, so this always goes to a human.
      reasons.push("tiled/repeated content — needs a manual crop")
      break
    case "cut_off":
      reasons.push("content is cut off at an edge")
      break
    case "low_res":
      reasons.push("image is blurry or pixelated")
      break
  }

  return reasons.length > 0 ? { action: "review", reasons } : { action: "approve", category }
}
