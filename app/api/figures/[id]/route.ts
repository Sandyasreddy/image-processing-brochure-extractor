import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { CATEGORIES, isKeepCategory } from "@/lib/constants"
import { prisma } from "@/lib/prisma"
import type { Category, NormBox } from "@/types"

import { cropNormalised } from "@/services/imaging/crop"
import { applyReview, createFigure, getFigure, nextIndexOnPage } from "@/services/store/figures"
import * as storage from "@/services/storage"

const schema = z.object({
  /**
   * `recrop` replaces the figure in place; `crop_new` cuts an additional asset
   * out of it and leaves the original — one detected box holding two images.
   */
  action: z.enum(["approve", "discard", "recrop", "crop_new"]),
  category: z.enum(CATEGORIES).optional(),
  crop: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  expectedVersion: z.number().int().optional(),
})

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const figure = await getFigure((await params).id)
  if (!figure) return apiFail({ code: "NOT_FOUND", message: "no such figure" })

  const { action, crop, expectedVersion } = parsed.data
  const category: Category = parsed.data.category ?? figure.category ?? "other"

  if (action !== "discard" && !isKeepCategory(category)) {
    // Approving into a category that is never saved is a discard by another name.
    const result = await applyReview({
      figureId: figure.id,
      userId: user.id,
      expectedVersion,
      status: "DISCARDED",
    })
    return result.ok ? apiOk(result.figure) : apiFail(result)
  }

  // Cut a second asset out of this figure, leaving the original untouched.
  if (action === "crop_new") {
    if (!crop) return apiError(400, "crop_new requires a crop box")

    const source = storage.resolveKey(figure.storageKey)
    if (!source) return apiError(500, "figure storage key escapes the root")

    const idx = await nextIndexOnPage(figure.brochureId, figure.page)
    const cut = await cropNormalised(source, crop as NormBox)
    const key = storage.figureKey(figure.brochure.sha256, figure.page, idx)
    await storage.write(key, cut.png)

    const created = await createFigure({
      brochureId: figure.brochureId,
      page: figure.page,
      idx,
      box: crop as NormBox,
      detectionConfidence: figure.detectionConfidence,
      source: figure.source,
      width: cut.width,
      height: cut.height,
      storageKey: key,
      parentFigureId: figure.id,
      status: "APPROVED",
      origin: "REVIEW",
    })
    await prisma.figure.update({
      where: { id: created.id },
      data: { category, reviewedById: user.id, reviewedAt: new Date() },
    })
    return apiOk(created, { status: 201 })
  }

  if (action === "discard") {
    const result = await applyReview({
      figureId: figure.id,
      userId: user.id,
      expectedVersion,
      status: "DISCARDED",
    })
    return result.ok ? apiOk(result.figure) : apiFail(result)
  }

  // approve, optionally after re-cropping.
  let storageKey = figure.storageKey
  let width = figure.width
  let height = figure.height

  if (action === "recrop") {
    if (!crop) return apiError(400, "recrop requires a crop box")
    // Cut from the ORIGINAL, never from a previous derivative, so repeated
    // crops do not compound. The original is never overwritten.
    const source = storage.resolveKey(figure.originalStorageKey)
    if (!source) return apiError(500, "figure storage key escapes the root")

    const cut = await cropNormalised(source, crop as NormBox)
    storageKey = storage.derivedKey(figure.brochure.sha256, figure.id, figure.version + 1)
    await storage.write(storageKey, cut.png)
    width = cut.width
    height = cut.height
  }

  const result = await applyReview({
    figureId: figure.id,
    userId: user.id,
    expectedVersion,
    status: "APPROVED",
    category,
    storageKey,
    width,
    height,
  })
  return result.ok ? apiOk(result.figure) : apiFail(result)
}
