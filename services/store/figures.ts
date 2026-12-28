/**
 * Figures belong to the brochure, not to a project — a consequence of global
 * dedup: the same PDF in two projects shares one extraction and one set of
 * review decisions.
 */
import { prisma } from "@/lib/prisma"
import type { Category, Classification, NormBox, Result } from "@/types"
import { err } from "@/types"

import type { FigureSource } from "@/lib/generated/prisma/client"

export function listFigures(brochureId: string) {
  return prisma.figure.findMany({
    where: { brochureId },
    orderBy: [{ page: "asc" }, { idx: "asc" }],
  })
}

export const getFigure = (id: string) =>
  prisma.figure.findUnique({ where: { id }, include: { brochure: true } })

/**
 * Idempotent on (brochureId, page, idx).
 *
 * A worker killed part way through a page leaves some of its figures behind.
 * Reprocessing that page must therefore be allowed to overwrite them rather
 * than collide — correctness of a resume cannot depend on guessing how far
 * through a page the previous process got.
 */
export async function createFigure(input: {
  brochureId: string
  page: number
  idx: number
  box: NormBox
  detectionConfidence: number
  source: FigureSource
  width: number
  height: number
  storageKey: string
  vlmStorageKey?: string | null
  parentFigureId?: string | null
  classification?: Classification | null
  status: "PENDING" | "APPROVED" | "NEEDS_REVIEW" | "DISCARDED" | "FAILED"
  reviewReasons?: string[]
  origin?: "PIPELINE" | "REVIEW"
  error?: string | null
}) {
  const c = input.classification
  const data = {
      brochureId: input.brochureId,
      page: input.page,
      idx: input.idx,
      box: input.box,
      detectionConfidence: input.detectionConfidence,
      source: input.source,
      width: input.width,
      height: input.height,
      storageKey: input.storageKey,
      originalStorageKey: input.storageKey,
      vlmStorageKey: input.vlmStorageKey ?? null,
      parentFigureId: input.parentFigureId ?? null,
      status: input.status,
      reviewReasons: input.reviewReasons ?? [],
      origin: input.origin ?? "PIPELINE",
      error: input.error ?? null,
      category: c?.category ?? null,
      confidence: c?.confidence ?? null,
      confidenceSource: c?.confidenceSource ?? null,
      quality: c?.quality ?? null,
      issue: c?.issue ?? null,
      peoplePresent: c?.peoplePresent ?? false,
      alternatives: (c?.alternatives ?? []) as unknown as object,
      rawResponse: c?.raw ?? null,
      model: c?.model ?? null,
      latencyMs: c?.latencyMs ?? null,
  }

  return prisma.figure.upsert({
    where: {
      brochureId_page_idx: {
        brochureId: input.brochureId,
        page: input.page,
        idx: input.idx,
      },
    },
    create: data,
    update: data,
  })
}

/**
 * A review decision. Guarded by the row's version so two people acting on the
 * same figure cannot silently overwrite each other — the loser is told.
 */
export async function applyReview(input: {
  figureId: string
  userId: string
  expectedVersion?: number
  status: "APPROVED" | "DISCARDED"
  category?: Category | null
  storageKey?: string
  width?: number
  height?: number
}): Promise<Result<{ figure: { id: string; version: number } }>> {
  const figure = await prisma.figure.findUnique({ where: { id: input.figureId } })
  if (!figure) return err("NOT_FOUND", "no such figure")
  if (input.expectedVersion !== undefined && input.expectedVersion !== figure.version) {
    return err("VERSION_CONFLICT", "someone else changed this figure — reload and try again")
  }

  const updated = await prisma.figure.updateMany({
    where: { id: input.figureId, version: figure.version },
    data: {
      status: input.status,
      category: input.category ?? figure.category,
      storageKey: input.storageKey ?? figure.storageKey,
      width: input.width ?? figure.width,
      height: input.height ?? figure.height,
      reviewReasons: input.status === "APPROVED" ? [] : ["discarded during review"],
      reviewedById: input.userId,
      reviewedAt: new Date(),
      version: { increment: 1 },
    },
  })
  if (updated.count === 0) {
    return err("VERSION_CONFLICT", "someone else changed this figure — reload and try again")
  }
  return { ok: true, figure: { id: input.figureId, version: figure.version + 1 } }
}

