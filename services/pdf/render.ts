/**
 * PDF rasterising, via mupdf (the same engine PyMuPDF wraps).
 *
 * mupdf is ESM-only with top-level await for its WASM init, so it cannot be
 * `require`d. Modules here may compile as CJS, hence the cached dynamic import
 * rather than a static one.
 */
import fs from "node:fs/promises"

import { PDF_POINTS_PER_INCH, RENDER } from "@/lib/constants"

type MuPdf = typeof import("mupdf")

/** The only part of mupdf's Image we use; avoids importing the type eagerly. */
interface MuImage {
  getWidth(): number
  getHeight(): number
}

let cached: Promise<MuPdf> | null = null
const mupdf = (): Promise<MuPdf> => (cached ??= import("mupdf"))

async function open(pdfPath: string) {
  const lib = await mupdf()
  const bytes = await fs.readFile(pdfPath)
  return lib.Document.openDocument(bytes, "application/pdf")
}

export async function getPageCount(pdfPath: string): Promise<number> {
  const doc = await open(pdfPath)
  try {
    return doc.countPages()
  } finally {
    doc.destroy()
  }
}

/**
 * Render one page to PNG at the given DPI. `page` is 1-based.
 *
 * This is THE MAIN THING — the full-resolution image every crop is taken from.
 * Never downscale the result before cropping.
 */
export async function renderPage(
  pdfPath: string,
  page: number,
  dpi: number,
): Promise<{ png: Buffer; width: number; height: number }> {
  const lib = await mupdf()
  const doc = await open(pdfPath)
  try {
    const loaded = doc.loadPage(page - 1)
    const zoom = dpi / PDF_POINTS_PER_INCH
    const pixmap = loaded.toPixmap(
      lib.Matrix.scale(zoom, zoom),
      lib.ColorSpace.DeviceRGB,
      false, // no alpha: a flat white page, not a transparent one
      true, // include annotations, which brochures use for stamps and overlays
    )
    try {
      return {
        png: Buffer.from(pixmap.asPNG()),
        width: pixmap.getWidth(),
        height: pixmap.getHeight(),
      }
    } finally {
      pixmap.destroy()
    }
  } finally {
    doc.destroy()
  }
}

/**
 * Render every page, one at a time. Yields rather than collecting so a 200-page
 * brochure never holds more than one full-resolution bitmap in memory.
 */
export async function* renderPages(
  pdfPath: string,
  dpi: number | "auto",
): AsyncGenerator<{ page: number; png: Buffer; width: number; height: number; dpi: number }> {
  const total = await getPageCount(pdfPath)
  for (let page = 1; page <= total; page++) {
    const resolved = await resolveDpi(pdfPath, page, dpi)
    const rendered = await renderPage(pdfPath, page, resolved)
    yield { page, ...rendered, dpi: resolved }
  }
}

/**
 * The resolution a page's own raster content was authored at.
 *
 * Rendering above this upscales: it costs disk and memory without recovering
 * any detail that is not in the file. Returns null for a page with no raster
 * content (vector line art), which has no native resolution to match.
 */
export async function nativeDpi(pdfPath: string, page: number): Promise<number | null> {
  const lib = await mupdf()
  const doc = await open(pdfPath)
  try {
    const loaded = doc.loadPage(page - 1)
    const [x0, y0, x1, y1] = loaded.getBounds()
    const widthInches = (x1 - x0) / PDF_POINTS_PER_INCH
    const heightInches = (y1 - y0) / PDF_POINTS_PER_INCH
    if (widthInches <= 0 || heightInches <= 0) return null

    let best = 0
    const record = (image: MuImage) => {
      // Take the finer of the two axes: an image may be placed rotated, and we
      // only care about the detail present, not its orientation.
      best = Math.max(best, image.getWidth() / widthInches, image.getHeight() / heightInches)
    }

    // mupdf.Device takes either a callbacks object or a native pointer, but its
    // .d.ts exports only the pointer overload, so the callback form needs a cast.
    const device = new lib.Device({
      fillImage: (image: MuImage) => record(image),
      fillImageMask: (image: MuImage) => record(image),
    } as never)

    try {
      loaded.run(device, lib.Matrix.identity)
    } finally {
      device.close()
      device.destroy()
    }
    return best > 0 ? best : null
  } finally {
    doc.destroy()
  }
}

/** Resolve the configured DPI setting to a concrete DPI for one page. */
export async function resolveDpi(
  pdfPath: string,
  page: number,
  setting: number | "auto",
): Promise<number> {
  if (setting !== "auto") return setting
  const native = await nativeDpi(pdfPath, page)
  if (native === null) return RENDER.vectorDpi
  return Math.round(Math.min(RENDER.maxDpi, Math.max(RENDER.minDpi, native)))
}
