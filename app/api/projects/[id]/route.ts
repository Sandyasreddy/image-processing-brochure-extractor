import type { NextRequest } from "next/server"
import { z } from "zod"

import { apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { getProject, removeProject, renameProject } from "@/services/store/projects"

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  const project = await getProject((await params).id)
  return project ? apiOk(project) : apiFail({ code: "NOT_FOUND", message: "no such project" })
}

const patchSchema = z.object({ name: z.string().min(1).max(120) })

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error

  const parsed = patchSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return apiFail({ code: "INVALID_INPUT", message: parsed.error.issues[0]!.message })
  }

  const result = await renameProject({ id: (await params).id, name: parsed.data.name })
  return result.ok ? apiOk(result.project) : apiFail(result)
}

export async function DELETE(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  const result = await removeProject((await params).id)
  return result.ok ? apiOk({ id: result.id }) : apiFail(result)
}
