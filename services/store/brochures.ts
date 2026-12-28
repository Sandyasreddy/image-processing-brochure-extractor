/**
 * Brochures are keyed by the SHA-256 of their bytes. That is the whole dedup
 * story: the same file added twice — renamed, or into another project — finds
 * the existing row and the extraction that already ran against it.
 */
import { Prisma } from "@/lib/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import type { Result } from "@/types"
import { err } from "@/types"

import { KEEP_CATEGORIES } from "@/lib/constants"
import { getPageCount } from "@/services/pdf/render"
import * as storage from "@/services/storage"

export interface AddResult {
  brochure: { id: string; sha256: string; originalName: string; pageCount: number; bytes: number }
  /** False when this file had already been stored — no job is queued. */
  isNew: boolean
}

/**
 * Store a PDF and attach it to a project.
 *
 * Returns `isNew: false` when the bytes were already known, which is the signal
 * for the caller not to queue an extraction.
 */
export async function addBrochure(input: {
  bytes: Buffer
  originalName: string
  projectId: string
  /** Null when the CLI enqueues it — there is no signed-in user there. */
  userId: string | null
  /** Where it sat inside the archive it arrived in, when it came from one. */
  sourcePath?: string | null
  sourceZip?: string | null
}): Promise<Result<AddResult>> {
  const digest = storage.sha256(input.bytes)

  const existing = await prisma.brochure.findUnique({ where: { sha256: digest } })
  if (existing) {
    await prisma.projectBrochure.upsert({
      where: { projectId_brochureId: { projectId: input.projectId, brochureId: existing.id } },
      create: {
        projectId: input.projectId,
        brochureId: existing.id,
        addedById: input.userId ?? null,
        sourcePath: input.sourcePath ?? null,
        sourceZip: input.sourceZip ?? null,
      },
      // Keep the first recorded origin: the earliest answer to "where did this
      // come from" is the useful one, not the most recent re-upload.
      update: {},
    })
    return { ok: true, brochure: existing, isNew: false }
  }

  // Write the file before the row: a file with no row is garbage we can sweep,
  // but a row pointing at a file that was never written is a broken record.
  const key = storage.brochureSourceKey(digest)
  await storage.write(key, input.bytes)

  let pageCount: number
  try {
    const full = storage.resolveKey(key)
    if (!full) throw new Error("storage key escaped the root")
    pageCount = await getPageCount(full)
  } catch (error) {
    await storage.remove(key)
    return err("PDF_UNREADABLE", `${input.originalName} could not be opened: ${message(error)}`)
  }

  try {
    const brochure = await prisma.brochure.create({
      data: {
        sha256: digest,
        originalName: input.originalName,
        bytes: input.bytes.length,
        pageCount,
        storageKey: key,
        projects: {
          create: {
            projectId: input.projectId,
            addedById: input.userId ?? null,
            sourcePath: input.sourcePath ?? null,
            sourceZip: input.sourceZip ?? null,
          },
        },
      },
    })
    return { ok: true, brochure, isNew: true }
  } catch (error) {
    // Another request stored the same bytes between our lookup and our insert —
    // the unique index caught it, which is exactly its job.
    const raced = await prisma.brochure.findUnique({ where: { sha256: digest } })
    if (raced) {
      await prisma.projectBrochure.upsert({
        where: { projectId_brochureId: { projectId: input.projectId, brochureId: raced.id } },
        create: {
          projectId: input.projectId,
          brochureId: raced.id,
          addedById: input.userId ?? null,
          sourcePath: input.sourcePath ?? null,
          sourceZip: input.sourceZip ?? null,
        },
        update: {},
      })
      return { ok: true, brochure: raced, isNew: false }
    }
    return err("IO_ERROR", `could not record ${input.originalName}: ${message(error)}`)
  }
}

/**
 * What state a brochure is in, from the app's point of view.
 *
 * `done` is the denormalised `extractedAt`; the rest come from its most recent
 * EXTRACT job. `failed` is deliberately its own state rather than folded back
 * into unprocessed — a PDF that cannot be parsed looked identical to one nobody
 * had started, which is how three broken files hid in a list of sixty.
 */
export const BROCHURE_STATES = ["unprocessed", "queued", "working", "failed", "done"] as const
export type BrochureState = (typeof BROCHURE_STATES)[number]
export type StateFilter = BrochureState | "all"

