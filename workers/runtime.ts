/**
 * The shared worker loop.
 *
 * NOTE: the entrypoints that use this are `.mts`, not `.ts`. tsx compiles `.ts`
 * in this project as CJS, where top-level await is a build error — and a worker
 * entrypoint is the natural place to want one.
 *
 * Deliberately plain: claim a job, run it, repeat; sleep only when the queue is
 * empty. The interesting behaviour lives in the queue's SQL, not here.
 */
import { prisma } from "@/lib/prisma"
import type { JobKind } from "@/lib/generated/prisma/client"

import { claimNext, fail, failStale, finish, heartbeat, type ClaimedJob } from "@/services/jobs/queue"
import * as storage from "@/services/storage"

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 2000)
const HEARTBEAT_MS = 10_000

export interface JobContext {
  job: ClaimedJob
  cancelled: () => boolean
  log: (line: string) => Promise<void>
}

export async function runWorker(
  name: string,
  kind: JobKind,
  handle: (ctx: JobContext) => Promise<void>,
): Promise<void> {
  console.log(`[${name}] starting (poll ${POLL_MS}ms)`)

  // Nothing can legitimately be RUNNING before we start: anything that claims to
  // be is a job whose worker was killed.
  const stale = await failStale(0)
  if (stale.requeued > 0) console.log(`[${name}] re-queued ${stale.requeued} job(s) a previous process left running`)
  if (stale.failed > 0) console.log(`[${name}] failed ${stale.failed} job(s) that have been interrupted too often`)

  let stopping = false
  const stop = (signal: string) => {
    if (stopping) {
      console.log(`[${name}] second ${signal} — quitting now`)
      process.exit(1)
    }
    stopping = true
    console.log(`[${name}] ${signal} — stopping after the current job`)
  }
  process.on("SIGINT", () => stop("SIGINT"))
  process.on("SIGTERM", () => stop("SIGTERM"))

  while (!stopping) {
    let worked = false
    try {
      worked = await workOnce(name, kind, handle)
    } catch (error) {
      console.error(`[${name}] loop error:`, error)
    }
    if (!worked && !stopping) await sleep(POLL_MS)
  }

  await prisma.$disconnect()
  console.log(`[${name}] stopped`)
}

async function workOnce(
  name: string,
  kind: JobKind,
  handle: (ctx: JobContext) => Promise<void>,
): Promise<boolean> {
  const job = await claimNext(kind)
  if (!job) return false

  console.log(`[${name}] claimed ${job.id} (attempt ${job.attempt})`)
  const logKey = storage.jobLogKey(job.id)
  const log = async (line: string) => {
    console.log(`[${name}] ${line}`)
    await storage.appendLine(logKey, line).catch(() => {})
  }

  // The heartbeat is also the cancel channel: it writes liveness and reads the
  // current status back in one statement.
  let cancelled = false
  const beat = setInterval(() => {
    void heartbeat(job.id)
      .then((status) => {
        if (status === "CANCEL_REQUESTED") cancelled = true
      })
      .catch(() => {})
  }, HEARTBEAT_MS)

  try {
    await handle({ job, cancelled: () => cancelled, log })
    if (cancelled) {
      const { transition } = await import("@/services/jobs/queue")
      await transition(job.id, ["CANCEL_REQUESTED", "RUNNING"], "CANCELLED")
      await log("cancelled")
    } else {
      await finish(job.id)
      await log("done")
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await fail(job.id, message)
    await log(`FAILED: ${message}`)
    console.error(`[${name}]`, error)
  } finally {
    clearInterval(beat)
  }
  return true
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
