import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { createProject, ensureDefaultProject, listProjects } from "@/services/store/projects"

export async function GET() {
  const { user, error } = await requireSession()
  if (error) return error
  await ensureDefaultProject(user.id)
  return apiOk(await listProjects())
}

const schema = z.object({ name: z.string().min(1).max(120) })

export async function POST(request: NextRequest) {
  const { user, error } = await requireSession()
  if (error) return error

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiFail({ code: "INVALID_INPUT", message: parsed.error.issues[0]!.message })

  const result = await createProject({ name: parsed.data.name, userId: user.id })
  return result.ok ? apiOk(result.project, { status: 201 }) : apiFail(result)
}
