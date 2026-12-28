import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { KEEP_CATEGORIES } from "@/lib/constants"
import { importCrops } from "@/services/store/import"

const box = z.tuple([z.number(), z.number(), z.number(), z.number()])

const schema = z.object({
  // Generous but bounded: one person cutting a brochure by hand, not a bulk API.
  crops: z
    .array(
      z.object({
        page: z.number().int().min(1),
        box,
        category: z.enum(KEEP_CATEGORIES),
      }),
    )
    .min(1)
    .max(200),
})

/** Cut every box from the full-resolution page, and add them as figures at once. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const result = await importCrops({
    brochureId: (await params).id,
    userId: user.id,
    crops: parsed.data.crops,
  })
  return result.ok ? apiOk(result, { status: 201 }) : apiFail(result)
}
