/**
 * Everything that happens to one page: render it, find the figures on it, cut
 * them out of the full-resolution render.
 *
 * This is the CPU-bound half of the pipeline and is what the worker pool runs.
 * It never calls the vision service.
 */
import { MAX_FIGURE_ASPECT_RATIO, MIN_FIGURE_PX } from "@/lib/constants"
import type { NormBox, PipelineSettings } from "@/types"

import { cropNormalised } from "@/services/imaging/crop"
import { detect } from "@/services/layout/detect"
import { renderPage, resolveDpi } from "@/services/pdf/render"

/** How a figure's box was arrived at. Carried through so the UI can explain it. */
export type FigureSource = "detector" | "full_page"

export interface PageFigure {
  page: number
  index: number
  box: NormBox
  detectionConfidence: number
  source: FigureSource
  png: Buffer
  width: number
  height: number
}

export interface ProcessedPage {
  page: number
  dpi: number
  width: number
  height: number
  pagePng: Buffer
  figures: PageFigure[]
  /** True when the page was emitted whole because nothing was detected on it. */
  usedFullPageFallback: boolean
}

/** Padding around a detected box: YOLO boxes sit tight and clip borders. */
const FIGURE_PADDING = 0.01

export async function processPage(
  pdfPath: string,
  page: number,
  settings: PipelineSettings,
): Promise<ProcessedPage> {
  const dpi = await resolveDpi(pdfPath, page, settings.renderDpi)
  const rendered = await renderPage(pdfPath, page, dpi)

  const detections = await detect(rendered.png, { confThreshold: settings.yoloConf })

  // Drop specks: a 30px "figure" is a bullet or a rule, never an asset. Also drop
  // slivers: a sliver resized to VISION.targetWidth would balloon its other axis
  // to a size that OOMs the vision service, and it was never a real asset either.
  const usable = detections.filter((detection) => {
    const width = (detection.box[2] - detection.box[0]) * rendered.width
    const height = (detection.box[3] - detection.box[1]) * rendered.height
    if (width < MIN_FIGURE_PX || height < MIN_FIGURE_PX) return false
    const aspectRatio = Math.max(width / height, height / width)
    return aspectRatio <= MAX_FIGURE_ASPECT_RATIO
  })

  /**
   * A page that is one full-bleed image has no *region* the layout model would
   * call a figure — the figure is the page. Brochures are full of these, so
   * falling back to the whole page is the difference between extracting the
   * master plan and silently skipping it.
   */
  const usedFullPageFallback = usable.length === 0
  const boxes: { box: NormBox; confidence: number; source: FigureSource }[] = usedFullPageFallback
    ? [{ box: [0, 0, 1, 1], confidence: 0, source: "full_page" }]
    : usable.map((detection) => ({
        box: detection.box,
        confidence: detection.confidence,
        source: "detector" as const,
      }))

  const figures: PageFigure[] = []
  for (const [index, entry] of boxes.entries()) {
    // The full page needs no padding — there is nothing outside it.
    const padding = entry.source === "full_page" ? 0 : FIGURE_PADDING
    const crop = await cropNormalised(rendered.png, entry.box, { padding })
    figures.push({
      page,
      index: index + 1,
      box: entry.box,
      detectionConfidence: entry.confidence,
      source: entry.source,
      png: crop.png,
      width: crop.width,
      height: crop.height,
    })
  }

  return {
    page,
    dpi,
    width: rendered.width,
    height: rendered.height,
    pagePng: rendered.png,
    figures,
    usedFullPageFallback,
  }
}
