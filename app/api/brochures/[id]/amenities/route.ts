import type { NextRequest } from "next/server"

import { PROCESSING_ENABLED, PROCESSING_PAUSED_MESSAGE } from "@/lib/constants"
import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { prisma } from "@/lib/prisma"
import { listAmenities } from "@/services/store/amenities"

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  return apiOk(await listAmenities((await params).id))
}

/** Queue a read of every page. Its own job kind, so re-running it after a
 *  prompt change does not re-extract a single figure. */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { user, error } = await requireSession()
  if (error) return error
  if (!PROCESSING_ENABLED) return apiError(409, PROCESSING_PAUSED_MESSAGE)

  const brochureId = (await params).id
  const brochure = await prisma.brochure.findUnique({ where: { id: brochureId } })
  if (!brochure) return apiError(404, "no such brochure")

  const inFlight = await prisma.job.findFirst({
    where: { brochureId, kind: "AMENITIES", status: { in: ["QUEUED", "RUNNING"] } },
  })
  if (inFlight) return apiOk({ jobId: inFlight.id, alreadyQueued: true })

  const job = await prisma.job.create({
    data: { brochureId, kind: "AMENITIES", createdById: user.id },
  })
  return apiOk({ jobId: job.id, alreadyQueued: false })
}
