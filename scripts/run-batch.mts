/**
 * Enqueue brochures from the command line — the same path the UI takes, minus
 * the UI. The worker (`pnpm worker`) does the actual work.
 *
 *   pnpm batch <pdf-or-folder> [...more]
 */
import "dotenv/config"

import fs from "node:fs/promises"
import path from "node:path"

import { prisma } from "@/lib/prisma"
import { getSettings, toPipelineSettings } from "@/services/settings"
import { addBrochure, needsExtraction } from "@/services/store/brochures"
import { ensureDefaultProject } from "@/services/store/projects"
import * as storage from "@/services/storage"

const inputs = process.argv.slice(2)
if (inputs.length === 0) {
  console.error("usage: pnpm batch <pdf-or-folder-or-zip> [...]")
  process.exit(1)
}

async function expand(input: string): Promise<string[]> {
  const stat = await fs.stat(input).catch(() => null)
  if (!stat) {
    console.error(`  no such path: ${input}`)
    return []
  }
  if (stat.isFile()) {
    if (input.toLowerCase().endsWith(".zip")) {
      await queueArchive(input)
      return []
    }
    return input.toLowerCase().endsWith(".pdf") ? [input] : []
  }
  const entries = await fs.readdir(input, { withFileTypes: true })
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".pdf"))
    .map((e) => path.join(input, e.name))
    .sort()
}

const project = await ensureDefaultProject()
const settings = toPipelineSettings(await getSettings())

/**
 * A zip takes the same route as it does from the browser: copied into the
 * storage root and queued as an INGEST job. The archive worker walks it, so the
 * CLI and the UI cannot drift apart.
 */
async function queueArchive(file: string): Promise<void> {
  const { randomUUID } = await import("node:crypto")
  const key = storage.uploadKey(randomUUID())
  await storage.write(key, await fs.readFile(file))
  await prisma.job.create({
    data: {
      kind: "INGEST",
      projectId: project.id,
      settings: { uploadKey: key, originalName: path.basename(file) } as unknown as object,
    },
  })
  console.log(`queued  ${path.basename(file)} — the archive worker will walk it`)
}

let queued = 0
let reused = 0

for (const input of inputs) {
  for (const file of await expand(input)) {
    const result = await addBrochure({
      bytes: await fs.readFile(file),
      originalName: path.basename(file),
      projectId: project.id,
      userId: null,
    })
    if (!result.ok) {
      console.error(`  ${result.code}: ${result.message}`)
      continue
    }

    if (!result.isNew && !(await needsExtraction(result.brochure.id))) {
      const figures = await prisma.figure.count({ where: { brochureId: result.brochure.id } })
      console.log(`reused  ${result.brochure.originalName} — already extracted (${figures} figures)`)
      reused++
      continue
    }

    try {
      await prisma.job.create({
        data: {
          kind: "EXTRACT",
          brochureId: result.brochure.id,
          projectId: project.id,
          settings: settings as unknown as object,
        },
      })
      console.log(`queued  ${result.brochure.originalName} (${result.brochure.pageCount} pages)`)
      queued++
    } catch {
      console.log(`skipped ${result.brochure.originalName} — already queued or running`)
    }
  }
}

console.log(`\n${queued} queued, ${reused} reused. Run \`pnpm worker\` to process them.`)
await prisma.$disconnect()
