import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { bulkDecide } from "@/services/store/brochures"

const schema = z.object({
  action: z.enum(["keep_all", "drop_all", "drop_unreviewed", "restore_dropped"]),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const changed = await bulkDecide({
    brochureId: (await params).id,
    action: parsed.data.action,
    userId: user.id,
  })
  return apiOk({ changed })
}
