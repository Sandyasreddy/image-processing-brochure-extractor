/**
 * The project-wide review queue.
 *
 * Reviewing one brochure at a time is the wrong shape when a zip of sixty-five
 * lands: the work is "clear everything flagged", not "open each file in turn".
 * This is the same figures the per-brochure grid shows, sourced across the whole
 * project and paged so the size of the backlog never matters.
 */
import { prisma } from "@/lib/prisma"
import type { FigureStatus } from "@/lib/generated/prisma/client"

import { toDto, type FigureDto } from "@/services/store/figures"

const PAGE_SIZE = 48

export interface ReviewItem extends FigureDto {
  /** Which brochure it came from — the context the per-brochure view gave free. */
  brochureName: string
}

/**
 * Which project-wide queue to show.
 *
 * `NEEDS_REVIEW` is the backlog of decisions still to make; `APPROVED` is what
 * survived, gathered so it can be checked as a body of work before it ships.
 * Same query, same card, same decisions — only the status differs, so they do
 * not get to drift apart.
 */
export type QueueStatus = Extract<FigureStatus, "NEEDS_REVIEW" | "APPROVED">

export interface ReviewPage {
  items: ReviewItem[]
  nextCursor: string | null
}

const encodeCursor = (createdAt: Date, id: string) => `${createdAt.toISOString()}_${id}`

function decodeCursor(cursor: string | null): { createdAt: Date; id: string } | null {
  if (!cursor) return null
  const at = cursor.lastIndexOf("_")
  if (at <= 0) return null
  const createdAt = new Date(cursor.slice(0, at))
  return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id: cursor.slice(at + 1) }
}

export async function listReviewQueue(input: {
  projectId: string
  status?: QueueStatus
  cursor?: string | null
  limit?: number
}): Promise<ReviewPage> {
  const limit = Math.min(input.limit ?? PAGE_SIZE, 100)
  const after = decodeCursor(input.cursor ?? null)

  const rows = await prisma.figure.findMany({
    where: {
      status: input.status ?? "NEEDS_REVIEW",
      brochure: { projects: { some: { projectId: input.projectId } } },
      ...(after
        ? {
            OR: [
              { createdAt: { lt: after.createdAt } },
              { createdAt: after.createdAt, id: { lt: after.id } },
            ],
          }
        : {}),
    },
    // Figures created together stay together, so one brochure's flagged images
    // arrive as a group rather than interleaved with everything else.
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    include: { brochure: { select: { originalName: true } } },
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows

  const items: ReviewItem[] = page.map((row) => ({
    ...toDto(row),
    brochureName: row.brochure.originalName,
  }))

  const last = page.at(-1)
  return {
    items,
    nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
  }
}

/** One indexed count for the tab badge. */
export function countReviewQueue(
  projectId: string,
  status: QueueStatus = "NEEDS_REVIEW",
): Promise<number> {
  return prisma.figure.count({
    where: { status, brochure: { projects: { some: { projectId } } } },
  })
}

/**
 * Project-wide figure totals.
 *
 * One grouped query. The status panel used to sum a list that is now paged,
 * which would have quietly started reporting only the first page.
 */
export async function projectFigureStats(projectId: string) {
  const compute = await prisma.brochure.aggregate({
    where: { projects: { some: { projectId } } },
    _sum: { processingMs: true },
  })
  const rows = await prisma.figure.groupBy({
    by: ["status"],
    where: { brochure: { projects: { some: { projectId } } } },
    _count: true,
  })
  const by = Object.fromEntries(rows.map((row) => [row.status, row._count])) as Record<string, number>
  return {
    kept: by.APPROVED ?? 0,
    review: by.NEEDS_REVIEW ?? 0,
    dropped: by.DISCARDED ?? 0,
    failed: by.FAILED ?? 0,
    total: rows.reduce((sum, row) => sum + row._count, 0),
    /** Total compute across the project, excluding time spent queued. */
    processingMs: compute._sum.processingMs ?? 0,
  }
}
