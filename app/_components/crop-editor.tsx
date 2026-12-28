"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"

import { cn } from "@/lib/utils"
import type { NormBox } from "@/types"

/**
 * A crop box with draggable corners and edges, drawn over the full-resolution
 * figure.
 *
 * The box is held in normalised 0..1 coordinates against the image, never in
 * screen pixels, so it stays correct across container resizes and maps straight
 * onto the original file server-side. Screen pixels exist only inside the drag
 * handlers.
 */

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "move"

const HANDLES: { id: Handle; className: string; cursor: string }[] = [
  { id: "nw", className: "left-0 top-0 -translate-x-1/2 -translate-y-1/2", cursor: "nwse-resize" },
  { id: "n", className: "left-1/2 top-0 -translate-x-1/2 -translate-y-1/2", cursor: "ns-resize" },
  { id: "ne", className: "right-0 top-0 translate-x-1/2 -translate-y-1/2", cursor: "nesw-resize" },
  { id: "e", className: "right-0 top-1/2 translate-x-1/2 -translate-y-1/2", cursor: "ew-resize" },
  { id: "se", className: "right-0 bottom-0 translate-x-1/2 translate-y-1/2", cursor: "nwse-resize" },
  { id: "s", className: "left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2", cursor: "ns-resize" },
  { id: "sw", className: "left-0 bottom-0 -translate-x-1/2 translate-y-1/2", cursor: "nesw-resize" },
  { id: "w", className: "left-0 top-1/2 -translate-x-1/2 -translate-y-1/2", cursor: "ew-resize" },
]

/** Smallest crop we allow, as a fraction of the image. */
const MIN_SIZE = 0.02

interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export function CropEditor({
  src,
  value,
  onChange,
  className,
}: {
  src: string
  value: NormBox
  onChange: (box: NormBox) => void
  className?: string
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const [container, setContainer] = useState({ width: 0, height: 0 })
  const [natural, setNatural] = useState({ width: 0, height: 0 })

  const drag = useRef<{ handle: Handle; startX: number; startY: number; startBox: NormBox } | null>(null)

  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setContainer({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // The image may already be cached and complete before onLoad would fire.
  useEffect(() => {
    const image = imageRef.current
    if (image?.complete && image.naturalWidth > 0) {
      setNatural({ width: image.naturalWidth, height: image.naturalHeight })
    }
  }, [src])

  /**
   * Where `object-contain` actually puts the image inside the container.
   * Every screen<->normalised conversion goes through this.
   */
  const fitted: Rect | null =
    container.width > 0 && natural.width > 0
      ? (() => {
          const scale = Math.min(container.width / natural.width, container.height / natural.height)
          const width = natural.width * scale
          const height = natural.height * scale
          return {
            left: (container.width - width) / 2,
            top: (container.height - height) / 2,
            width,
            height,
          }
        })()
      : null

  const onPointerDown = useCallback(
    (handle: Handle) => (event: React.PointerEvent) => {
      event.preventDefault()
      event.stopPropagation()
      ;(event.target as Element).setPointerCapture(event.pointerId)
      drag.current = {
        handle,
        startX: event.clientX,
        startY: event.clientY,
        startBox: [...value] as NormBox,
      }
    },
    [value],
  )

  const onPointerMove = useCallback(
    (event: React.PointerEvent) => {
      const state = drag.current
      if (!state || !fitted) return

      // Screen delta -> normalised delta, using the displayed image size.
      const dx = (event.clientX - state.startX) / fitted.width
      const dy = (event.clientY - state.startY) / fitted.height
      let [x1, y1, x2, y2] = state.startBox
      const { handle } = state

      if (handle === "move") {
        const width = x2 - x1
        const height = y2 - y1
        // Slide the whole box, stopping at the image edges rather than shrinking.
        x1 = Math.min(Math.max(0, x1 + dx), 1 - width)
        y1 = Math.min(Math.max(0, y1 + dy), 1 - height)
        x2 = x1 + width
        y2 = y1 + height
      } else {
        if (handle.includes("w")) x1 = Math.min(Math.max(0, x1 + dx), x2 - MIN_SIZE)
        if (handle.includes("e")) x2 = Math.max(Math.min(1, x2 + dx), x1 + MIN_SIZE)
        if (handle.includes("n")) y1 = Math.min(Math.max(0, y1 + dy), y2 - MIN_SIZE)
        if (handle.includes("s")) y2 = Math.max(Math.min(1, y2 + dy), y1 + MIN_SIZE)
      }

      onChange([x1, y1, x2, y2])
    },
    [fitted, onChange],
  )

  const endDrag = useCallback((event: React.PointerEvent) => {
    if (!drag.current) return
    drag.current = null
    const target = event.target as Element
    if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId)
  }, [])

  const box: Rect | null = fitted
    ? {
        left: fitted.left + value[0] * fitted.width,
        top: fitted.top + value[1] * fitted.height,
        width: (value[2] - value[0]) * fitted.width,
        height: (value[3] - value[1]) * fitted.height,
      }
    : null

  // Pixel dimensions of the selection in the ORIGINAL file — what gets saved.
  const outputWidth = Math.round((value[2] - value[0]) * natural.width)
  const outputHeight = Math.round((value[3] - value[1]) * natural.height)

  return (
    <div
      ref={containerRef}
      className={cn("relative size-full touch-none select-none overflow-hidden", className)}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imageRef}
        src={src}
        alt="Crop source"
        draggable={false}
        onLoad={(event) =>
          setNatural({
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          })
        }
        className="pointer-events-none absolute inset-0 size-full object-contain"
      />

      {box && (
        <>
          {/* Dim everything outside the selection. */}
          <div className="pointer-events-none absolute inset-0">
            <div
              className="absolute bg-black/60"
              style={{ left: 0, top: 0, right: 0, height: Math.max(0, box.top) }}
            />
            <div
              className="absolute bg-black/60"
              style={{ left: 0, top: box.top + box.height, right: 0, bottom: 0 }}
            />
            <div
              className="absolute bg-black/60"
              style={{ left: 0, top: box.top, width: Math.max(0, box.left), height: box.height }}
            />
            <div
              className="absolute bg-black/60"
              style={{ left: box.left + box.width, top: box.top, right: 0, height: box.height }}
            />
          </div>

          <div
            className="absolute cursor-move border-2 border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            onPointerDown={onPointerDown("move")}
          >
            {/* Rule-of-thirds guides, the usual cue that this is a crop frame. */}
            <div className="pointer-events-none absolute inset-0 opacity-40">
              <div className="absolute top-1/3 right-0 left-0 border-t border-white/70" />
              <div className="absolute top-2/3 right-0 left-0 border-t border-white/70" />
              <div className="absolute top-0 bottom-0 left-1/3 border-l border-white/70" />
              <div className="absolute top-0 bottom-0 left-2/3 border-l border-white/70" />
            </div>

            {HANDLES.map((handle) => (
              <div
                key={handle.id}
                onPointerDown={onPointerDown(handle.id)}
                style={{ cursor: handle.cursor }}
                className={cn(
                  "absolute size-3 rounded-[2px] border border-black/40 bg-white shadow",
                  // Corners get a bigger target than edges.
                  handle.id.length === 2 && "size-3.5",
                  handle.className,
                )}
              />
            ))}

            {outputWidth > 0 && (
              <span className="pointer-events-none absolute -top-6 left-0 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap text-white">
                {outputWidth}×{outputHeight}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** A sensible starting selection: the whole image, inset slightly. */
export const DEFAULT_CROP: NormBox = [0.05, 0.05, 0.95, 0.95]
