import type { NextRequest } from "next/server"
import { z } from "zod"

import { PROCESSING_ENABLED } from "@/lib/constants"
import { apiError, apiFail, apiOk, requireSession } from "@/app/api/_lib/guard"
import { prisma } from "@/lib/prisma"
import {
  addBrochure,
  listBrochures,
  needsExtraction,
  stateCounts,
  type StateFilter,
} from "@/services/store/brochures"
import { getSettings, toPipelineSettings } from "@/services/settings"

export async function GET(request: NextRequest) {
  const { error } = await requireSession()
  if (error) return error

  const params = request.nextUrl.searchParams
  const projectId = params.get("projectId")
  if (!projectId) return apiError(400, "projectId is required")

  const state = (params.get("state") ?? "all") as StateFilter
  const cursor = params.get("cursor")
  const limit = Number(params.get("limit") ?? 40)

  const [page, counts] = await Promise.all([
    listBrochures({ projectId, state, cursor, limit }),
    // Cheap enough to send with every page, and it keeps the strip honest while
    // the worker is moving brochures between states underneath.
    stateCounts(projectId),
  ])
  return apiOk({ ...page, counts })
}

/**
 * Upload one or more PDFs. A file whose bytes are already known is attached to
 * the project without queueing any work — that is the dedup rule, and the
 * response says which files it applied to.
 */
export async function POST(request: NextRequest) {
  const { user, error } = await requireSession()
  if (error) return error

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return apiError(400, "expected a multipart form body")
  }

  const projectId = String(form.get("projectId") ?? "")
  if (!projectId) return apiError(400, "projectId is required")

  const files = form.getAll("files").filter((entry): entry is File => entry instanceof File)
  if (files.length === 0) return apiError(400, "no files were uploaded")

  const settings = await getSettings()
  const added: unknown[] = []
  const duplicates: string[] = []
  const errors: string[] = []

  for (const file of files) {
    const result = await addBrochure({
      bytes: Buffer.from(await file.arrayBuffer()),
      originalName: file.name,
      projectId,
      userId: user.id,
    })
    if (!result.ok) {
      errors.push(`${file.name}: ${result.message}`)
      continue
    }

    // On a QC-only deployment the PDF is stored — Import from PDF needs it —
    // but nothing is queued, since no worker would ever run it.
    if (!PROCESSING_ENABLED) {
      if (!result.isNew) duplicates.push(file.name)
    } else if (result.isNew) {
      await queueExtraction(result.brochure.id, projectId, user.id, settings)
    } else {
      duplicates.push(file.name)
      // Already stored, but a previous run may have failed or been killed part
      // way. "Has an extraction ever completed" is the test, not "are there
      // figures" — a half-finished run has figures and is still not done.
      if (await needsExtraction(result.brochure.id)) {
        await queueExtraction(result.brochure.id, projectId, user.id, settings)
      }
    }
    added.push(result.brochure)
  }

  if (added.length === 0) return apiError(422, errors.join("; ") || "nothing could be stored")
  return apiOk({ added, duplicates, errors })
}

async function queueExtraction(
  brochureId: string,
  projectId: string,
  userId: string,
  settings: Awaited<ReturnType<typeof getSettings>>,
) {
  try {
    await prisma.job.create({
      data: {
        kind: "EXTRACT",
        brochureId,
        projectId,
        createdById: userId,
        settings: toPipelineSettings(settings) as unknown as object,
      },
    })
  } catch {
    // The partial unique index refused a second active job for this brochure.
    // That is the intended outcome, not an error worth surfacing.
  }
}
