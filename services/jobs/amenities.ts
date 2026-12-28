/**
 * The amenities pass: read every page of one brochure, merge what they say.
 *
 * Runs as its own job kind rather than inside extraction, for two reasons. It
 * reads pages where extraction reads crops, so it has nothing to share; and it
 * is the pass most likely to be re-run after a prompt change, which should not
 * mean re-rendering and re-classifying every figure.
 *
 * Pages are read at their stored resolution. That is a deliberate exception to
 * the fixed-width resize used for figures: measured on a real page, sending the
 * whole thing scaled down misread `3.26` as `3.28`, because vLLM's max_pixels
 * squeezes a 2134x1280 page to about 1MP and 6pt print does not survive it.
 * Amenity names are large enough to read at that size; area figures are not,
 * which is why this pass does not try to take them.
 */
import fs from "node:fs/promises"

import { prisma } from "@/lib/prisma"
import { mergeReadings, saveAmenities, type MergedAmenity } from "@/services/store/amenities"
import * as storage from "@/services/storage"
import { generate } from "@/services/vision/client"
import {
  AMENITIES_PROMPT,
  amenityPageSchema,
  type AmenityPageRead,
} from "@/services/vision/amenities"
import type { Settings } from "@/types"
import type { Result } from "@/types"
import { err } from "@/types"

/** Strip a ```json fence if the model added one, then validate. */
function parsePage(raw: string): AmenityPageRead | null {
  const cleaned = raw
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/, "")
    .trim()
  const start = cleaned.indexOf("{")
  const end = cleaned.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  try {
    const parsed = amenityPageSchema.safeParse(JSON.parse(cleaned.slice(start, end + 1)))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export interface AmenitiesOutcome {
  pagesRead: number
  pagesFailed: number
  amenities: MergedAmenity[]
  created: number
  updated: number
}

export async function runAmenities(input: {
  brochureId: string
  settings: Settings
  concurrency?: number
  onProgress?: (done: number, total: number) => Promise<void>
}): Promise<Result<AmenitiesOutcome>> {
  const brochure = await prisma.brochure.findUnique({ where: { id: input.brochureId } })
  if (!brochure) return err("NOT_FOUND", "no such brochure")

  const pages = Array.from({ length: brochure.pageCount }, (_, i) => i + 1)
  const readings: { page: number; read: AmenityPageRead }[] = []
  let failed = 0
  let done = 0

  // vLLM batches concurrent requests on the GPU — 10 pages took 5.3s together
  // against ~3s each alone. The limit is the same knob figures use.
  const limit = Math.max(1, (input.concurrency ?? input.settings.vlmConcurrency) || 4)
  let cursor = 0

  const worker = async () => {
    for (;;) {
      const index = cursor++
      const page = pages[index]
      if (page === undefined) return

      const full = storage.resolveKey(storage.pageKey(brochure.sha256, page))
      if (!full) {
        failed++
        continue
      }
      let bytes: Buffer
      try {
        bytes = await fs.readFile(full)
      } catch {
        // The page render was cleaned up or never written. One missing page is
        // not worth failing a ten-page brochure over.
        failed++
        continue
      }

      try {
        const result = await generate({
          url: input.settings.visionUrl,
          fallbackUrl: input.settings.visionFallbackUrl,
          model: input.settings.model,
          prompt: AMENITIES_PROMPT,
          imageBase64: bytes.toString("base64"),
        })
        const read = parsePage(result.response)
        if (read) readings.push({ page, read })
        else failed++
      } catch {
        failed++
      } finally {
        done++
        await input.onProgress?.(done, pages.length)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, pages.length) }, worker))

  const merged = mergeReadings(readings)
  const { created, updated } = await saveAmenities(input.brochureId, merged)

  return {
    ok: true,
    pagesRead: readings.length,
    pagesFailed: failed,
    amenities: merged,
    created,
    updated,
  }
}
