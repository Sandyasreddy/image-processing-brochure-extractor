/**
 * Export builds a zip of approved figures on demand.
 *
 * There is no output tree on disk: a figure's category is a column, so the zip
 * is assembled from whatever the rows say at the moment it is asked for. That
 * removes the whole class of bug where re-categorising something leaves a stale
 * copy behind in a folder named after the old category.
 */
import { createWriteStream } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"

// archiver 8 is ESM and class-based: the old `archiver("zip", opts)` factory is
// gone, replaced by named archive classes.
import { ZipArchive } from "archiver"

import { prisma } from "@/lib/prisma"
import type { Category, Result } from "@/types"
import { err } from "@/types"

import * as storage from "@/services/storage"

/**
 * The media tree uses its own folder names, which are not our category names.
 * `floor_plan` is a unit plan in that vocabulary, and `master_plan` loses its
 * underscore. Mapping here rather than renaming the category keeps the database
 * speaking one language and the deliverable speaking the other.
 */
const MEDIA_FOLDER: Partial<Record<Category, string>> = {
  gallery: "gallery",
  master_plan: "masterplan",
  floor_plan: "unitplan",
}

const pad3 = (n: number) => String(n).padStart(3, "0")

/**
 * The top-level folder for a brochure: its RERA id, which is the filename with
 * the extension dropped. Anything outside `[A-Za-z0-9._-]` is collapsed so the
 * name is safe on Windows, where this tree is consumed.
 */
function projectFolder(originalName: string): string {
  const base = originalName.replace(/\.pdf$/i, "").replace(/[^\w.-]+/g, "_")
  return base.length > 0 ? base : "unknown"
}

export interface ExportFilter {
  categories?: Category[]
  brochureIds?: string[]
}

/**
 * Ask for an export. The same filter asked for twice while the first is still
 * running is one export — enforced by a partial unique index, so two clicks at
 * the same instant cannot both create a row.
 */
export async function requestExport(input: {
  projectId: string
  userId: string
  filter: ExportFilter
}): Promise<Result<{ export: { id: string; status: string } }>> {
  const filter = normaliseFilter(input.filter)

  const inFlight = await prisma.export.findFirst({
    where: {
      projectId: input.projectId,
      status: { in: ["REQUESTED", "RUNNING"] },
      filter: { equals: filter as unknown as object },
    },
  })
  if (inFlight) return { ok: true, export: inFlight }

  try {
    const created = await prisma.export.create({
      data: {
        projectId: input.projectId,
        requestedById: input.userId,
        filter: filter as unknown as object,
      },
    })
    return { ok: true, export: created }
  } catch {
    const raced = await prisma.export.findFirst({
      where: {
        projectId: input.projectId,
        status: { in: ["REQUESTED", "RUNNING"] },
        filter: { equals: filter as unknown as object },
      },
    })
    return raced
      ? { ok: true, export: raced }
      : err("IO_ERROR", "could not queue the export")
  }
}

/** Stable key order, so two identical requests hash the same. */
function normaliseFilter(filter: ExportFilter): ExportFilter {
  return {
    categories: [...(filter.categories ?? [])].sort(),
    brochureIds: [...(filter.brochureIds ?? [])].sort(),
  }
}

