import { apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { getBrochureDetail } from "@/services/store/brochures"

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireSession()
  if (error) return error
  const brochure = await getBrochureDetail((await params).id)
  return brochure ? apiOk(brochure) : apiFail({ code: "NOT_FOUND", message: "no such brochure" })
}
