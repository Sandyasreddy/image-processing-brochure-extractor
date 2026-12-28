import type { NextRequest } from "next/server"
import { z } from "zod"

import { PROCESSING_ENABLED, PROCESSING_PAUSED_MESSAGE } from "@/lib/constants"
import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { Prisma } from "@/lib/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { getSettings, toPipelineSettings } from "@/services/settings"

export async function GET(request: NextRequest) {
  const { error } = await requireSession()
  if (error) return error
  const projectId = request.nextUrl.searchParams.get("projectId")
  // INGEST jobs belong here too: to the user they are the same queue.
  const scope: Prisma.JobWhereInput = {
    ...(projectId ? { projectId } : {}),
    kind: { in: ["EXTRACT", "INGEST"] },
  }

  /**
   * Queue order, which is not the same as newest-first.
   *
   * The worker claims with `ORDER BY created_at` — oldest first. Listing these
   * descending showed the panel in exactly reverse: the row at the top was the
   * last one that would run. Running jobs come first, then the queue in the
   * order it will actually be worked.
   */
  const [active, recent] = await Promise.all([
    prisma.job.findMany({
      where: { ...scope, status: { in: ["RUNNING", "CANCEL_REQUESTED", "QUEUED"] } },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      take: 200,
      include: { brochure: { select: { originalName: true, pageCount: true, id: true } } },
    }),
    prisma.job.findMany({
      where: { ...scope, status: { in: ["DONE", "FAILED", "CANCELLED"] } },
      orderBy: { finishedAt: "desc" },
      take: 10,
      include: { brochure: { select: { originalName: true, pageCount: true, id: true } } },
    }),
  ])

  // RUNNING before CANCEL_REQUESTED before QUEUED; within each, oldest first.
  const rank = (status: string) => (status === "RUNNING" ? 0 : status === "CANCEL_REQUESTED" ? 1 : 2)
  active.sort((a, b) => rank(a.status) - rank(b.status) || +a.createdAt - +b.createdAt)

  // Position in the queue, so a waiting row can say how far off it is.
  let waiting = 0
  const withPosition = active.map((job) => ({
    ...job,
    position: job.status === "QUEUED" ? ++waiting : null,
  }))

  return apiOk([...withPosition, ...recent.map((job) => ({ ...job, position: null }))])
}

const schema = z.object({ brochureIds: z.array(z.string().uuid()).min(1), projectId: z.string().uuid() })

/** Re-queue extraction for brochures that already exist (a retry, or a rerun). */
export async function POST(request: NextRequest) {
  const { user, error } = await requireSession()
  if (error) return error
  if (!PROCESSING_ENABLED) return apiError(409, PROCESSING_PAUSED_MESSAGE)

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const settings = toPipelineSettings(await getSettings())
  const queued: string[] = []
  const skipped: string[] = []

  for (const brochureId of parsed.data.brochureIds) {
    try {
      const job = await prisma.job.create({
        data: {
          kind: "EXTRACT",
          brochureId,
          projectId: parsed.data.projectId,
          createdById: user.id,
          settings: settings as unknown as object,
        },
      })
      queued.push(job.id)
    } catch {
      // Already queued or running — the partial unique index said so.
      skipped.push(brochureId)
    }
  }
  return apiOk({ queued, skipped })
}
