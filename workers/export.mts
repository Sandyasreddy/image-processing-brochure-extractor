/**
 * The archive worker — its own process and its own systemd unit, so neither a
 * zip going out nor one coming in ever queues behind a forty-minute extraction.
 *
 * It drains two queues. Exports come first because a person is sitting waiting
 * on a download; an ingest is background work that only produces more work.
 */
import "dotenv/config"

import { prisma } from "@/lib/prisma"

import { claimNextExport, failStaleExports, runExport } from "@/services/exports"
import { runAmenities } from "@/services/jobs/amenities"
import { getSettings } from "@/services/settings"
import { runIngest } from "@/services/jobs/ingest"
import { claimNext, fail, failStale, finish, heartbeat, transition } from "@/services/jobs/queue"
import * as storage from "@/services/storage"

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 2000)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

console.log(`[export] starting (poll ${POLL_MS}ms)`)
const staleExports = await failStaleExports(0)
if (staleExports > 0) {
  console.log(`[export] failed ${staleExports} export(s) left running by a previous process`)
}
const staleJobs = await failStale(0)
if (staleJobs.requeued > 0) console.log(`[export] re-queued ${staleJobs.requeued} job(s) a previous process left running`)
if (staleJobs.failed > 0) console.log(`[export] failed ${staleJobs.failed} job(s) interrupted too often`)

let stopping = false
const stop = (signal: string) => {
  if (stopping) process.exit(1)
  stopping = true
  console.log(`[export] ${signal} — stopping after the current export`)
}
process.on("SIGINT", () => stop("SIGINT"))
process.on("SIGTERM", () => stop("SIGTERM"))

while (!stopping) {
  let worked = false
  try {
    const id = await claimNextExport()
    if (id) {
      worked = true
      console.log(`[export] claimed ${id}`)
      const beat = setInterval(() => {
        void prisma.export
          .update({ where: { id }, data: { heartbeatAt: new Date() } })
          .catch(() => {})
      }, 10_000)
      try {
        await runExport(id, async (stage, progress) => {
          // A lost progress update only costs a label, never the export.
          await prisma.export.update({ where: { id }, data: { stage, progress } }).catch(() => {})
        })
        console.log(`[export] finished ${id}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await prisma.export.updateMany({
          where: { id, status: "RUNNING" },
          data: { status: "FAILED", error: message, finishedAt: new Date() },
        })
        console.error(`[export] ${id} failed:`, error)
      } finally {
        clearInterval(beat)
      }
    }
    if (!worked) worked = await ingestOnce()
    if (!worked) worked = await amenitiesOnce()
  } catch (error) {
    console.error("[export] loop error:", error)
  }
  if (!worked && !stopping) await sleep(POLL_MS)
}

await prisma.$disconnect()
console.log("[export] stopped")

/** Claim and run one INGEST job. Returns false when the queue is empty. */
async function ingestOnce(): Promise<boolean> {
  const job = await claimNext("INGEST")
  if (!job) return false

  const input = job.settings as { uploadKey?: string; originalName?: string } | null
  const uploadKey = input?.uploadKey
  const originalName = input?.originalName ?? "upload.zip"
  console.log(`[ingest] claimed ${job.id} (${originalName})`)

  const logKey = storage.jobLogKey(job.id)
  const log = async (line: string) => {
    console.log(`[ingest] ${line}`)
    await storage.appendLine(logKey, line).catch(() => {})
  }

  let cancelled = false
  const beat = setInterval(() => {
    void heartbeat(job.id)
      .then((status) => {
        if (status === "CANCEL_REQUESTED") cancelled = true
      })
      .catch(() => {})
  }, 10_000)

  try {
    if (!uploadKey) throw new Error("this INGEST job names no uploaded archive")
    if (!job.projectId) throw new Error("this INGEST job names no project")

    const summary = await runIngest({
      jobId: job.id,
      projectId: job.projectId,
      userId: job.createdById ?? null,
      uploadKey,
      originalName,
      cancelled: () => cancelled,
      log,
      progress: (done, total, label) => heartbeat(job.id, { done, total, label }).then(() => {}),
    })

    await prisma.job.update({
      where: { id: job.id },
      data: { result: summary as unknown as object },
    })

    if (cancelled) {
      await transition(job.id, ["CANCEL_REQUESTED", "RUNNING"], "CANCELLED")
    } else {
      await finish(job.id)
      // The PDFs inside are stored content-addressed now, so the archive is a
      // second copy of the same bytes. Kept on failure, so a retry has input.
      await storage.remove(uploadKey)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await fail(job.id, message)
    await log(`FAILED: ${message}`)
    console.error("[ingest]", error)
  } finally {
    clearInterval(beat)
  }
  return true
}

/**
 * Claim and run one AMENITIES job. Returns false when the queue is empty.
 *
 * It lives beside export rather than in the extraction worker on purpose: this
 * is a short read of already-rendered pages, and queueing it behind a
 * forty-minute extraction would make a five-second job feel broken.
 */
async function amenitiesOnce(): Promise<boolean> {
  const job = await claimNext("AMENITIES")
  if (!job) return false
  if (!job.brochureId) {
    await fail(job.id, "this AMENITIES job names no brochure")
    return true
  }

  console.log(`[amenities] claimed ${job.id}`)
  let cancelled = false
  const beat = setInterval(() => {
    void heartbeat(job.id)
      .then((status) => {
        if (status === "CANCEL_REQUESTED") cancelled = true
      })
      .catch(() => {})
  }, 10_000)

  try {
    const settings = await getSettings()
    const result = await runAmenities({
      brochureId: job.brochureId,
      settings,
      onProgress: (done, total) =>
        heartbeat(job.id, { done, total, label: `reading page ${done}/${total}` }).then(() => {}),
    })

    if (!result.ok) throw new Error(result.message)

    await prisma.job.update({
      where: { id: job.id },
      data: {
        result: {
          pagesRead: result.pagesRead,
          pagesFailed: result.pagesFailed,
          found: result.amenities.length,
          created: result.created,
          updated: result.updated,
        },
      },
    })

    if (cancelled) await transition(job.id, ["CANCEL_REQUESTED", "RUNNING"], "CANCELLED")
    else await finish(job.id)
    console.log(
      `[amenities] ${job.id}: ${result.amenities.length} found across ${result.pagesRead} pages`,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await fail(job.id, message)
    console.error("[amenities]", error)
  } finally {
    clearInterval(beat)
  }
  return true
}
