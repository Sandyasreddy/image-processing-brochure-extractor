import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiError, apiFail, apiOk, requireAdmin } from "@/app/api/_lib/guard"
import { createUser, listUsers } from "@/services/auth/users"

export async function GET() {
  const { error } = await requireAdmin()
  if (error) return error
  return apiOk(await listUsers())
}

const schema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().optional(),
  role: z.enum(["admin", "user"]).default("user"),
})

export async function POST(request: NextRequest) {
  const { error } = await requireAdmin()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]!.message)

  const result = await createUser({ ...parsed.data, mustChangePassword: true })
  return result.ok ? apiOk(result.user, { status: 201 }) : apiFail(result)
}
