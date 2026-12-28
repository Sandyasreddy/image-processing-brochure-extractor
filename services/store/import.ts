/**
 * Importing figures a person cut out of the PDF by hand.
 *
 * The browser shows the page through react-pdf and lets someone draw a box, but
 * it never cuts pixels. It sends a page number and a box normalised to 0..1, and
 * the cut happens here, from the full-resolution page render — the same render
 * the pipeline crops from. A crop taken in the browser would be a screenshot of
 * whatever size the canvas happened to be drawn at; this is the original.
 *
 * It is the same operation as `crop_new` on an existing figure, with the page
 * as the source instead of a figure, so it reuses those helpers rather than
 * growing a second way to make a figure.
 */
import fs from "node:fs/promises"

import { isKeepCategory, RENDER } from "@/lib/constants"
import { prisma } from "@/lib/prisma"
import { cropNormalised } from "@/services/imaging/crop"
import { renderPage, resolveDpi } from "@/services/pdf/render"
import * as storage from "@/services/storage"
import { createFigure, nextIndexOnPage } from "@/services/store/figures"
import type { Category, NormBox, Result } from "@/types"
import { err } from "@/types"

export interface ImportCrop {
  page: number
  box: NormBox
  category: Category
}

/**
 * The full-resolution render of one page, rendering it now if it was never
 * stored. Pages are normally kept from extraction, but a brochure imported into
 * before it was extracted — or one whose renders were cleaned up — still works.
 */
async function pageImage(sha256: string, page: number): Promise<string | null> {
  const key = storage.pageKey(sha256, page)
  const full = storage.resolveKey(key)
  if (!full) return null
  try {
    await fs.access(full)
    return full
  } catch {
    const pdf = storage.resolveKey(storage.brochureSourceKey(sha256))
    if (!pdf) return null
    const dpi = await resolveDpi(pdf, page, RENDER.defaultDpi)
    const rendered = await renderPage(pdf, page, dpi)
    await storage.write(key, rendered.png)
    return full
  }
}

/** A box that is inverted, out of range or vanishingly small is a mis-drag. */
function validBox(box: NormBox): boolean {
  const [x1, y1, x2, y2] = box
  const inRange = box.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
  return inRange && x2 - x1 > 0.005 && y2 - y1 > 0.005
}

export async function importCrops(input: {
  brochureId: string
  userId: string
  crops: ImportCrop[]
}): Promise<Result<{ created: number; figureIds: string[] }>> {
  const brochure = await prisma.brochure.findUnique({ where: { id: input.brochureId } })
  if (!brochure) return err("NOT_FOUND", "no such brochure")

  for (const crop of input.crops) {
    if (crop.page < 1 || crop.page > brochure.pageCount) {
      return err("INVALID_INPUT", `page ${crop.page} is outside this ${brochure.pageCount}-page brochure`)
    }
    if (!validBox(crop.box)) return err("INVALID_INPUT", `the box on page ${crop.page} is not a valid region`)
    // Same rule as everywhere else: only the three kept categories are ever
    // deliverable. A logo cut by hand is still a logo.
    if (!isKeepCategory(crop.category)) {
      return err("INVALID_INPUT", `${crop.category} is not a category that can be imported`)
    }
  }

  const figureIds: string[] = []

  // Sequential, not parallel: nextIndexOnPage reads then the insert writes, and
  // two crops on the same page in flight together would claim the same index.
  for (const crop of input.crops) {
    const source = await pageImage(brochure.sha256, crop.page)
    if (!source) return err("IO_ERROR", `could not read or render page ${crop.page}`)

    const idx = await nextIndexOnPage(brochure.id, crop.page)
    const cut = await cropNormalised(source, crop.box)
    const key = storage.figureKey(brochure.sha256, crop.page, idx)
    await storage.write(key, cut.png)

    const created = await createFigure({
      brochureId: brochure.id,
      page: crop.page,
      idx,
      box: crop.box,
      // A person drew it, so there is no detector confidence to report.
      detectionConfidence: 1,
      source: "DETECTOR",
      width: cut.width,
      height: cut.height,
      storageKey: key,
      status: "APPROVED",
      origin: "REVIEW",
    })
    await prisma.figure.update({
      where: { id: created.id },
      data: {
        category: crop.category,
        reviewedById: input.userId,
        reviewedAt: new Date(),
        // A human chose the category; there is no model opinion to calibrate.
        confidenceSource: "human",
      },
    })
    figureIds.push(created.id)
  }

  return { ok: true, created: figureIds.length, figureIds }
}
