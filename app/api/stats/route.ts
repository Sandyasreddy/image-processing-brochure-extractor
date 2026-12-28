import type { NextRequest } from "next/server"

import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { projectFigureStats } from "@/services/store/review"

export async function GET(request: NextRequest) {
  const { error } = await requireSession()
  if (error) return error

  const projectId = request.nextUrl.searchParams.get("projectId")
  if (!projectId) return apiError(400, "projectId is required")

  return apiOk(await projectFigureStats(projectId))
}
