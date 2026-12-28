import { apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { prisma } from "@/lib/prisma"
import { serialiseExport } from "@/services/exports/serialise"

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  const row = await prisma.export.findUnique({ where: { id: (await params).id } })
  return row ? apiOk(serialiseExport(row)) : apiFail({ code: "NOT_FOUND", message: "no such export" })
}

export async function DELETE(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error
  // Conditional on the state it leaves: a finished export is not cancellable.
  const result = await prisma.export.updateMany({
    where: { id: (await params).id, status: { in: ["REQUESTED", "RUNNING"] } },
    data: { status: "CANCELLED", finishedAt: new Date() },
  })
  return result.count > 0
    ? apiOk({ cancelled: true })
    : apiFail({ code: "WRONG_STATE", message: "this export has already finished" })
}
