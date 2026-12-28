import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import { Readable } from "node:stream"

import { apiError, requireSession } from "@/app/api/_lib/guard"
import { prisma } from "@/lib/prisma"
import { resolveKey } from "@/services/storage"

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireSession()
  if (error) return error

  const row = await prisma.export.findUnique({
    where: { id: (await params).id },
  })
  if (!row) return apiError(404, "no such export")
  if (row.status !== "DONE" || !row.storageKey) return apiError(409, "this export is not ready")

  const full = resolveKey(row.storageKey)
  if (!full) return apiError(403, "path escapes the storage root")

  let stat
  try {
    stat = await fs.stat(full)
  } catch {
    return apiError(410, "the export file has been cleaned up")
  }

  // The tree inside is a media repository, so the file is named for what it is.
  const name = "media.zip"

  return new Response(Readable.toWeb(createReadStream(full)) as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(stat.size),
      "Content-Disposition": `attachment; filename="${name}"`,
    },
  })
}
