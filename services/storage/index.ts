/**
 * The storage root and every path under it.
 *
 * Two rules, both load-bearing:
 *  - Nothing outside this module builds a path. Callers pass and receive a
 *    *storage key* — a relative path that is what the database stores.
 *  - A key that escapes the root resolves to null, never to a file. Every route
 *    that serves bytes goes through `resolveKey` and refuses on null.
 *
 * Layout:
 *   brochures/<sha256>/source.pdf
 *                     /pages/page-003.png
 *                     /figures/page003-fig01.png   original cut, never overwritten
 *                     /derived/<figureId>-v2.png   a human re-crop
 *                     /vlm/page003-fig01.jpg       what the model actually saw
 *   exports/<exportId>.zip
 *   jobs/<jobId>.log
 */
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

/**
 * Read inside a function, never into a module-level const: Next traces module
 * scope at build time and would bake in whatever the build machine had.
 */
export function storageRoot(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.STORAGE_ROOT ?? "./storage")
}

/** Absolute path for a key, or null if the key escapes the root. */
export function resolveKey(key: string): string | null {
  const root = storageRoot()
  const full = path.resolve(root, key)
  return full === root || full.startsWith(root + path.sep) ? full : null
}

const pad = (value: number, width: number) => String(value).padStart(width, "0")

// ─── Key builders ───────────────────────────────────────────────────────────

export const brochureDirKey = (sha256: string) => `brochures/${sha256}`
export const brochureSourceKey = (sha256: string) => `${brochureDirKey(sha256)}/source.pdf`
export const pageKey = (sha256: string, page: number) =>
  `${brochureDirKey(sha256)}/pages/page-${pad(page, 3)}.png`

export const figureName = (page: number, idx: number) =>
  `page${pad(page, 3)}-fig${pad(idx, 2)}`
export const figureKey = (sha256: string, page: number, idx: number) =>
  `${brochureDirKey(sha256)}/figures/${figureName(page, idx)}.png`
export const vlmKey = (sha256: string, page: number, idx: number) =>
  `${brochureDirKey(sha256)}/vlm/${figureName(page, idx)}.jpg`
/** A re-crop derives a new file; the original is never overwritten. */
/** A background-removal suggestion. Versioned so a re-run never overwrites the
 *  file a human is currently looking at. */
export const bgKey = (sha256: string, figureId: string, version: number) =>
  `${brochureDirKey(sha256)}/bg/${figureId}-v${version}.png`
export const derivedKey = (sha256: string, figureId: string, version: number) =>
  `${brochureDirKey(sha256)}/derived/${figureId}-v${version}.png`

export const exportKey = (exportId: string) => `exports/${exportId}.zip`
/** An uploaded archive, awaiting ingest. Deleted once it has been walked. */
export const uploadKey = (uploadId: string) => `uploads/${uploadId}.zip`
export const jobLogKey = (jobId: string) => `jobs/${jobId}.log`

// ─── IO ─────────────────────────────────────────────────────────────────────

export async function write(key: string, data: Buffer): Promise<string> {
  const full = resolveKey(key)
  if (!full) throw new Error(`storage key escapes the root: ${key}`)
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.writeFile(full, data)
  return key
}

export async function read(key: string): Promise<Buffer> {
  const full = resolveKey(key)
  if (!full) throw new Error(`storage key escapes the root: ${key}`)
  return fs.readFile(full)
}

export async function exists(key: string): Promise<boolean> {
  const full = resolveKey(key)
  if (!full) return false
  try {
    await fs.access(full)
    return true
  } catch {
    return false
  }
}

export async function size(key: string): Promise<number | null> {
  const full = resolveKey(key)
  if (!full) return null
  try {
    return (await fs.stat(full)).size
  } catch {
    return null
  }
}

export async function remove(key: string): Promise<void> {
  const full = resolveKey(key)
  if (!full) return
  await fs.rm(full, { force: true })
}

export async function appendLine(key: string, line: string): Promise<void> {
  const full = resolveKey(key)
  if (!full) return
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.appendFile(full, `${new Date().toISOString()} ${line}\n`, "utf8")
}

/** Content hash of a PDF — the dedup key. */
export const sha256 = (data: Buffer): string =>
  createHash("sha256").update(data).digest("hex")
