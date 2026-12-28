import type { NextRequest } from "next/server"
import { z } from "zod"

import { PROCESSING_ENABLED, PROCESSING_PAUSED_MESSAGE } from "@/lib/constants"
import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { getSettings, toPipelineSettings } from "@/services/settings"
import { processAll } from "@/services/store/brochures"

const schema = z.object({
  projectId: z.string().uuid(),
  /** "failed" turns this into a retry of everything that failed. */
  scope: z.enum(["unprocessed", "failed"]).default("unprocessed"),
})

/**
 * Queue extraction for everything in the project that has never finished one.
 *
 * Returns as soon as the rows are written. The workers take it from there, so
 * closing the tab, signing out or losing the network has no effect on the run.
 */
export async function POST(request: NextRequest) {
  const { user, error } = await requireSession()
  if (error) return error
  if (!PROCESSING_ENABLED) return apiError(409, PROCESSING_PAUSED_MESSAGE)

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const settings = toPipelineSettings(await getSettings())
  const queued = await processAll({
    projectId: parsed.data.projectId,
    userId: user.id,
    settings,
    scope: parsed.data.scope,
  })

  return apiOk({ queued }, { status: 202 })
}