/** The one definition of state, shared by the list, the counts and processAll. */
const STATE_SQL = Prisma.sql`
  CASE
    WHEN b.extracted_at IS NOT NULL             THEN 'done'
    WHEN l.status IN ('RUNNING','CANCEL_REQUESTED') THEN 'working'
    WHEN l.status = 'QUEUED'                    THEN 'queued'
    WHEN l.status = 'FAILED'                    THEN 'failed'
    ELSE 'unprocessed'
  END
`

/** Most recent EXTRACT job per brochure. DISTINCT ON is the cheap way to say it. */
const LATEST_JOB_SQL = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT j.id, j.status::text AS status, j.error, j.progress
      FROM "job" j
     WHERE j.brochure_id = b.id AND j.kind = 'EXTRACT'
     ORDER BY j.created_at DESC
     LIMIT 1
  ) l ON true
`

export interface BrochureRow {
  id: string
  originalName: string
  bytes: number
  pageCount: number
  sha256: string
  addedAt: Date
  extractedAt: Date | null
  state: BrochureState
  /** Actual compute spent, excluding time queued. */
  processingMs: number
  figureCount: number
  approved: number
  needsReview: number
  discarded: number
  job: { id: string; status: string; progress: unknown; error: string | null } | null
}

export interface BrochurePage {
  items: BrochureRow[]
  nextCursor: string | null
}

const PAGE_SIZE = 40

/**
 * The sort is four keys wide, so the cursor is too — a keyset cursor has to
 * carry every column the ORDER BY uses or the tuple compare cannot resume.
 *
 * All four descend. `rank` is stored already negated for that reason: the
 * buckets read most-urgent-first as 0, -1, -2, so DESC puts them in the right
 * order and the whole tuple can be compared in one direction. A mixed
 * ASC/DESC keyset needs per-column comparisons and stops being a tuple.
 */
const encodeCursor = (rank: number, needsReview: number, addedAt: Date, id: string) =>
  `${rank}_${needsReview}_${addedAt.toISOString()}_${id}`

function decodeCursor(
  cursor: string | null,
): { rank: number; needsReview: number; addedAt: Date; id: string } | null {
  if (!cursor) return null
  const parts = cursor.split("_")
  if (parts.length < 4) return null
  const [rawRank, rawNeeds, rawAddedAt, ...rest] = parts
  const rank = Number(rawRank)
  const needsReview = Number(rawNeeds)
  const addedAt = new Date(rawAddedAt!)
  const id = rest.join("_")
  if (!Number.isFinite(rank) || !Number.isFinite(needsReview)) return null
  return Number.isNaN(addedAt.getTime()) || !id ? null : { rank, needsReview, addedAt, id }
}

interface RawRow {
  id: string
  originalName: string
  bytes: number
  pageCount: number
  sha256: string
  addedAt: Date
  extractedAt: Date | null
  state: BrochureState
  processingMs: number
  figureCount: bigint
  needsReview: number
  sortRank: number
  jobId: string | null
  jobStatus: string | null
  jobError: string | null
  jobProgress: unknown
}

/**
 * One page of brochures, optionally filtered to a state.
 *
 * Keyset, not offset: offset gets slower the deeper you scroll and silently
 * skips or repeats rows when new brochures land mid-scroll, which is exactly
 * what a zip ingest does while you are reading the list.
 */
export async function listBrochures(input: {
  projectId: string
  state?: StateFilter
  cursor?: string | null
  limit?: number
}): Promise<BrochurePage> {
  const limit = Math.min(input.limit ?? PAGE_SIZE, 100)
  const after = decodeCursor(input.cursor ?? null)
  const state = input.state ?? "all"

  /**
   * Built as fragments, not as a single template with placeholder values.
   *
   * A `(${after === null} OR … ${after?.id ?? ""}::uuid)` form looks like it
   * short-circuits, but Postgres casts bind parameters when it parses the
   * statement — so the empty string still reaches `::uuid` and the whole query
   * fails with 22P02. Omit the clause instead of neutralising it.
   */
  const keyset = after
    ? Prisma.sql`AND (s."sortRank", s."needsReview", s."addedAt", s.id)
               < (${after.rank}::int, ${after.needsReview}::int, ${after.addedAt}::timestamp, ${after.id}::uuid)`
    : Prisma.empty
  const stateFilter =
    state === "all" ? Prisma.empty : Prisma.sql`AND s.state = ${state}`

  const rows = await prisma.$queryRaw<RawRow[]>`
    SELECT * FROM (
      SELECT b.id,
             b.original_name AS "originalName",
             b.bytes,
             b.page_count    AS "pageCount",
             b.sha256,
             pb.added_at     AS "addedAt",
             b.extracted_at  AS "extractedAt",
             b.processing_ms AS "processingMs",
             ${STATE_SQL}    AS state,
             (SELECT count(*) FROM "figure" f WHERE f.brochure_id = b.id) AS "figureCount",
             (SELECT count(*)::int FROM "figure" f
               WHERE f.brochure_id = b.id AND f.status = 'NEEDS_REVIEW') AS "needsReview",
             -- Three buckets, negated so the whole sort descends (see encodeCursor).
             -- Work waiting on a human first, then work the machine is still
             -- doing, then everything already settled.
             CASE
               WHEN EXISTS (SELECT 1 FROM "figure" f
                             WHERE f.brochure_id = b.id AND f.status = 'NEEDS_REVIEW') THEN 0
               WHEN l.status IN ('QUEUED','RUNNING','CANCEL_REQUESTED')                THEN -1
               ELSE -2
             END AS "sortRank",
             l.id AS "jobId", l.status AS "jobStatus", l.error AS "jobError", l.progress AS "jobProgress"
        FROM "project_brochure" pb
        JOIN "brochure" b ON b.id = pb.brochure_id
        ${LATEST_JOB_SQL}
       WHERE pb.project_id = ${input.projectId}::uuid
    ) s
     WHERE true
       ${stateFilter}
       ${keyset}
     ORDER BY s."sortRank" DESC, s."needsReview" DESC, s."addedAt" DESC, s.id DESC
     LIMIT ${limit + 1}
  `

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const ids = page.map((row) => row.id)

  // One grouped query for every count on the page, rather than one per row.
  const grouped = ids.length
    ? await prisma.figure.groupBy({
        by: ["brochureId", "status"],
        where: { brochureId: { in: ids } },
        _count: true,
      })
    : []

  const counts = new Map<string, Record<string, number>>()
  for (const row of grouped) {
    const entry = counts.get(row.brochureId) ?? {}
    entry[row.status] = row._count
    counts.set(row.brochureId, entry)
  }

  const items: BrochureRow[] = page.map((row) => {
    const by = counts.get(row.id) ?? {}
    return {
      id: row.id,
      originalName: row.originalName,
      bytes: row.bytes,
      pageCount: row.pageCount,
      sha256: row.sha256,
      addedAt: row.addedAt,
      extractedAt: row.extractedAt,
      state: row.state,
      processingMs: row.processingMs,
      figureCount: Number(row.figureCount),
      approved: by.APPROVED ?? 0,
      needsReview: by.NEEDS_REVIEW ?? 0,
      discarded: by.DISCARDED ?? 0,
      job: row.jobId
        ? { id: row.jobId, status: row.jobStatus ?? "", progress: row.jobProgress, error: row.jobError }
        : null,
    }
  })

  const last = page.at(-1)
  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor(last.sortRank, last.needsReview, last.addedAt, last.id)
        : null,
  }
}

/** How many brochures are in each state. One grouped query for the whole strip. */
export async function stateCounts(projectId: string): Promise<Record<BrochureState, number>> {
  const rows = await prisma.$queryRaw<{ state: BrochureState; n: bigint }[]>`
    SELECT ${STATE_SQL} AS state, count(*) AS n
      FROM "project_brochure" pb
      JOIN "brochure" b ON b.id = pb.brochure_id
      ${LATEST_JOB_SQL}
     WHERE pb.project_id = ${projectId}::uuid
     GROUP BY 1
  `
  const counts = Object.fromEntries(BROCHURE_STATES.map((s) => [s, 0])) as Record<BrochureState, number>
  for (const row of rows) counts[row.state] = Number(row.n)
  return counts
}

/**
 * Queue extraction for every brochure in the project that has never finished one.
 *
 * A single INSERT … SELECT, so 62 brochures cost one round trip rather than 62.
 * ON CONFLICT leans on the partial unique index that already refuses a second
 * active job per brochure, which makes a double-click free and needs no
 * check-then-act in application code.
 *
 * This writes rows and returns. Nothing about the run depends on the browser
 * that asked for it.
 */
export type ProcessScope = "unprocessed" | "failed"

/**
 * Queue extraction in bulk.
 *
 * `unprocessed` is the default and deliberately skips failures — a PDF that
 * cannot be parsed should not be retried on every click forever. Retrying is an
 * explicit act: filter the list to failed and the same button becomes a retry,
 * which is `scope: "failed"`.
 */
export async function processAll(input: {
  projectId: string
  userId: string | null
  settings: unknown
  scope?: ProcessScope
}): Promise<number> {
  const scope = input.scope ?? "unprocessed"
  const target =
    scope === "failed"
      ? Prisma.sql`AND l.status = 'FAILED'`
      : Prisma.sql`AND (l.status IS NULL OR l.status = 'CANCELLED')`

  const queued = await prisma.$executeRaw`
    INSERT INTO "job" (id, kind, status, brochure_id, project_id, created_by_id, settings, progress, attempt, created_at, updated_at)
    SELECT gen_random_uuid(), 'EXTRACT', 'QUEUED', b.id, ${input.projectId}::uuid,
           ${input.userId}, ${JSON.stringify(input.settings)}::jsonb, '{}'::jsonb, 0, now(), now()
      FROM "brochure" b
      JOIN "project_brochure" pb ON pb.brochure_id = b.id
      ${LATEST_JOB_SQL}
     WHERE pb.project_id = ${input.projectId}::uuid
       AND b.extracted_at IS NULL
       ${target}
    ON CONFLICT DO NOTHING
  `
  return queued
}

/**
 * Run the whole project again: extract what never was, re-classify what was.
 *
 * Re-extracting a finished brochure does nothing — the extraction resumes from
 * a page watermark that already reads "every page done" — so a finished one is
 * queued in reclassify mode instead, which re-applies the current prompt and
 * rules to its figures and leaves any a person decided alone.
 *
 * The mode is the only thing in the job's settings, so the worker uses the live
 * prompt rather than a snapshot. Reprocessing exists to pick up a change; a
 * snapshot taken here would be the same thing anyway, but it is the live
 * settings that make the intent unambiguous.
 *
 * Both inserts lean on the partial unique index on active EXTRACT jobs, so a
 * brochure already queued or running is skipped, and a double click queues
 * nothing twice.
 */
export async function reprocessAll(input: {
  projectId: string
  userId: string | null
  settings: unknown
}): Promise<{ extract: number; reclassify: number }> {
  const extract = await processAll({ ...input, scope: "unprocessed" })

  const reclassify = await prisma.$executeRaw`
    INSERT INTO "job" (id, kind, status, brochure_id, project_id, created_by_id, settings, progress, attempt, created_at, updated_at)
    SELECT gen_random_uuid(), 'EXTRACT', 'QUEUED', b.id, ${input.projectId}::uuid,
           ${input.userId}, ${JSON.stringify({ mode: "reclassify" })}::jsonb, '{}'::jsonb, 0, now(), now()
      FROM "brochure" b
      JOIN "project_brochure" pb ON pb.brochure_id = b.id
     WHERE pb.project_id = ${input.projectId}::uuid
       AND b.extracted_at IS NOT NULL
    ON CONFLICT DO NOTHING
  `
  return { extract, reclassify }
}

export type BulkAction = "keep_all" | "drop_all" | "drop_unreviewed" | "restore_dropped"

/**
 * A bulk decision over one brochure's figures, as a single statement.
 *
 * None of these overrides a judgement already made: `keep_all` touches only
 * undecided figures and only those in a kept category, so something the model
 * called a logo stays dropped. `drop_unreviewed` leaves approvals alone.
 */
export async function bulkDecide(input: {
  brochureId: string
  action: BulkAction
  userId: string
}): Promise<number> {
  const now = new Date()

  if (input.action === "drop_all") {
    const result = await prisma.figure.updateMany({
      where: { brochureId: input.brochureId, status: { not: "DISCARDED" } },
      data: { status: "DISCARDED", reviewedById: input.userId, reviewedAt: now, version: { increment: 1 } },
    })
    return result.count
  }

  if (input.action === "restore_dropped") {
    /**
     * Undo a person's drops, not the model's.
     *
     * "Drop all" is one click and was, until this, close to irreversible:
     * re-running extraction is built never to overwrite a human decision, so it
     * re-extracted and left every figure dropped, and the only way back was
     * Keep, once per figure. Measured on one brochure: 124 of 134.
     *
     * Only figures a person dropped come back (reviewedById set). The model's
     * own drops — a logo, a decorative frame — stay dropped, because nobody
     * decided those and restoring them would just be noise.
     *
     * They return to review, never straight to approved: a bulk undo must not
     * put anything in an export that a human has not looked at.
     */
    const result = await prisma.figure.updateMany({
      where: {
        brochureId: input.brochureId,
        status: "DISCARDED",
        reviewedById: { not: null },
      },
      data: { status: "NEEDS_REVIEW", reviewedById: null, reviewedAt: null, version: { increment: 1 } },
    })
    return result.count
  }

  if (input.action === "drop_unreviewed") {
    const result = await prisma.figure.updateMany({
      where: { brochureId: input.brochureId, status: "NEEDS_REVIEW" },
      data: { status: "DISCARDED", reviewedById: input.userId, reviewedAt: now, version: { increment: 1 } },
    })
    return result.count
  }

  const result = await prisma.figure.updateMany({
    where: {
      brochureId: input.brochureId,
      status: { in: ["PENDING", "NEEDS_REVIEW"] },
      category: { in: [...KEEP_CATEGORIES] },
    },
    data: { status: "APPROVED", reviewedById: input.userId, reviewedAt: now, version: { increment: 1 } },
  })
  return result.count
}

export const getBrochure = (id: string) => prisma.brochure.findUnique({ where: { id } })

/** Detach from a project. The brochure itself survives — another project may hold it. */
export async function detachBrochure(projectId: string, brochureId: string): Promise<void> {
  await prisma.projectBrochure.deleteMany({ where: { projectId, brochureId } })
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Whether this brochure still needs extracting.
 *
 * The test is "has an extraction ever completed", not "are there any figures".
 * A run killed half way leaves figures behind but is not finished, and treating
 * that as done silently loses the remaining pages.
 */
export async function needsExtraction(brochureId: string): Promise<boolean> {
  const done = await prisma.job.count({
    where: { brochureId, kind: "EXTRACT", status: "DONE" },
  })
  return done === 0
}

/** One brochure with its counts. The list is paged, so the grid fetches by id. */
export async function getBrochureDetail(id: string): Promise<BrochureRow | null> {
  const brochure = await prisma.brochure.findUnique({
    where: { id },
    include: {
      _count: { select: { figures: true } },
      jobs: { where: { kind: "EXTRACT" }, orderBy: { createdAt: "desc" }, take: 1 },
      projects: { orderBy: { addedAt: "asc" }, take: 1 },
    },
  })
  if (!brochure) return null

  const grouped = await prisma.figure.groupBy({
    by: ["status"],
    where: { brochureId: id },
    _count: true,
  })
  const by = Object.fromEntries(grouped.map((row) => [row.status, row._count])) as Record<string, number>
  const job = brochure.jobs[0]
  const state: BrochureState = brochure.extractedAt
    ? "done"
    : job?.status === "RUNNING" || job?.status === "CANCEL_REQUESTED"
      ? "working"
      : job?.status === "QUEUED"
        ? "queued"
        : job?.status === "FAILED"
          ? "failed"
          : "unprocessed"

  return {
    id: brochure.id,
    originalName: brochure.originalName,
    bytes: brochure.bytes,
    pageCount: brochure.pageCount,
    sha256: brochure.sha256,
    addedAt: brochure.projects[0]?.addedAt ?? brochure.createdAt,
    extractedAt: brochure.extractedAt,
    state,
    processingMs: brochure.processingMs,
    figureCount: brochure._count.figures,
    approved: by.APPROVED ?? 0,
    needsReview: by.NEEDS_REVIEW ?? 0,
    discarded: by.DISCARDED ?? 0,
    job: job ? { id: job.id, status: job.status, progress: job.progress, error: job.error } : null,
  }
}
