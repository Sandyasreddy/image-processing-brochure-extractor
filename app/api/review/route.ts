import type { NextRequest } from "next/server"

import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { listReviewQueue, type QueueStatus } from "@/services/store/review"

/** Only these two are project-wide queues; anything else is not offered. */
const ALLOWED: QueueStatus[] = ["NEEDS_REVIEW", "APPROVED"]

export async function GET(request: NextRequest) {
  const { error } = await requireSession()
  if (error) return error

  const params = request.nextUrl.searchParams
  const projectId = params.get("projectId")
  if (!projectId) return apiError(400, "projectId is required")

  const raw = params.get("status")
  if (raw !== null && !ALLOWED.includes(raw as QueueStatus)) {
    return apiError(400, "status must be NEEDS_REVIEW or APPROVED")
  }

  return apiOk(
    await listReviewQueue({
      projectId,
      status: (raw as QueueStatus | null) ?? "NEEDS_REVIEW",
      cursor: params.get("cursor"),
      limit: Number(params.get("limit") ?? 48),
    }),
  )
}
