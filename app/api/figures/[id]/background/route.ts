import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { decideBackground, suggestBackgroundRemoval } from "@/services/store/background"

type Ctx = { params: Promise<{ id: string }> }

/** Generate a suggestion. Synchronous: OpenCV on one crop is seconds. */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  const result = await suggestBackgroundRemoval((await params).id)
  return result.ok ? apiOk(result) : apiFail(result)
}

const schema = z.object({
  action: z.enum(["accept", "reject"]),
  expectedVersion: z.number().int().optional(),
})

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const { user, error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const result = await decideBackground({
    figureId: (await params).id,
    userId: user.id,
    ...parsed.data,
  })
  return result.ok ? apiOk(result) : apiFail(result)
}
