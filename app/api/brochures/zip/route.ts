import { createWriteStream } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"

import type { NextRequest } from "next/server"

import { apiError, apiOk, requireSession } from "@/app/api/_lib/guard"
import { ZIP } from "@/lib/constants"
import { prisma } from "@/lib/prisma"
import * as storage from "@/services/storage"

/**
 * Upload an archive. The body is the raw zip — NOT multipart.
 *
 * `request.formData()` would hold the whole archive in memory, which for a
 * multi-hundred-megabyte batch is the difference between working and an OOM.
 * The body streams straight to disk through a byte meter instead, and the work
 * of walking it is queued rather than done inline: a dropped connection then
 * costs the upload, never a half-registered batch.
 */
export async function POST(request: NextRequest) {
  const { user, error } = await requireSession()
  if (error) return error

  const projectId = request.nextUrl.searchParams.get("projectId")
  if (!projectId) return apiError(400, "projectId is required")

  const project = await prisma.project.findFirst({ where: { id: projectId, isDeleted: false } })
  if (!project) return apiError(404, "no such project", "NOT_FOUND")

  const originalName = request.nextUrl.searchParams.get("filename") ?? "upload.zip"
  if (!originalName.toLowerCase().endsWith(".zip")) {
    return apiError(400, `${originalName} is not a .zip`)
  }
  if (!request.body) return apiError(400, "expected the archive as the request body")

  const uploadId = randomUUID()
  const key = storage.uploadKey(uploadId)
  const target = storage.resolveKey(key)
  if (!target) return apiError(500, "upload key escapes the storage root")
  await fs.mkdir(path.dirname(target), { recursive: true })

  // Meter as it streams: refusing a 3 GB upload after writing it is no refusal.
  let received = 0
  const meter = new Transform({
    transform(chunk, _encoding, next) {
      received += chunk.length
      if (received > ZIP.maxBytes) {
        next(new Error(`archive is larger than ${(ZIP.maxBytes / 1024 ** 3).toFixed(1)} GB`))
        return
      }
      next(null, chunk)
    },
  })

  try {
    await pipeline(
      Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0]),
      meter,
      createWriteStream(target),
    )
  } catch (streamError) {
    await fs.rm(target, { force: true })
    return apiError(413, streamError instanceof Error ? streamError.message : "upload failed")
  }

  if (received === 0) {
    await fs.rm(target, { force: true })
    return apiError(400, "the archive was empty")
  }

  const job = await prisma.job.create({
    data: {
      kind: "INGEST",
      projectId,
      createdById: user.id,
      settings: { uploadKey: key, originalName } as unknown as object,
    },
  })

  // 202: accepted, and the result exists later.
  return apiOk({ jobId: job.id, bytes: received, originalName }, { status: 202 })
}
