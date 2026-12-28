import { processPage } from "@/services/pipeline/page"
import { classifyImage } from "@/services/vision/classify"
import { decide } from "@/services/decide"
import { getSettings, toPipelineSettings } from "@/services/settings"
import { DEFAULT_PROMPT } from "@/services/vision/prompt"
const PDF = "/Users/user/Documents/tlDevLab/scraper/extract_pdfs/P02500000026.pdf"
// Use the new default prompt, not whatever is saved in settings.json.
const s = { ...toPipelineSettings(await getSettings()), prompt: DEFAULT_PROMPT }
console.log(`discard set: ${JSON.stringify(s.discardCategories)}\n`)
for (const page of [2, 4, 26]) {
  const p = await processPage(PDF, page, s)
  for (const f of p.figures.slice(0, 5)) {
    const r = await classifyImage(f.png, s)
    if (!r.ok) { console.log(`  p${page} fig${f.index} ERR ${r.code}`); continue }
    const c = r.classification, d = decide(c, s)
    console.log(`p${String(page).padStart(2)} fig${f.index} ${String(f.width).padStart(4)}x${String(f.height).padStart(4)} | ${c.category.padEnd(11)} p=${c.confidence.toFixed(2)} people=${String(c.peoplePresent).padEnd(5)} -> ${d.action.toUpperCase()}`)
    if ("reasons" in d) console.log(`        ${d.reasons.join("; ")}`)
    if (d.action === "discard") console.log(`        ${d.reason}`)
  }
}
