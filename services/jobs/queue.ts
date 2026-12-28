/**
 * The queue is rows in Postgres. No Redis, no broker.
 *
 * Three rules make it safe with more than one worker, and each exists because
 * the obvious alternative breaks:
 *
 *  1. Claiming uses FOR UPDATE SKIP LOCKED inside a single UPDATE, so two
 *     workers polling at the same instant cannot take the same job.
 *  2. Every transition is conditional on the state it leaves. A job cancelled
 *     mid-flight can never be resurrected as DONE by the worker that was
 *     already running it.
 *  3. The heartbeat is also the cancel channel — it writes liveness and reads
 *     back the current status in one statement, so there is no second mechanism
 *     to keep in sync.
 */
import { prisma } from "@/lib/prisma"
import { Prisma, type JobKind, type JobStatus } from "@/lib/generated/prisma/client"

export interface ClaimedJob {
  id: string
  kind: JobKind
  brochureId: string | null
  projectId: string | null
  createdById: string | null
  attempt: number
  settings: unknown
}

/** Take the oldest queued job of this kind. Returns null when there is none. */
export async function claimNext(kind: JobKind): Promise<ClaimedJob | null> {
  const rows = await prisma.$queryRaw<ClaimedJob[]>`
    UPDATE "job"
       SET status       = 'RUNNING',
           started_at   = COALESCE(started_at, now()),
           heartbeat_at = now(),
           attempt      = attempt + 1,
           updated_at   = now()
     WHERE id = (
       SELECT id FROM "job"
        WHERE status = 'QUEUED' AND kind = ${kind}::job_kind
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
    RETURNING id, kind, brochure_id AS "brochureId", project_id AS "projectId",
              created_by_id AS "createdById", attempt, settings
  `
  return rows[0] ?? null
}

/**
 * Write liveness and read back the status in one statement.
 * Returns the current status so the caller can notice a cancel; returns null if
 * the row is gone.
 */
export async function heartbeat(
  jobId: string,
  progress?: { done: number; total: number; label?: string },
): Promise<JobStatus | null> {
  const rows = progress
    ? await prisma.$queryRaw<{ status: JobStatus }[]>`
        UPDATE "job" SET heartbeat_at = now(), progress = ${JSON.stringify(progress)}::jsonb, updated_at = now()
         WHERE id = ${jobId}::uuid RETURNING status`
    : await prisma.$queryRaw<{ status: JobStatus }[]>`
        UPDATE "job" SET heartbeat_at = now(), updated_at = now()
         WHERE id = ${jobId}::uuid RETURNING status`
  return rows[0]?.status ?? null
}

/** A transition that only applies from an expected state. */
export async function transition(
  jobId: string,
  from: JobStatus[],
  to: JobStatus,
  patch: { error?: string | null } = {},
): Promise<boolean> {
  const result = await prisma.job.updateMany({
    where: { id: jobId, status: { in: from } },
    data: {
      status: to,
      error: patch.error ?? null,
      ...(to === "DONE" || to === "FAILED" || to === "CANCELLED"
        ? { finishedAt: new Date() }
        : {}),
    },
  })
  return result.count > 0
}

export const finish = (jobId: string) => transition(jobId, ["RUNNING", "CANCEL_REQUESTED"], "DONE")
export const fail = (jobId: string, error: string) =>
  transition(jobId, ["RUNNING", "CANCEL_REQUESTED", "QUEUED"], "FAILED", { error })

/** A job interrupted this many times is a job that breaks workers, not bad luck. */
const MAX_ATTEMPTS = 3

/**
 * Reclaim jobs whose worker died. Called with 0 at boot, because nothing can
 * legitimately be running before we start.
 *
 * Interrupted work is **re-queued, not failed**. Every deploy restarts the
 * worker, so failing the in-flight job made routine deploys look like broken
 * PDFs — three "failures" in a row turned out to be nothing but restarts. And
 * requeuing is safe here: extraction resumes from the page watermark rather
 * than starting over.
 *
 * A job that has been interrupted MAX_ATTEMPTS times is failed for real, so one
 * that reliably kills the worker cannot loop forever.
 */
export async function failStale(maxAgeMs = 120_000): Promise<{ requeued: number; failed: number }> {
  const cutoff = new Date(Date.now() - maxAgeMs)
  const stale: Prisma.JobWhereInput = {
    status: { in: ["RUNNING", "CANCEL_REQUESTED"] },
    OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null }],
  }

  const failed = await prisma.job.updateMany({
    where: { ...stale, attempt: { gte: MAX_ATTEMPTS } },
    data: {
      status: "FAILED",
      error: `Stopped ${MAX_ATTEMPTS} times while running — not retrying automatically`,
      finishedAt: new Date(),
    },
  })

  const requeued = await prisma.job.updateMany({
    where: { ...stale, attempt: { lt: MAX_ATTEMPTS } },
    data: { status: "QUEUED", startedAt: null, heartbeatAt: null },
  })

  return { requeued: requeued.count, failed: failed.count }
}

export async function requestCancel(jobId: string): Promise<boolean> {
  const queued = await prisma.job.updateMany({
    where: { id: jobId, status: "QUEUED" },
    data: { status: "CANCELLED", finishedAt: new Date() },
  })
  if (queued.count > 0) return true
  const running = await prisma.job.updateMany({
    where: { id: jobId, status: "RUNNING" },
    data: { status: "CANCEL_REQUESTED" },
  })
  return running.count > 0
}
