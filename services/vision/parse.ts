/**
 * Parsing the model's reply.
 *
 * Two realities drive this: the response is sometimes wrapped in a ```json
 * fence, and a language model asked for JSON will occasionally produce
 * something almost-but-not-quite valid. We recover what we can and record the
 * raw text either way, so a bad classification is explainable afterwards.
 */
import { z } from "zod"

import { CATEGORIES, ISSUES, QUALITIES } from "@/lib/constants"
import type { Category, Issue, PixelBox, Quality } from "@/types"

const bbox = z.array(z.number()).length(4)

const responseSchema = z.object({
  // Any string here, not the enum: the model sometimes invents a label of its
  // own — measured, "text_..." on text-only pages, because none of the six
  // fitted. Rejecting the whole reply for that left the figure unclassified
  // with no answer at all. normaliseCategory() below maps it instead.
  category: z.string(),
  confidence: z.number().min(0).max(1).optional(),
  people_present: z.boolean().optional(),
  quality: z.enum(QUALITIES).optional(),
  issue: z.enum(ISSUES).optional(),
  clean_bbox: z.union([bbox, z.array(z.never()).max(0)]).optional(),
  boxes: z
    .array(z.object({ label: z.string().optional(), bbox }))
    .optional(),
})

export interface ParsedClassification {
  category: Category
  confidence: number
  quality: Quality
  issue: Issue
  cleanBbox: PixelBox | null
  boxes: { label: string; bbox: PixelBox }[]
  peoplePresent: boolean
}

/**
 * Map whatever the model said onto one of the six real categories.
 *
 * An invented label is the model saying "none of these fit", which is exactly
 * what `other` means — so that is where it goes, never into a kept category.
 * The raw reply is stored on the figure, so the invented word stays visible.
 */
function normaliseCategory(raw: string): Category {
  const value = raw.trim().toLowerCase().replace(/[\s-]+/g, "_")
  if ((CATEGORIES as readonly string[]).includes(value)) return value as Category
  return "other"
}

/** Pull the first balanced JSON object out of arbitrary model prose. */
function extractJsonObject(text: string): string | null {
  const cleaned = text.replace(/```json/gi, "").replace(/```/g, "").trim()
  const start = cleaned.indexOf("{")
  if (start === -1) return null

  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < cleaned.length; i++) {
    const char = cleaned[i]
    if (escaped) { escaped = false; continue }
    if (char === "\\") { escaped = true; continue }
    if (char === '"') { inString = !inString; continue }
    if (inString) continue
    if (char === "{") depth++
    else if (char === "}") {
      depth--
      if (depth === 0) return cleaned.slice(start, i + 1)
    }
  }
  return null
}

export function parseClassification(raw: string): ParsedClassification | null {
  const json = extractJsonObject(raw)
  if (!json) return null

  let candidate: unknown
  try {
    candidate = JSON.parse(json)
  } catch {
    return null
  }

  const parsed = responseSchema.safeParse(candidate)
  if (!parsed.success) return null
  const value = parsed.data

  const cleanBbox =
    Array.isArray(value.clean_bbox) && value.clean_bbox.length === 4
      ? (value.clean_bbox as PixelBox)
      : null

  const category = normaliseCategory(value.category)

  return {
    category,
    // A model that omits confidence is not expressing certainty — treat a
    // missing value as "unknown" and let the threshold send it to review.
    confidence: value.confidence ?? 0,
    quality: value.quality ?? "good",
    // A model that says "people" has told us people are present regardless of
    // whether it filled in the flag.
    peoplePresent: value.people_present ?? category === "people",
    issue: value.issue ?? "none",
    cleanBbox,
    boxes: (value.boxes ?? []).map((entry, index) => ({
      label: entry.label ?? `region_${index + 1}`,
      bbox: entry.bbox as PixelBox,
    })),
  }
}
