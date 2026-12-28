/**
 * Background-removal suggestions on figures.
 *
 * A suggestion is a derived file plus a status. Accepting it moves the figure's
 * `storageKey` to the transparent version and keeps `originalStorageKey` where
 * it was, which is the same contract a re-crop follows — so "undo" is always
 * possible and nothing is ever destroyed by a suggestion.
 */
import fs from "node:fs/promises"
import path from "node:path"

import { Prisma } from "@/lib/generated/prisma/client"
import { BG } from "@/lib/constants"
import { prisma } from "@/lib/prisma"
import { removeBackground } from "@/services/imaging/background"
import * as storage from "@/services/storage"
import type { Result } from "@/types"
import { err } from "@/types"

/**
 * Generate a suggestion for one figure.
 *
 * Returns `applied: false` when the image has no background worth removing.
 * That is a real answer and it is recorded, so the UI can say "checked, nothing
 * to do" rather than leaving a button that silently never works.
 */
export async function suggestBackgroundRemoval(
  figureId: string,
): Promise<Result<{ applied: boolean; reason?: string; method?: string; removed?: number }>> {
  const figure = await prisma.figure.findUnique({
    where: { id: figureId },
    include: { brochure: { select: { sha256: true } } },
  })
  if (!figure) return err("NOT_FOUND", "no such figure")

  if (!figure.category || !(BG.categories as readonly string[]).includes(figure.category)) {
    return err("INVALID_INPUT", `background removal is only offered for ${BG.categories.join(", ")}`)
  }

  const source = storage.resolveKey(figure.storageKey)
  if (!source) return err("IO_ERROR", "the figure's file escapes the storage root")

  const key = storage.bgKey(figure.brochure.sha256, figure.id, figure.version)
  const destination = storage.resolveKey(key)
  if (!destination) return err("IO_ERROR", "the suggestion key escapes the storage root")
  await fs.mkdir(path.dirname(destination), { recursive: true })

  const run = await removeBackground(source, destination)
  if (!run.ok) return run

  const outcome = run.outcome
  if (!outcome.applied) {
    await prisma.figure.update({
      where: { id: figureId },
      data: { bgStatus: "NONE", bgStorageKey: null, bgMeta: outcome as object },
    })
    return { ok: true, applied: false, reason: outcome.reason }
  }

  await prisma.figure.update({
    where: { id: figureId },
    data: { bgStatus: "SUGGESTED", bgStorageKey: key, bgMeta: outcome as object },
  })
  return { ok: true, applied: true, method: outcome.method, removed: outcome.removed }
}

/**
 * Accept or reject a suggestion.
 *
 * Accepting points the figure at the transparent file. `originalStorageKey` is
 * deliberately left alone: it is the only thing that makes this reversible, and
 * a re-crop after an accepted background removal must still cut from the
 * original rather than compounding two operations.
 */
export async function decideBackground(input: {
  figureId: string
  action: "accept" | "reject"
  userId: string
  expectedVersion?: number
}): Promise<Result<{ status: string }>> {
  const figure = await prisma.figure.findUnique({ where: { id: input.figureId } })
  if (!figure) return err("NOT_FOUND", "no such figure")
  if (figure.bgStatus !== "SUGGESTED") {
    return err("INVALID_INPUT", "there is no suggestion on this figure to decide")
  }
  if (input.expectedVersion !== undefined && figure.version !== input.expectedVersion) {
    return err("VERSION_CONFLICT", "this figure changed while you were looking at it")
  }

  if (input.action === "reject") {
    await prisma.figure.update({
      where: { id: input.figureId },
      data: { bgStatus: "REJECTED", reviewedById: input.userId, reviewedAt: new Date() },
    })
    return { ok: true, status: "rejected" }
  }

  if (!figure.bgStorageKey) return err("IO_ERROR", "the suggestion has no file")

  await prisma.figure.update({
    where: { id: input.figureId },
    data: {
      storageKey: figure.bgStorageKey,
      bgStatus: "ACCEPTED",
      reviewedById: input.userId,
      reviewedAt: new Date(),
      version: { increment: 1 },
    },
  })
  return { ok: true, status: "accepted" }
}

/** Every master plan in a project that has never been checked. */
export async function pendingBackgroundCandidates(projectId: string): Promise<string[]> {
  const rows = await prisma.figure.findMany({
    where: {
      category: { in: [...BG.categories] },
      status: { in: ["APPROVED", "NEEDS_REVIEW"] },
      bgMeta: { equals: Prisma.DbNull },
      brochure: { projects: { some: { projectId } } },
    },
    select: { id: true },
    take: 500,
  })
  return rows.map((r) => r.id)
}
