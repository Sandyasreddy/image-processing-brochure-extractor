/**
 * Phase-3 gate: does the Node/ONNX detector reproduce the Python/PyTorch one?
 *
 * Usage: pnpm exec tsx scripts/parity-check.mts <dir>
 *   <dir>/pages/page-NNN.png  and  <dir>/reference.json  (written by ref.py)
 */
import fs from "node:fs/promises"
import path from "node:path"

import sharp from "sharp"

import type { Detection, NormBox } from "@/types"
import { detect } from "@/services/layout/detect"

interface RefBox {
  label: string
  conf: number
  xyxy: [number, number, number, number]
}

const root = process.argv[2]
if (!root) throw new Error("usage: parity-check.mts <dir>")

const reference: Record<string, RefBox[]> = JSON.parse(
  await fs.readFile(path.join(root, "reference.json"), "utf8"),
)

function iou(a: [number, number, number, number], b: [number, number, number, number]): number {
  const x1 = Math.max(a[0], b[0])
  const y1 = Math.max(a[1], b[1])
  const x2 = Math.min(a[2], b[2])
  const y2 = Math.min(a[3], b[3])
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  if (inter <= 0) return 0
  const areaA = (a[2] - a[0]) * (a[3] - a[1])
  const areaB = (b[2] - b[0]) * (b[3] - b[1])
  return inter / (areaA + areaB - inter)
}

const toPixels = (box: NormBox, w: number, h: number): [number, number, number, number] => [
  box[0] * w,
  box[1] * h,
  box[2] * w,
  box[3] * h,
]

let refTotal = 0
let gotTotal = 0
let matched = 0
let labelMismatch = 0
const ious: number[] = []
const confDeltas: number[] = []
const perPage: string[] = []

for (const page of Object.keys(reference).sort()) {
  const file = path.join(root, "pages", `${page}.png`)
  const { width = 0, height = 0 } = await sharp(file).metadata()

  const got: Detection[] = await detect(file, { confThreshold: 0.25, keepLabels: [] })
  const refBoxes = reference[page]
  refTotal += refBoxes.length
  gotTotal += got.length

  const unused = new Set(got.keys())
  let pageMatched = 0
  for (const r of refBoxes) {
    let best = -1
    let bestIou = 0
    for (const i of unused) {
      const score = iou(r.xyxy, toPixels(got[i].box, width, height))
      if (score > bestIou) {
        bestIou = score
        best = i
      }
    }
    if (best >= 0 && bestIou >= 0.5) {
      unused.delete(best)
      matched++
      pageMatched++
      ious.push(bestIou)
      confDeltas.push(Math.abs(got[best].confidence - r.conf))
      if (got[best].label !== r.label) labelMismatch++
    }
  }
  if (pageMatched !== refBoxes.length || got.length !== refBoxes.length) {
    perPage.push(`  ${page}: ref=${refBoxes.length} node=${got.length} matched=${pageMatched}`)
  }
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const pct = (n: number, d: number) => `${((100 * n) / (d || 1)).toFixed(1)}%`
const sortedIous = [...ious].sort((a, b) => a - b)

console.log("\n─── layout detection parity ───────────────────────────────")
console.log(`reference boxes   ${refTotal}`)
console.log(`node boxes        ${gotTotal}`)
console.log(`matched (IoU≥0.5) ${matched}  (${pct(matched, refTotal)} of reference)`)
console.log(`label mismatches  ${labelMismatch}`)
console.log(`mean IoU          ${mean(ious).toFixed(4)}`)
console.log(`min  IoU          ${(sortedIous[0] ?? 0).toFixed(4)}`)
console.log(`p05  IoU          ${(sortedIous[Math.floor(sortedIous.length * 0.05)] ?? 0).toFixed(4)}`)
console.log(`mean |Δconf|      ${mean(confDeltas).toFixed(4)}`)
if (perPage.length) {
  console.log(`\npages that differ (${perPage.length}/${Object.keys(reference).length}):`)
  console.log(perPage.slice(0, 15).join("\n"))
}
console.log("───────────────────────────────────────────────────────────\n")
