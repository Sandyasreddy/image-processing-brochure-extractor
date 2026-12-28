/**
 * Re-classify figures that already exist, with the current prompt and rules.
 *
 * This is what "reprocess" means for a brochure that is already extracted.
 * Re-running extraction does nothing there: it resumes from a page watermark,
 * and on a finished brochure every page is already done, so it skips them all.
 * Re-detecting would only reproduce the same crops anyway — what changes between
 * runs is the prompt and the decision rules, so that is what this re-applies.
 *
 * It never changes a person's decision. reviewedById is set by every human
 * action, Drop all included, so it is the exact line between the model's opinion
 * and someone's call. A reprocess re-makes the first and leaves the second — with
 * one narrow exception: a figure a person dropped before it ever had a category
 * gets one. That is missing data, not a decision; its status, its reviewer and
 * when they decided are never written.
 *
 * Split parents are skipped too: one was discarded *because* it was cut into
 * pieces, and re-classifying it could approve it alongside its own children.
 */
import type { Prisma } from "@/lib/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { decide } from "@/services/decide"
import * as storage from "@/services/storage"
import { classifyImage } from "@/services/vision/classify"
import type { PipelineSettings } from "@/types"

/**
 * Categories whose approvals go to review instead of being kept.
 *
 * master_plan, while one question is open: a brochure repeats a small "site key
 * plan" on every floor-plan page. They are real site drawings, so the model is
 * not wrong — but a re-classification of a 15-brochure batch returned 179
 * against an expected 30-45, and the owner chose to review them rather than
 * auto-export them. Without this, a reprocess would quietly re-approve every one
 * of them. Remove master_plan here once key plans have a rule of their own.
 */
export const REPROCESS_HOLD: readonly string[] = ["master_plan"]

export interface ReclassifyResult {
  classified: number
  failed: number
  tally: Record<string, number>
}

export async function reclassifyFigures(input: {
  where: Prisma.FigureWhereInput
  settings: PipelineSettings
  concurrency: number
  hold?: readonly string[]
  dry?: boolean
  cancelled?: () => boolean
  onProgress?: (done: number, total: number) => Promise<void>
}): Promise<ReclassifyResult> {
  const hold = new Set(input.hold ?? [])
  const rows = await prisma.figure.findMany({
    where: {
      ...input.where,
      OR: [
        // The model's own decisions: re-made in full.
        { reviewedById: null },
        // A person's decision on a figure that never got a category. Measured:
        // 36 figures extracted while the vision service was down, then dropped
        // with Drop all — unreachable by any reprocess while the rule was
        // "skip anything a person decided". Nobody judged what they ARE; they
        // were dropped before there was anything to judge. These get a
        // category, and nothing else: the drop, and who made it, stand.
        { reviewedById: { not: null }, category: null },
      ],
    },
    select: {
      id: true,
      storageKey: true,
      width: true,
      height: true,
      reviewReasons: true,
      reviewedById: true,
    },
    orderBy: [{ brochureId: "asc" }, { page: "asc" }, { idx: "asc" }],
  })
  // Split parents, filtered here: their reason is free text with a count in it.
  const todo = rows.filter((r) => !r.reviewReasons.some((reason) => reason.startsWith("split into")))

  const tally: Record<string, number> = {}
  let failed = 0
  let done = 0
  let cursor = 0

  const worker = async () => {
    for (;;) {
      if (input.cancelled?.()) return
      const row = todo[cursor++]
      if (!row) return

      const file = storage.resolveKey(row.storageKey)
      const result = file ? await classifyImage(file, input.settings) : null
      done++
      if (done % 10 === 0) await input.onProgress?.(done, todo.length)
      if (!result || !result.ok) {
        failed++
        continue
      }

      const c = result.classification
      const decision = decide(c, input.settings, { width: row.width, height: row.height })
      const held = decision.action === "approve" && hold.has(c.category)

      const status = held
        ? "NEEDS_REVIEW"
        : decision.action === "approve"
          ? "APPROVED"
          : decision.action === "discard"
            ? "DISCARDED"
            : "NEEDS_REVIEW"
      const reasons = held
        ? [`held for review: ${c.category} is not auto-kept on reprocessing`]
        : decision.action === "discard"
          ? [decision.reason]
          : decision.action === "approve"
            ? []
            : decision.action === "split"
              ? [...decision.reasons, "no automatic split on reprocessing — crop manually"]
              : decision.reasons
      const category = decision.action === "discard" ? decision.category : c.category

      const human = row.reviewedById !== null
      tally[human ? `kept-decision:${category}` : `${status}:${category}`] =
        (tally[human ? `kept-decision:${category}` : `${status}:${category}`] ?? 0) + 1
      if (input.dry) continue

      if (human) {
        // Fill in what the model thinks it is. Status, reasons, reviewer and
        // the time they decided are a person's, and are not written.
        await prisma.figure.update({
          where: { id: row.id },
          data: {
            category,
            confidence: c.confidence,
            confidenceSource: c.confidenceSource,
            quality: c.quality,
            issue: c.issue,
            peoplePresent: c.peoplePresent,
            alternatives: c.alternatives as unknown as object,
            rawResponse: c.raw,
            model: c.model,
            latencyMs: c.latencyMs,
            error: null,
            version: { increment: 1 },
          },
        })
        continue
      }

      await prisma.figure.update({
        where: { id: row.id },
        data: {
          category,
          confidence: c.confidence,
          confidenceSource: c.confidenceSource,
          quality: c.quality,
          issue: c.issue,
          peoplePresent: c.peoplePresent,
          alternatives: c.alternatives as unknown as object,
          rawResponse: c.raw,
          model: c.model,
          latencyMs: c.latencyMs,
          status,
          reviewReasons: reasons,
          error: null,
          version: { increment: 1 },
        },
      })
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, input.concurrency), todo.length) }, worker),
  )
  await input.onProgress?.(done, todo.length)
  return { classified: done - failed, failed, tally }
}
