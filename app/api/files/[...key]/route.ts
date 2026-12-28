import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"

import { apiError, requireSession } from "@/app/api/_lib/guard"
import { resolveKey } from "@/services/storage"

type Ctx = { params: Promise<{ key: string[] }> }

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".log": "text/plain; charset=utf-8",
}

/**
 * Serve a file from the storage root. Authenticated, and refusing any key that
 * resolves outside the root — files are never exposed as a static directory.
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { error } = await requireSession()
  if (error) return error

  const key = (await params).key.map(decodeURIComponent).join("/")
  const full = resolveKey(key)
  if (!full) return apiError(403, "path escapes the storage root")

  const type = TYPES[path.extname(full).toLowerCase()]
  if (!type) return apiError(415, "unsupported file type")

  let stat
  try {
    stat = await fs.stat(full)
    if (!stat.isFile()) return apiError(404, "not a file")
  } catch {
    return apiError(404, "no such file")
  }

  return new Response(Readable.toWeb(createReadStream(full)) as ReadableStream, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(stat.size),
      // A key is content-addressed or version-suffixed, so it never changes meaning.
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  })
}
