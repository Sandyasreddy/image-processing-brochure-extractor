import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import { Readable } from "node:stream"

import { apiError, requireSession } from "@/app/api/_lib/guard"
import { prisma } from "@/lib/prisma"
import { brochureSourceKey, resolveKey } from "@/services/storage"

type Ctx = { params: Promise<{ id: string }> }

/**
 * The original PDF, by brochure id.
 *
 * A route rather than a link the client assembles: the storage key is derived
 * from the sha256, and building it in a component would put path construction
 * outside `services/storage` and the content hash into the URL bar.
 *
 * Served inline, with no Content-Disposition, so it opens in the browser's PDF
 * viewer instead of downloading.
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error

  const brochure = await prisma.brochure.findUnique({
    where: { id: (await params).id },
    select: { sha256: true, originalName: true },
  })
  if (!brochure) return apiError(404, "no such brochure")

  const full = resolveKey(brochureSourceKey(brochure.sha256))
  if (!full) return apiError(403, "path escapes the storage root")

  let stat
  try {
    stat = await fs.stat(full)
  } catch {
    return apiError(410, "the source PDF is no longer on disk")
  }

  return new Response(Readable.toWeb(createReadStream(full)) as ReadableStream, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(stat.size),
      "Content-Disposition": `inline; filename="${encodeURIComponent(brochure.originalName)}"`,
      // Content-addressed: these bytes never change meaning.
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  })
}