/** Claim the oldest requested export. Concurrency is one at a time, globally. */
export async function claimNextExport(): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "export"
       SET status = 'RUNNING', started_at = now(), heartbeat_at = now(),
           stage = 'Starting', progress = 0, updated_at = now()
     WHERE id = (
       SELECT id FROM "export"
        WHERE status = 'REQUESTED'
        ORDER BY created_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
    RETURNING id::text AS id
  `
  return rows[0]?.id ?? null
}

export async function runExport(
  exportId: string,
  onProgress?: (stage: string, progress: number) => Promise<void>,
): Promise<void> {
  const row = await prisma.export.findUnique({ where: { id: exportId } })
  if (!row) return

  const filter = row.filter as ExportFilter
  const categories = (filter.categories ?? []).length > 0 ? filter.categories : undefined

  const figures = await prisma.figure.findMany({
    where: {
      status: "APPROVED",
      ...(categories ? { category: { in: categories as Category[] } } : {}),
      brochure: {
        projects: { some: { projectId: row.projectId } },
        ...(filter.brochureIds?.length ? { id: { in: filter.brochureIds } } : {}),
      },
    },
    include: { brochure: true },
    orderBy: [{ brochureId: "asc" }, { page: "asc" }, { idx: "asc" }],
  })

  if (figures.length === 0) {
    await prisma.export.update({
      where: { id: exportId },
      data: {
        status: "FAILED",
        error: "nothing approved matches this filter",
        finishedAt: new Date(),
      },
    })
    return
  }

  const key = storage.exportKey(exportId)
  const full = storage.resolveKey(key)
  if (!full) throw new Error("export key escapes the storage root")
  await fs.mkdir(path.dirname(full), { recursive: true })

  // Write to .part and rename, so a crash never leaves a half zip that looks done.
  const partial = `${full}.part`
  const archive = new ZipArchive({ zlib: { level: 6 } })
  const sink = createWriteStream(partial)
  const closed = new Promise<void>((resolve, reject) => {
    sink.on("close", () => resolve())
    sink.on("error", reject)
    archive.on("error", reject)
  })
  archive.pipe(sink)

  let added = 0
  // Sequence numbers run per brochure and per category, so every folder starts
  // at 001 regardless of which page the image came off.
  const sequence = new Map<string, number>()
  const brochuresSeen = new Map<string, (typeof figures)[number]["brochure"]>()
  const paths = new Map<string, (typeof figures)[number]>()

  for (const figure of figures) {
    const source = storage.resolveKey(figure.storageKey)
    if (!source) continue
    try {
      await fs.access(source)
    } catch {
      continue // the row outlived its file; skip rather than fail the whole zip
    }

    // Only the three kept categories have a folder in this tree. Nothing else
    // can be APPROVED, but skip rather than mis-file if that ever changes.
    const folder = figure.category ? MEDIA_FOLDER[figure.category as Category] : undefined
    if (!folder) continue
    const project = projectFolder(figure.brochure.originalName)
    const counterKey = `${project}/${folder}`
    const next = (sequence.get(counterKey) ?? 0) + 1
    sequence.set(counterKey, next)

    const zipPath = `${project}/${folder}/${pad3(next)}.png`
    archive.file(source, { name: zipPath })
    paths.set(zipPath, figure)
    brochuresSeen.set(project, figure.brochure)
    added++
    if (added % 25 === 0) {
      const pct = Math.round((added / figures.length) * 100)
      await onProgress?.(`Adding images (${added}/${figures.length})`, pct)
    }
  }

  // The source PDF travels with its images, under the name the layout expects.
  // Only for brochures that contributed something: an empty project folder
  // holding nothing but a PDF is not what the consumer of this tree wants.
  for (const [project, brochure] of brochuresSeen) {
    const pdf = storage.resolveKey(storage.brochureSourceKey(brochure.sha256))
    if (!pdf) continue
    try {
      await fs.access(pdf)
    } catch {
      continue
    }
    archive.file(pdf, { name: `${project}/brochure/brochure.pdf` })
  }

  // A manifest, so the zip explains itself without the database.
  archive.append(
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        projectId: row.projectId,
        filter,
        count: added,
        layout: "<rera-id>/{brochure,gallery,masterplan,unitplan}",
        projects: [...brochuresSeen.entries()].map(([folder, brochure]) => ({
          folder,
          brochure: brochure.originalName,
          sha256: brochure.sha256,
        })),
        // Keyed by the path in this zip, so an image can be traced back to the
        // page it was cut from without consulting the database.
        files: Object.fromEntries(
          [...paths.entries()].map(([zipPath, f]) => [
            zipPath,
            {
              brochure: f.brochure.originalName,
              page: f.page,
              index: f.idx,
              category: f.category,
              confidence: f.confidence,
              width: f.width,
              height: f.height,
            },
          ]),
        ),
      },
      null,
      2,
    ),
    { name: "manifest.json" },
  )

  await onProgress?.("Compressing", 95)
  await archive.finalize()
  await closed
  await fs.rename(partial, full)

  const { size } = await fs.stat(full)
  await prisma.export.update({
    where: { id: exportId },
    data: {
      status: "DONE",
      storageKey: key,
      sizeBytes: BigInt(size),
      fileCount: added,
      stage: "Ready",
      progress: 100,
      finishedAt: new Date(),
    },
  })
}

/** Stale RUNNING exports would otherwise hold the single-slot queue forever. */
export async function failStaleExports(maxAgeMs = 300_000): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeMs)
  const result = await prisma.export.updateMany({
    where: {
      status: "RUNNING",
      OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null }],
    },
    data: {
      status: "FAILED",
      error: "The worker stopped while this export was running",
      finishedAt: new Date(),
    },
  })
  return result.count
}
