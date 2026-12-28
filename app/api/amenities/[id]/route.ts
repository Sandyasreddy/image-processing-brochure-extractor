import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { decideAmenity } from "@/services/store/amenities"

const schema = z.object({
  action: z.enum(["approve", "discard"]),
  expectedVersion: z.number().int().optional(),
})

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const result = await decideAmenity({ id: (await params).id, userId: user.id, ...parsed.data })
  if (result.ok) return apiOk({ ok: true })
  return apiError(result.code === "NOT_FOUND" ? 404 : 409, result.code)
}
