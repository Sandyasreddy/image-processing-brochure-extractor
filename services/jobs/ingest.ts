/**
 * Walk an uploaded archive and register every PDF inside it.
 *
 * The archive is attacker-controlled input even when a colleague sent it, so the
 * budgets in `ZIP` are enforced from the central directory *before* anything is
 * extracted. yauzl is the reader specifically because it parses that directory
 * first: entry names and both sizes are known up front, which makes the budget a
 * check rather than a race against a file already being written.
 */
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"

import yauzl from "yauzl"

import { PROCESSING_ENABLED, ZIP } from "@/lib/constants"
import { prisma } from "@/lib/prisma"
import { getSettings, toPipelineSettings } from "@/services/settings"
import { addBrochure, needsExtraction } from "@/services/store/brochures"
import * as storage from "@/services/storage"

export interface IngestSummary {
  found: number
  queued: number
  /** Already known by content hash — stored once, queued never. */
  duplicates: number
  skipped: { path: string; reason: string }[]
  archives: number
}

export interface IngestContext {
  jobId: string
  projectId: string
  userId: string | null
  uploadKey: string
  originalName: string
  cancelled: () => boolean
  log: (line: string) => Promise<void>
  progress: (done: number, total: number, label: string) => Promise<void>
}

export async function runIngest(ctx: IngestContext): Promise<IngestSummary> {
  const archivePath = storage.resolveKey(ctx.uploadKey)
  if (!archivePath) throw new Error("upload key escapes the storage root")

  const summary: IngestSummary = {
    found: 0,
    queued: 0,
    duplicates: 0,
    skipped: [],
    archives: 0,
  }

  const settings = toPipelineSettings(await getSettings())
  const budget = { entries: 0, uncompressed: 0 }
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "brochure-ingest-"))

  try {
    // A first pass over every nested archive, to count PDFs for the progress bar.
    const plan = await planArchive(archivePath, ctx.originalName, 1, budget, scratch, summary)
    summary.found = plan.length
    await ctx.log(
      `${ctx.originalName}: ${plan.length} PDF(s) across ${summary.archives} archive(s)`,
    )

    let done = 0
    for (const item of plan) {
      if (ctx.cancelled()) {
        await ctx.log("cancelled")
        return summary
      }

      const bytes = await fs.readFile(item.tempPath)
      const result = await addBrochure({
        bytes,
        originalName: path.basename(item.entryPath),
        projectId: ctx.projectId,
        userId: ctx.userId,
        sourcePath: item.entryPath,
        sourceZip: item.archiveName,
      })

      if (!result.ok) {
        summary.skipped.push({ path: item.entryPath, reason: result.message })
        await ctx.log(`skipped ${item.entryPath}: ${result.message}`)
      } else {
        if (!result.isNew) summary.duplicates++
        // A QC-only deployment registers the PDFs and queues nothing.
        if (PROCESSING_ENABLED && (await needsExtraction(result.brochure.id))) {
          try {
            await prisma.job.create({
              data: {
                kind: "EXTRACT",
                brochureId: result.brochure.id,
                projectId: ctx.projectId,
                createdById: ctx.userId,
                settings: settings as unknown as object,
              },
            })
            summary.queued++
          } catch {
            // The partial unique index refused a second active job for this
            // brochure. That is the design working, not a failure.
          }
        }
      }

      done++
      await ctx.progress(done, plan.length, `${done} of ${plan.length} PDFs`)
    }

    await ctx.log(
      `done — ${summary.queued} queued, ${summary.duplicates} already known, ${summary.skipped.length} skipped`,
    )
    return summary
  } finally {
    await fs.rm(scratch, { recursive: true, force: true })
  }
}

interface PlannedPdf {
  /** Full path inside the archive, kept as TEXT only — never a filesystem path. */
  entryPath: string
  /** The archive it came from, which may be a nested one. */
  archiveName: string
  tempPath: string
}

/**
 * Extract every PDF (recursing into nested archives) to scratch space, and
 * return what was found.
 *
 * Entry names are never joined onto a path. A PDF goes to a UUID temp file and
 * is later stored under its own content hash, so a "../../etc/passwd" entry name
 * is just a string that ends up in a database column. Do not "simplify" this
 * into path.join(dir, entry.fileName) — that is exactly the zip-slip bug.
 */
