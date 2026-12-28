import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { CATEGORIES } from "@/lib/constants"
import { prisma } from "@/lib/prisma"
import { requestExport } from "@/services/exports"
import { serialiseExport } from "@/services/exports/serialise"

export async function GET(request: NextRequest) {
  const { error } = await requireSession()
  if (error) return error
  const projectId = request.nextUrl.searchParams.get("projectId")
  if (!projectId) return apiError(400, "projectId is required")

  const exports = await prisma.export.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    take: 20,
  })

  // "Queued · 2 ahead" needs a position, which is cheapest from one ordered list.
  const waiting = await prisma.export.findMany({
    where: { status: "REQUESTED" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  })
  const position = new Map(waiting.map((row, index) => [row.id, index]))

  return apiOk(
    exports.map((row) => ({ ...serialiseExport(row), ahead: position.get(row.id) ?? null })),
  )
}

const schema = z.object({
  projectId: z.string().uuid(),
  categories: z.array(z.enum(CATEGORIES)).optional(),
  brochureIds: z.array(z.string().uuid()).optional(),
})

export async function POST(request: NextRequest) {
  const { user, error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const result = await requestExport({
    projectId: parsed.data.projectId,
    userId: user.id,
    filter: { categories: parsed.data.categories, brochureIds: parsed.data.brochureIds },
  })
  // 202: accepted, and it will exist later. Only id and status go back — the
  // row also carries a bigint that JSON cannot serialise, and the client polls
  // the GET for everything else anyway.
  return result.ok
    ? apiOk({ id: result.export.id, status: result.export.status }, { status: 202 })
    : apiFail(result)
}
