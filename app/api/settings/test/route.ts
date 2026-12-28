import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { probe } from "@/services/vision/client"

const schema = z.object({
  url: z.string().url(),
  fallbackUrl: z.string().url().or(z.literal("")).optional(),
})

export async function POST(request: NextRequest) {
  const { error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const { url, fallbackUrl } = parsed.data
  const [primary, fallback] = await Promise.all([
    probe(url),
    fallbackUrl ? probe(fallbackUrl) : Promise.resolve(null),
  ])
  return apiOk({
    primary: { url, ...primary },
    fallback: fallbackUrl && fallback ? { url: fallbackUrl, ...fallback } : null,
  })
}
