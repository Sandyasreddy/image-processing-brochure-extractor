import { apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { prisma } from "@/lib/prisma"
import { requestCancel } from "@/services/jobs/queue"

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  const job = await prisma.job.findUnique({ where: { id: (await params).id } })
  return job ? apiOk(job) : apiFail({ code: "NOT_FOUND", message: "no such job" })
}

export async function DELETE(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  const cancelled = await requestCancel((await params).id)
  return cancelled
    ? apiOk({ cancelled: true })
    : apiFail({ code: "WRONG_STATE", message: "this job has already finished" })
}
