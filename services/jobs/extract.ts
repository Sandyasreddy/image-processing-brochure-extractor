/**
 * The extraction handler: one brochure, start to finish.
 *
 * Page processing and classification overlap by one page — while the vision
 * model works through page N's figures, page N+1 is already rendering and
 * detecting. Measured on a real brochure the vision step dominates wall-clock
 * about 5:1, so a single page of lookahead hides page processing entirely.
 */
import { prisma } from "@/lib/prisma"
import type { Classification, PipelineSettings } from "@/types"

import { decide } from "@/services/decide"
import { cropNormalised } from "@/services/imaging/crop"
import { findBestSeam, seamToBoxes } from "@/services/imaging/seam"
import { heartbeat } from "@/services/jobs/queue"
import { processPage, type PageFigure } from "@/services/pipeline/page"
import { createFigure } from "@/services/store/figures"
import * as storage from "@/services/storage"
import { classifyImage } from "@/services/vision/classify"

export interface ExtractContext {
  jobId: string
  brochureId: string
  settings: PipelineSettings
  /** How many figures to classify at once. vLLM batches them on the GPU. */
  vlmConcurrency: number
  keepVlmImages: boolean
  /** True once the heartbeat reports the job was cancelled. */
  cancelled: () => boolean
  log: (line: string) => Promise<void>
}

export async function runExtraction(ctx: ExtractContext): Promise<void> {
  const brochure = await prisma.brochure.findUnique({ where: { id: ctx.brochureId } })
  if (!brochure) throw new Error("brochure row vanished mid-job")

  const pdfPath = storage.resolveKey(brochure.storageKey)
  if (!pdfPath) throw new Error("brochure storage key escapes the root")

  /**
   * Where to resume.
   *
   * `progress.done` is written only after every figure on a page has been
   * persisted, so it is a true watermark of fully-finished pages. "Which pages
   * have figures" is NOT — a page interrupted half way through has figures and
   * is not finished, and trusting it silently drops the rest of that page.
   *
   * Figure writes are idempotent as well, so an overlap here costs time and
   * never correctness.
   */
  const previous = await prisma.job.findMany({
    where: { brochureId: brochure.id, kind: "EXTRACT", id: { not: ctx.jobId } },
    select: { progress: true },
  })
  const watermark = previous.reduce((high, row) => {
    const done = (row.progress as { done?: number } | null)?.done ?? 0
    return Math.max(high, done)
  }, 0)
  if (watermark > 0) await ctx.log(`resuming after page ${watermark}`)

  const total = brochure.pageCount
  const first = watermark + 1
  // One page of lookahead: page N+1 renders and detects while page N classifies.
  let lookahead: Promise<Awaited<ReturnType<typeof processPage>>> | null =
    first <= total ? processPage(pdfPath, first, ctx.settings) : null

  for (let page = first; page <= total; page++) {
    if (ctx.cancelled()) {
      await ctx.log("cancelled")
      return
    }

    const current = lookahead!
    lookahead = page + 1 <= total ? processPage(pdfPath, page + 1, ctx.settings) : null

    const processed = await current
    await storage.write(storage.pageKey(brochure.sha256, page), processed.pagePng)
    await ctx.log(
      `page ${page}/${total}: ${processed.figures.length} figure(s)` +
        (processed.usedFullPageFallback ? " (whole page — nothing detected)" : ""),
    )

    // Figures on a page go together; pages stay strictly ordered, so the
    // resume watermark still means "every figure on every page up to here".
    await inParallel(processed.figures, ctx.vlmConcurrency, async (figure) => {
      if (ctx.cancelled()) return
      await handleFigure(ctx, brochure.id, brochure.sha256, figure, false, null)
    })

    await heartbeat(ctx.jobId, { done: page, total, label: `page ${page} of ${total}` })
  }
}

/**
 * Run `fn` over `items`, at most `limit` at a time.
 *
 * Workers pull from a shared cursor rather than being handed a slice, so one
 * slow figure does not leave the others idle. Order of completion is not
 * preserved — nothing here depends on it, because every figure writes its own
 * row keyed by (brochure, page, index).
 */
