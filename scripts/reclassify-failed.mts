/**
 * Re-classify figures whose vision call failed, without re-extracting.
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/reclassify-failed.mts [--dry] [--hold=master_plan,...]
 *
 * When vLLM is down mid-batch, extraction still renders, detects and crops; it
 * just cannot classify, so the figure is saved with no category. The work is
 * services/jobs/reclassify.ts, shared with "Reprocess all" — this script only
 * narrows it to figures that have no answer at all.
 *
 * --hold sends a category's approvals to review. First used for master_plan:
 * 179 of 901 came back as master plans against an expected 30-45, mostly a site
 * key plan repeated on every floor-plan page.
 */
import { prisma } from "@/lib/prisma"
import { reclassifyFigures } from "@/services/jobs/reclassify"
import { getSettings, toPipelineSettings } from "@/services/settings"

const dry = process.argv.includes("--dry")
const hold = (process.argv.find((a) => a.startsWith("--hold="))?.slice("--hold=".length) ?? "")
  .split(",")
  .filter(Boolean)

const live = await getSettings()
const t0 = Date.now()
const result = await reclassifyFigures({
  where: { category: null },
  settings: toPipelineSettings(live),
  concurrency: live.vlmConcurrency || 8,
  hold,
  dry,
  onProgress: async (done, total) => {
    if (done % 50 === 0 || done === total) console.log(`  ${done}/${total}`)
  },
})

console.log(`\n${result.classified} classified, ${result.failed} failed, ${((Date.now() - t0) / 1000).toFixed(1)}s${dry ? " (dry run)" : ""}`)
for (const [k, v] of Object.entries(result.tally).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${String(v).padStart(4)}  ${k}`)
}
await prisma.$disconnect()
