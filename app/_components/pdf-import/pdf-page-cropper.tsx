"use client"

/**
 * One PDF page with a selection box drawn on it.
 *
 * Loaded only through `next/dynamic` with `ssr: false` — PDF.js touches the DOM
 * and canvas at import time. The worker is configured here, in the same module
 * that renders <Document>, because react-pdf documents that setting it anywhere
 * else can be silently overwritten by module load order.
 *
 * The selection is kept in percent, which is exactly a normalised box divided
 * by 100. Nothing here ever reads pixels back out of the canvas: the box goes to
 * the server and is cut from the full-resolution page render there.
 */
// The library's own stylesheet — not ours. The project rule is Tailwind only
// for styles we write; this is the selection's handles and dimming, without
// which the crop box is invisible. The text and annotation layers are turned
// off below, so their stylesheets are not needed.
import "react-image-crop/dist/ReactCrop.css"

import { useState } from "react"
import ReactCrop, { type PercentCrop } from "react-image-crop"
import { Document, Page, pdfjs } from "react-pdf"

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString()

export interface DrawnBox {
  page: number
  /** Normalised [x1, y1, x2, y2], 0..1. */
  box: [number, number, number, number]
}

export function toNormBox(crop: PercentCrop): [number, number, number, number] {
  const x1 = crop.x / 100
  const y1 = crop.y / 100
  return [x1, y1, x1 + crop.width / 100, y1 + crop.height / 100]
}

export default function PdfPageCropper({
  url,
  page,
  width,
  crop,
  onCrop,
  onLoad,
  existing,
}: {
  url: string
  page: number
  /** Rendered width in CSS pixels. Only affects how it looks, never the cut. */
  width: number
  crop: PercentCrop | undefined
  onCrop: (crop: PercentCrop) => void
  onLoad: (pageCount: number) => void
  /** Boxes already added from this page, outlined so they are not cut twice. */
  existing: [number, number, number, number][]
}) {
  const [error, setError] = useState<string | null>(null)

  if (error) {
    return <p className="p-8 text-center text-xs text-destructive">Could not open the PDF: {error}</p>
  }

  return (
    <Document
      file={url}
      onLoadSuccess={(doc) => onLoad(doc.numPages)}
      onLoadError={(e) => setError(e.message)}
      loading={<p className="p-8 text-center text-xs text-muted-foreground">Opening the PDF…</p>}
    >
      <div className="relative inline-block">
        <ReactCrop
          crop={crop}
          // Percent, so the box survives the page being drawn at a different
          // size than the one it was selected at.
          onChange={(_px, percent) => onCrop(percent)}
          minWidth={8}
          minHeight={8}
          ruleOfThirds={false}
        >
          <Page
            pageNumber={page}
            width={width}
            // No text or annotation layers: they sit above the canvas and would
            // catch the drag that is meant to draw the box.
            renderTextLayer={false}
            renderAnnotationLayer={false}
          />
        </ReactCrop>

        {existing.map(([x1, y1, x2, y2], i) => (
          <div
            key={i}
            aria-hidden
            className="pointer-events-none absolute border-2 border-dashed border-emerald-500/80 bg-emerald-500/10"
            style={{
              left: `${x1 * 100}%`,
              top: `${y1 * 100}%`,
              width: `${(x2 - x1) * 100}%`,
              height: `${(y2 - y1) * 100}%`,
            }}
          />
        ))}
      </div>
    </Document>
  )
}
