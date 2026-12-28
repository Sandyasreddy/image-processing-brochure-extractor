/** The extraction worker. One process, one systemd unit. */
import "dotenv/config"

import { prisma } from "@/lib/prisma"
import { runExtraction } from "@/services/jobs/extract"
import { heartbeat } from "@/services/jobs/queue"
import { REPROCESS_HOLD, reclassifyFigures } from "@/services/jobs/reclassify"
import { getSettings, toPipelineSettings } from "@/services/settings"
import { runWorker } from "@/workers/runtime"

await runWorker("extract", "EXTRACT", async ({ job, cancelled, log }) => {
  if (!job.brochureId) throw new Error("an EXTRACT job must name a brochure")

  // Prefer the snapshot taken when the job was created, so a settings change
  // mid-queue does not silently alter a run someone already asked for.
  const snapshot = job.settings as Partial<ReturnType<typeof toPipelineSettings>> | null
  const live = await getSettings()
  const settings =
    snapshot && Object.keys(snapshot).length > 0
      ? { ...toPipelineSettings(live), ...snapshot }
      : toPipelineSettings(live)

  // Measured around the work itself, so queue time is excluded by construction.
  const began = Date.now()

  /**
   * Reprocessing a brochure that is already extracted. Running the extraction
   * again would do nothing — its page watermark marks every page done — so this
   * re-applies the current prompt and rules to the figures that exist, leaving
   * any a person decided exactly as they are.
   */
  if ((job.settings as { mode?: string } | null)?.mode === "reclassify") {
    const result = await reclassifyFigures({
      where: { brochureId: job.brochureId },
      settings,
      concurrency: live.vlmConcurrency,
      hold: REPROCESS_HOLD,
      cancelled,
      // heartbeat carries the progress the queue panel shows. Logging alone
      // left a running reprocess with a blank label.
      onProgress: async (done, total) => {
        await heartbeat(job.id, { done, total, label: `re-classifying ${done} of ${total}` })
      },
    })
    await prisma.job.update({
      where: { id: job.id },
      data: { result: result as unknown as object },
    })
    await log(`reprocessed: ${result.classified} classified, ${result.failed} failed`)
    if (!cancelled()) {
      await prisma.brochure.update({
        where: { id: job.brochureId },
        data: { processingMs: { increment: Date.now() - began } },
      })
    }
    return
  }

  await runExtraction({
    jobId: job.id,
    brochureId: job.brochureId,
    settings,
    vlmConcurrency: live.vlmConcurrency,
    keepVlmImages: live.keepVlmImages,
    cancelled,
    log,
  })

  // Only on a clean finish. A cancelled or failed run must stay in Waiting so
  // Process all picks it up again.
  if (!cancelled()) {
    await prisma.brochure.update({
      where: { id: job.brochureId },
      // Incremented, not set: a resumed extraction should report the total
      // compute it cost, not just the attempt that happened to finish.
      data: { extractedAt: new Date(), processingMs: { increment: Date.now() - began } },
    })
  }
})