async function planArchive(
  archivePath: string,
  archiveName: string,
  depth: number,
  budget: { entries: number; uncompressed: number },
  scratch: string,
  summary: IngestSummary,
): Promise<PlannedPdf[]> {
  summary.archives++
  const zip = await openZip(archivePath)
  const found: PlannedPdf[] = []
  const nested: { entryPath: string; tempPath: string }[] = []

  try {
    for await (const entry of readEntries(zip)) {
      if (entry.fileName.endsWith("/")) continue // a directory record

      budget.entries++
      if (budget.entries > ZIP.maxEntries) {
        throw new Error(`archive has more than ${ZIP.maxEntries} entries`)
      }

      budget.uncompressed += entry.uncompressedSize
      if (budget.uncompressed > ZIP.maxTotalUncompressed) {
        throw new Error(
          `archive expands to more than ${(ZIP.maxTotalUncompressed / 1024 ** 3).toFixed(1)} GB`,
        )
      }

      // The classic bomb: a few KB that expands without limit.
      if (
        entry.compressedSize > 0 &&
        entry.uncompressedSize / entry.compressedSize > ZIP.maxRatio
      ) {
        throw new Error(
          `"${entry.fileName}" expands ${Math.round(
            entry.uncompressedSize / entry.compressedSize,
          )}:1, over the ${ZIP.maxRatio}:1 limit`,
        )
      }

      const lower = entry.fileName.toLowerCase()
      if (lower.endsWith(".pdf")) {
        const tempPath = path.join(scratch, `${randomUUID()}.pdf`)
        await extractEntry(zip, entry, tempPath)
        found.push({ entryPath: entry.fileName, archiveName, tempPath })
      } else if (lower.endsWith(".zip")) {
        if (depth >= ZIP.maxDepth) {
          summary.skipped.push({
            path: entry.fileName,
            reason: `nested deeper than ${ZIP.maxDepth} archives`,
          })
          continue
        }
        const tempPath = path.join(scratch, `${randomUUID()}.zip`)
        await extractEntry(zip, entry, tempPath)
        nested.push({ entryPath: entry.fileName, tempPath })
      }
    }
  } finally {
    zip.close()
  }

  for (const child of nested) {
    try {
      found.push(
        ...(await planArchive(
          child.tempPath,
          path.basename(child.entryPath),
          depth + 1,
          budget,
          scratch,
          summary,
        )),
      )
    } catch (error) {
      // One unreadable nested archive must not lose the rest of the batch.
      summary.skipped.push({ path: child.entryPath, reason: message(error) })
    }
  }

  return found
}

// ─── yauzl, promisified ─────────────────────────────────────────────────────

type Zip = yauzl.ZipFile
type Entry = yauzl.Entry

function openZip(file: string): Promise<Zip> {
  return new Promise((resolve, reject) => {
    // lazyEntries lets us pull entries one at a time rather than being pushed
    // all of them; autoClose off because we read entries after enumerating.
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error("could not open the archive"))
      else resolve(zip)
    })
  })
}

async function* readEntries(zip: Zip): AsyncGenerator<Entry> {
  const queue: Entry[] = []
  let ended = false
  let failure: Error | null = null
  let wake: (() => void) | null = null

  const ping = () => {
    wake?.()
    wake = null
  }
  zip.on("entry", (entry: Entry) => {
    queue.push(entry)
    ping()
  })
  zip.on("end", () => {
    ended = true
    ping()
  })
  zip.on("error", (error: Error) => {
    failure = error
    ended = true
    ping()
  })

  zip.readEntry()
  for (;;) {
    if (failure) throw failure
    const entry = queue.shift()
    if (entry) {
      yield entry
      zip.readEntry()
      continue
    }
    if (ended) return
    await new Promise<void>((resolve) => {
      wake = resolve
    })
  }
}

function extractEntry(zip: Zip, entry: Entry, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, async (error, stream) => {
      if (error || !stream) {
        reject(error ?? new Error(`could not read "${entry.fileName}"`))
        return
      }
      try {
        const { createWriteStream } = await import("node:fs")
        const { pipeline } = await import("node:stream/promises")
        await pipeline(stream, createWriteStream(target))
        resolve()
      } catch (streamError) {
        reject(streamError)
      }
    })
  })
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
