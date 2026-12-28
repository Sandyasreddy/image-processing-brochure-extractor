import type { NextRequest } from "next/server"

import { apiError, apiOk, requireAdmin, requireSession } from "@/app/api/_lib/guard"
import { getSettings, saveSettings } from "@/services/settings"

export async function GET() {
  const { error } = await requireSession()
  if (error) return error
  return apiOk(await getSettings())
}

/** Settings change what every future job does, so only an admin may write them. */
export async function PUT(request: NextRequest) {
  const { error } = await requireAdmin()
  if (error) return error

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object") return apiError(400, "expected a JSON object")

  const result = await saveSettings(body as Record<string, unknown>)
  return result.ok ? apiOk(result.settings) : apiError(400, result.message)
}
