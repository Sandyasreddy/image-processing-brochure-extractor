import type { NextRequest } from "next/server"
import { z } from "zod"

import { PROCESSING_ENABLED, PROCESSING_PAUSED_MESSAGE } from "@/lib/constants"
import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { getSettings, toPipelineSettings } from "@/services/settings"
import { reprocessAll } from "@/services/store/brochures"

const schema = z.object({ projectId: z.string().uuid() })

/**
 * Queue the whole project again: extraction for anything never extracted, a
 * re-classification for everything that was. A person's decisions survive it.
 *
 * Returns as soon as the rows are written, like Process all.
 */
export async function POST(request: NextRequest) {
  const { user, error } = await requireSession()
  if (error) return error
  if (!PROCESSING_ENABLED) return apiError(409, PROCESSING_PAUSED_MESSAGE)

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const result = await reprocessAll({
    projectId: parsed.data.projectId,
    userId: user.id,
    settings: toPipelineSettings(await getSettings()),
  })
  return apiOk(result, { status: 202 })
}
