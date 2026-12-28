import type { NextRequest } from "next/server"

import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { countReviewQueue, type QueueStatus } from "@/services/store/review"

const ALLOWED: QueueStatus[] = ["NEEDS_REVIEW", "APPROVED"]

export async function GET(request: NextRequest) {
  const { error } = await requireSession()
  if (error) return error

  const projectId = request.nextUrl.searchParams.get("projectId")
  if (!projectId) return apiError(400, "projectId is required")

  const raw = request.nextUrl.searchParams.get("status")
  if (raw !== null && !ALLOWED.includes(raw as QueueStatus)) {
    return apiError(400, "status must be NEEDS_REVIEW or APPROVED")
  }

  return apiOk({ count: await countReviewQueue(projectId, (raw as QueueStatus | null) ?? undefined) })
}