async function inParallel<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  if (limit <= 1 || items.length <= 1) {
    for (const item of items) await fn(item)
    return
  }
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      await fn(items[index]!)
    }
  })
  await Promise.all(workers)
}

async function handleFigure(
  ctx: ExtractContext,
  brochureId: string,
  sha256: string,
  figure: PageFigure,
  isChild: boolean,
  parentFigureId: string | null,
): Promise<void> {
  const key = storage.figureKey(sha256, figure.page, figure.index)
  await storage.write(key, figure.png)

  const result = await classifyImage(figure.png, ctx.settings)
  if (!result.ok) {
    await createFigure({
      brochureId,
      page: figure.page,
      idx: figure.index,
      box: figure.box,
      detectionConfidence: figure.detectionConfidence,
      source: figure.source === "full_page" ? "FULL_PAGE" : "DETECTOR",
      width: figure.width,
      height: figure.height,
      storageKey: key,
      parentFigureId,
      status: "FAILED",
      error: `${result.code}: ${result.message}`,
    })
    await ctx.log(`page ${figure.page} fig ${figure.index}: ${result.message.slice(0, 120)}`)
    return
  }

  const classification: Classification = result.classification
  let vlmStorageKey: string | null = null
  if (ctx.keepVlmImages) {
    vlmStorageKey = storage.vlmKey(sha256, figure.page, figure.index)
    await storage.write(vlmStorageKey, result.prepared.jpeg)
  }

  const decision = decide(classification, ctx.settings, {
    width: figure.width,
    height: figure.height,
  })

  // A split replaces its parent with the pieces. Children are never re-split,
  // so this cannot recurse.
  if (decision.action === "split" && !isChild) {
    const seam = await findBestSeam(figure.png)
    if (seam) {
      const parent = await createFigure({
        brochureId,
        page: figure.page,
        idx: figure.index,
        box: figure.box,
        detectionConfidence: figure.detectionConfidence,
        source: figure.source === "full_page" ? "FULL_PAGE" : "DETECTOR",
        width: figure.width,
        height: figure.height,
        storageKey: key,
        vlmStorageKey,
        parentFigureId,
        classification,
        status: "DISCARDED",
        reviewReasons: [`split into ${seam.regions.length} parts along the ${seam.axis} seam`],
      })

      for (const [offset, box] of seamToBoxes(seam).entries()) {
        const piece = await cropNormalised(figure.png, box)
        await handleFigure(
          ctx,
          brochureId,
          sha256,
          {
            page: figure.page,
            // Keep child indices clear of any sibling on the same page.
            index: figure.index * 100 + offset + 1,
            box,
            detectionConfidence: figure.detectionConfidence,
            source: figure.source,
            png: piece.png,
            width: piece.width,
            height: piece.height,
          },
          true,
          parent.id,
        )
      }
      await ctx.log(`page ${figure.page} fig ${figure.index}: split into ${seam.regions.length}`)
      return
    }
  }

  const status =
    decision.action === "approve"
      ? "APPROVED"
      : decision.action === "discard"
        ? "DISCARDED"
        : "NEEDS_REVIEW"

  const reasons =
    decision.action === "discard"
      ? [decision.reason]
      : decision.action === "approve"
        ? []
        : // A split that found no measurable seam falls through to review.
          [
            ...decision.reasons,
            ...(decision.action === "split" ? ["no clean seam found — crop manually"] : []),
          ]

  await createFigure({
    brochureId,
    page: figure.page,
    idx: figure.index,
    box: figure.box,
    detectionConfidence: figure.detectionConfidence,
    source: figure.source === "full_page" ? "FULL_PAGE" : "DETECTOR",
    width: figure.width,
    height: figure.height,
    storageKey: key,
    vlmStorageKey,
    parentFigureId,
    classification,
    status,
    reviewReasons: reasons,
  })
}