/** Next free index on a page, so a hand-cut figure gets a predictable filename. */
export async function nextIndexOnPage(brochureId: string, page: number): Promise<number> {
  const top = await prisma.figure.findFirst({
    where: { brochureId, page },
    orderBy: { idx: "desc" },
    select: { idx: true },
  })
  return (top?.idx ?? 0) + 1
}

export async function figureCounts(brochureId: string) {
  const rows = await prisma.figure.groupBy({
    by: ["status"],
    where: { brochureId },
    _count: true,
  })
  return Object.fromEntries(rows.map((r) => [r.status, r._count])) as Record<string, number>
}

// ─── UI shape ───────────────────────────────────────────────────────────────

/**
 * What the browser gets. Notably it carries ready-made URLs: the UI never
 * builds a storage path, which is the same rule the server follows.
 */
export interface FigureDto {
  id: string
  brochureId: string
  page: number
  index: number
  box: NormBox
  detectionConfidence: number
  source: "detector" | "full_page"
  width: number
  height: number
  status: "pending" | "approved" | "needs_review" | "discarded" | "failed"
  createdBy: "pipeline" | "review"
  reviewReasons: string[]
  parentFigureId: string | null
  version: number
  error: string | null
  imageUrl: string
  vlmUrl: string | null
  /** A background-removal suggestion, when one has been generated. */
  bgUrl: string | null
  bgStatus: "none" | "suggested" | "accepted" | "rejected"
  /** What the gate measured, so a suggestion is explainable without re-running. */
  bgMeta: {
    applied?: boolean
    reason?: string
    method?: string
    removed?: number
    borderMatch?: number
    satMedian?: number
  } | null
  classification: {
    category: Category
    confidence: number
    confidenceSource: string
    quality: string
    issue: string
    peoplePresent: boolean
    alternatives: { category: Category; probability: number }[]
  } | null
  reviewedAt: string | null
}

type FigureRow = Awaited<ReturnType<typeof listFigures>>[number]

/** Anything with a figure's own columns — the review query adds a join on top. */
type FigureLike = Omit<FigureRow, never>

const fileUrl = (key: string) => `/api/files/${key.split("/").map(encodeURIComponent).join("/")}`

export function toDto(row: FigureLike): FigureDto {
  return {
    id: row.id,
    brochureId: row.brochureId,
    page: row.page,
    index: row.idx,
    box: row.box as NormBox,
    detectionConfidence: row.detectionConfidence,
    source: row.source === "FULL_PAGE" ? "full_page" : "detector",
    width: row.width,
    height: row.height,
    status: row.status.toLowerCase() as FigureDto["status"],
    createdBy: row.origin === "REVIEW" ? "review" : "pipeline",
    reviewReasons: row.reviewReasons,
    parentFigureId: row.parentFigureId,
    version: row.version,
    error: row.error,
    imageUrl: fileUrl(row.storageKey),
    vlmUrl: row.vlmStorageKey ? fileUrl(row.vlmStorageKey) : null,
    bgUrl: row.bgStorageKey ? fileUrl(row.bgStorageKey) : null,
    bgStatus: (row.bgStatus ?? "NONE").toLowerCase() as FigureDto["bgStatus"],
    bgMeta: (row.bgMeta ?? null) as FigureDto["bgMeta"],
    classification: row.category
      ? {
          category: row.category as Category,
          confidence: row.confidence ?? 0,
          confidenceSource: row.confidenceSource ?? "none",
          quality: row.quality ?? "good",
          issue: row.issue ?? "none",
          peoplePresent: row.peoplePresent,
          alternatives: (row.alternatives ?? []) as { category: Category; probability: number }[],
        }
      : null,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  }
}
