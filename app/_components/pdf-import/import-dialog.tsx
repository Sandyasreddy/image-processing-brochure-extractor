"use client"

import { ChevronLeft, ChevronRight, FileInput, Loader2, Plus, Trash2 } from "lucide-react"
import dynamic from "next/dynamic"
import { useEffect, useMemo, useRef, useState } from "react"
import type { PercentCrop } from "react-image-crop"
import { toast } from "sonner"

import { CATEGORY_LABEL } from "@/app/_components/category-badge"
import { useImportCrops } from "@/app/_hooks/use-data"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { KEEP_CATEGORIES, type KeepCategory } from "@/lib/constants"
import { cn } from "@/lib/utils"

// PDF.js touches the DOM and canvas when it loads, so it must never render on
// the server. ssr:false is only allowed inside a client component, which this is.
const PdfPageCropper = dynamic(() => import("./pdf-page-cropper"), {
  ssr: false,
  loading: () => (
    <p className="p-8 text-center text-xs text-muted-foreground">Loading the PDF viewer…</p>
  ),
})

interface Pending {
  id: string
  page: number
  box: [number, number, number, number]
  category: KeepCategory
}

const toNorm = (c: PercentCrop): [number, number, number, number] => {
  const x1 = c.x / 100
  const y1 = c.y / 100
  return [x1, y1, x1 + c.width / 100, y1 + c.height / 100]
}

/**
 * Cut extra figures out of the source PDF by hand, then add them all at once.
 *
 * The workflow this serves: extraction missed something, or cut it badly, and
 * the fix is to go back to the page and take exactly the region you want. Boxes
 * collect in a tray as you move through the pages, each with its own type, and
 * nothing is written until "Import" — so a wrong drag costs nothing.
 */
export function ImportFromPdfDialog({
  brochureId,
  open,
  onOpenChange,
}: {
  brochureId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(0)
  const [crop, setCrop] = useState<PercentCrop>()
  const [category, setCategory] = useState<KeepCategory>("master_plan")
  const [pending, setPending] = useState<Pending[]>([])
  const importCrops = useImportCrops(brochureId)

  // Size the page to the space it has, so a landscape spread is not shrunk to
  // a thumbnail. Only the display changes; the cut is always full resolution.
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(720)
  useEffect(() => {
    const node = frame.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(320, Math.floor(entry.contentRect.width - 24)))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [open])

  // A new page starts with no box; carrying one over would be a box on the
  // wrong page that looks right.
  useEffect(() => setCrop(undefined), [page])

  const onThisPage = useMemo(() => pending.filter((p) => p.page === page), [pending, page])
  const hasBox = Boolean(crop && crop.width > 0.5 && crop.height > 0.5)

  const add = () => {
    if (!crop || !hasBox) return
    setPending((list) => [
      ...list,
      { id: crypto.randomUUID(), page, box: toNorm(crop), category },
    ])
    setCrop(undefined)
  }

  const runImport = async () => {
    const result = await importCrops.mutateAsync(
      pending.map(({ page, box, category }) => ({ page, box, category })),
    )
    toast.success(`Imported ${result.created} figure${result.created === 1 ? "" : "s"}`, {
      description: "Cut at full resolution from the original page.",
    })
    setPending([])
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[90vh] max-w-6xl flex-col gap-0 p-0 sm:max-w-6xl">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle className="flex items-center gap-2 text-[13px]">
            <FileInput className="size-4" />
            Import from PDF
          </DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1">
          {/* The page */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="font-mono text-[11px] tabular-nums">
                page {page} / {pageCount || "…"}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                disabled={!pageCount || page >= pageCount}
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              >
                <ChevronRight className="size-4" />
              </Button>
              <span className="ml-2 text-[11px] text-muted-foreground">
                Drag on the page to select a region.
              </span>
            </div>

            <div ref={frame} className="flex-1 overflow-auto bg-muted/40 p-3">
              <PdfPageCropper
                url={`/api/brochures/${brochureId}/file`}
                page={page}
                width={width}
                crop={crop}
                onCrop={setCrop}
                onLoad={setPageCount}
                existing={onThisPage.map((p) => p.box)}
              />
            </div>

            <div className="flex items-center gap-2 border-t px-3 py-2">
              <Select value={category} onValueChange={(v) => setCategory(v as KeepCategory)}>
                <SelectTrigger className="h-8 w-40 text-xs">
                  {/* Base UI renders the raw value, so the label is mapped here. */}
                  <SelectValue>{(v) => CATEGORY_LABEL[v as KeepCategory]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {KEEP_CATEGORIES.map((option) => (
                    <SelectItem key={option} value={option} className="text-xs">
                      {CATEGORY_LABEL[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="sm" className="h-8 text-xs" disabled={!hasBox} onClick={add}>
                <Plus className="size-3.5" />
                Add to import
              </Button>
            </div>
          </div>

          {/* The tray */}
          <aside className="flex w-72 shrink-0 flex-col border-l">
            <div className="border-b px-3 py-2.5">
              <p className="text-[12px] font-medium">To import</p>
              <p className="font-mono text-[10px] text-muted-foreground tabular-nums">
                {pending.length} region{pending.length === 1 ? "" : "s"}
              </p>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {pending.length === 0 && (
                <p className="px-2 py-8 text-center text-[11px] text-muted-foreground">
                  Regions you add appear here. Nothing is saved until you import.
                </p>
              )}
              {pending.map((p) => (
                <div
                  key={p.id}
                  className={cn(
                    "flex items-center gap-2 rounded-md border px-2 py-1.5",
                    p.page === page && "border-primary/40 bg-accent/50",
                  )}
                >
                  <button
                    type="button"
                    className="font-mono text-[10px] text-muted-foreground tabular-nums hover:text-foreground"
                    onClick={() => setPage(p.page)}
                    title="Go to this page"
                  >
                    p{p.page}
                  </button>
                  {/* The type can still be changed here, after the box is drawn. */}
                  <Select
                    value={p.category}
                    onValueChange={(v) =>
                      setPending((list) =>
                        list.map((x) => (x.id === p.id ? { ...x, category: v as KeepCategory } : x)),
                      )
                    }
                  >
                    <SelectTrigger className="h-7 flex-1 text-[11px]">
                      <SelectValue>{(v) => CATEGORY_LABEL[v as KeepCategory]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {KEEP_CATEGORIES.map((option) => (
                        <SelectItem key={option} value={option} className="text-xs">
                          {CATEGORY_LABEL[option]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0 hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => setPending((list) => list.filter((x) => x.id !== p.id))}
                    aria-label="Remove"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="border-t p-3">
              <Button
                className="w-full text-xs"
                disabled={pending.length === 0 || importCrops.isPending}
                onClick={runImport}
              >
                {importCrops.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <FileInput className="size-3.5" />
                )}
                Import {pending.length || ""} into this brochure
              </Button>
            </div>
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  )
}
