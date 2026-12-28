/**
 * Background removal, as a suggestion.
 *
 * Shells out to `scripts/bg_remove.py`. A process boundary rather than a port to
 * TypeScript because the algorithm needs connected-component labelling, Lab
 * colour distance and a guided filter, none of which `sharp` has; re-deriving
 * them here would be worse code than spawning python.
 *
 * Nothing it produces replaces a figure. It writes a derived file and records
 * what it did; a human accepts or rejects it, exactly as with a re-crop. The
 * original is never touched.
 */
import { spawn } from "node:child_process"
import path from "node:path"

import { BG } from "@/lib/constants"
import type { Result } from "@/types"
import { err } from "@/types"

export interface BgStats {
  borderMatch: number
  satGap: number
  satMedian: number
  width: number
  height: number
}

export type BgOutcome =
  | ({ applied: true; method: "flat" | "desaturated"; removed: number; outWidth: number; outHeight: number } & BgStats)
  | ({ applied: false; reason: string } & Partial<BgStats>)

const SCRIPT = path.join(process.cwd(), "scripts", "bg_remove.py")

/**
 * Run the sidecar over one image.
 *
 * `applied: false` is a normal answer, not a failure — a full-bleed render has
 * no background to remove, and the reason says which gate declined it.
 */
export function removeBackground(
  source: string,
  destination: string,
  timeoutMs = BG.timeoutMs,
): Promise<Result<{ outcome: BgOutcome }>> {
  return new Promise((resolve) => {
    const child = spawn(BG.python, [SCRIPT, source, destination], {
      stdio: ["ignore", "pipe", "pipe"],
    })

    let out = ""
    let errText = ""
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)

    child.stdout.on("data", (chunk) => (out += chunk))
    child.stderr.on("data", (chunk) => (errText += chunk))

    child.on("error", (error) => {
      clearTimeout(timer)
      // Almost always "python not found" — worth saying plainly, since the
      // whole feature is optional and the rest of the pipeline is unaffected.
      resolve(err("IO_ERROR", `could not run ${BG.python}: ${error.message}`))
    })

    child.on("close", (code) => {
      clearTimeout(timer)
      const trimmed = out.trim()
      if (!trimmed) {
        return resolve(
          err("IO_ERROR", `bg_remove exited ${code} with no output: ${errText.slice(0, 200)}`),
        )
      }
      try {
        const parsed = JSON.parse(trimmed.split("\n").at(-1) ?? "")
        if (parsed.ok === false) return resolve(err("IO_ERROR", String(parsed.reason)))
        resolve({ ok: true, outcome: parsed as BgOutcome })
      } catch {
        resolve(err("IO_ERROR", `bg_remove printed unparseable output: ${trimmed.slice(0, 200)}`))
      }
    })
  })
}
