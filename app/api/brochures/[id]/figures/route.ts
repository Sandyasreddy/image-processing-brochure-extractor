import { apiOk, requireSession } from "@/app/api/_lib/guard"
import { listFigures, toDto } from "@/services/store/figures"

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireSession()
  if (error) return error
  const figures = await listFigures((await params).id)
  return apiOk(figures.map(toDto))
}
