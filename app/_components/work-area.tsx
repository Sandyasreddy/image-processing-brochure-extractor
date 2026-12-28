"use client"

import { ArrowRight, CheckCheck, Eraser, ExternalLink, FileInput, ImageOff, Layers, ListChecks, RotateCcw, Trash2 } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"

import { CATEGORY_LABEL } from "@/app/_components/category-badge"
import { AmenitiesPanel } from "@/app/_components/amenities-panel"
import { ImportFromPdfDialog } from "@/app/_components/pdf-import/import-dialog"
import { BgSuggestion } from "@/app/_components/bg-suggestion"
import { FigureCard } from "@/app/_components/figure-card"
import { useBrochure, useBulkDecide, useSettings } from "@/app/_hooks/use-data"
import { useVisibleFigures } from "@/app/_hooks/use-visible-figures"
import { useWorkspace, type StatusFilter } from "@/app/_stores/workspace"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { KEEP_CATEGORIES, PROCESSING_ENABLED } from "@/lib/constants"
import { cn } from "@/lib/utils"
import type { Category } from "@/types"

const STATUSES: { value: StatusFilter; label: string }[] = [
  { value: "needs_review", label: "To review" },
  { value: "approved", label: "Kept" },
  { value: "discarded", label: "Dropped" },
  { value: "all", label: "All" },
]

export function WorkArea() {
  const {
    projectId,
    selectedBrochureId,
    selectFigure,
    statusFilter,
    setStatusFilter,
    categoryFilter,
    setCategoryFilter,
    orderedBrochureIds,
    selectNextBrochure,
    restoredStatusFor,
  } = useWorkspace()
  const { data: settings } = useSettings()
  const bulk = useBulkDecide()
  // Which half of the brochure you are looking at. Amenities come from reading
  // pages, figures from cutting them up; they share nothing but the brochure.
  const [view, setView] = useState<"figures" | "amenities">("figures")
  const [bgFor, setBgFor] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  // Fetched by id rather than found in the list — the list is paged now, so the
  // selected brochure may not be on the page that happens to be loaded.
  const { data: brochure } = useBrochure(selectedBrochureId)
  const working = Boolean(
    brochure?.job && ["QUEUED", "RUNNING", "CANCEL_REQUESTED"].includes(brochure.job.status),
  )
  const { visible, all, inCategory, isLoading } = useVisibleFigures(selectedBrochureId, working)

  // Counted over the category in view, so each tab's number is what clicking it
  // will actually show.
  const counts = useMemo(() => {
    const result: Record<string, number> = {}
    for (const figure of inCategory) result[figure.status] = (result[figure.status] ?? 0) + 1
    return result
  }, [inCategory])

  // Brochure-wide on purpose, unlike the tab counts above. Discard all acts on
  // every figure in the brochure, whatever category is in view, so its label
  // has to count the same set — otherwise "Discard all 3" under a Gallery
  // filter would quietly drop review figures in every other category too.
  const toReview = useMemo(() => all.filter((f) => f.status === "needs_review").length, [all])

  // Land on the queue that needs a human rather than on everything. Keyed on the
  // brochure so it happens once per selection: switching tabs by hand is never
  // undone underneath you, and coming back to a brochure you have worked through
  // lands on All because nothing is left to review.
  // Seeded with the brochure restored from the URL, so a shared link to the
  // Kept tab is not immediately overwritten by the open-on-review default.
  const defaultedFor = useRef<string | null>(restoredStatusFor)
  useEffect(() => {
    if (!selectedBrochureId || isLoading) return
    if (defaultedFor.current === selectedBrochureId) return
    defaultedFor.current = selectedBrochureId
    setStatusFilter(toReview > 0 ? "needs_review" : "all")
    // A category chosen on one brochure must not silently narrow the next. It
    // did: a Gallery filter carried over through the URL, and a brochure of 134
    // figures showed ten with nothing on screen saying why. A brochure restored
    // from a link skips this, so a shared Gallery view still opens on Gallery.
    setCategoryFilter("all")
  }, [selectedBrochureId, isLoading, toReview, setStatusFilter, setCategoryFilter])

  const at = orderedBrochureIds.indexOf(selectedBrochureId ?? "")
  const hasNext = at >= 0 && at < orderedBrochureIds.length - 1

  /**
   * Clearing the queue lands on Kept, not on the next brochure. Emptying To
   * review would otherwise leave you staring at an empty tab, and the useful
   * next thing is to check what survived. Moving on stays a deliberate click.
   */
  const runBulk = async (action: "keep_all" | "drop_unreviewed", verb: string) => {
    if (!selectedBrochureId) return
    const result = await bulk.mutateAsync({ brochureId: selectedBrochureId, action })
    setStatusFilter("approved")
    toast.success(
      result.changed > 0 ? `${verb} ${result.changed} figures` : "Nothing left to review",
      { description: "Showing what is kept — check it, then move on." },
    )
  }

  // drop_unreviewed, not drop_all: a figure already kept by hand is left alone.
  const discardAll = () => runBulk("drop_unreviewed", "Discarded")
  const keepAll = () => runBulk("keep_all", "Kept")

  if (!brochure) {
    return (
      <Empty
        icon={<Layers className="size-8 text-muted-foreground/30" />}
        title="No brochure selected"
        hint="Choose one on the left to see what was pulled out of it."
      />
    )
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-col gap-2.5 border-b px-4 py-3">
        <div className="flex items-baseline justify-between gap-4">
          {/* The title is the way into the source PDF. New tab, because losing
              the review you are part-way through to a PDF viewer is worse than
              an extra tab. */}
          <a
            href={`/api/brochures/${brochure.id}/file`}
            target="_blank"
            rel="noopener noreferrer"
            title="Open the original PDF in a new tab"
            className="group/title flex min-w-0 items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <h2 className="truncate text-[13px] font-medium underline-offset-2 group-hover/title:underline">
              {brochure.originalName}
            </h2>
            <ExternalLink className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100" />
          </a>
          <div className="flex shrink-0 items-center gap-2">
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {all.length} figures · {brochure.pageCount} pages
            </span>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              title="Cut extra figures out of the original PDF"
              className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <FileInput className="size-3" />
              Import from PDF
            </button>
            <div className="flex items-center rounded-md border p-0.5">
              {(["figures", "amenities"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setView(key)}
                  className={cn(
                    "flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium capitalize transition-colors",
                    view === key
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {key === "amenities" ? (
                    <ListChecks className="size-3" />
                  ) : (
                    <Layers className="size-3" />
                  )}
                  {key}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* One row. Status is a mode, so it stays as segments; category is a
            refinement, so it collapses into a select. */}
        <div className={cn("flex items-center gap-2", view !== "figures" && "hidden")}>
          <div className="flex items-center rounded-md border p-0.5">
            {STATUSES.map((status) => {
              const count =
                status.value === "all" ? inCategory.length : (counts[status.value] ?? 0)
              return (
                <button
                  key={status.value}
                  type="button"
                  onClick={() => setStatusFilter(status.value)}
                  className={cn(
                    "rounded px-2 py-1 text-[11px] font-medium transition-colors",
                    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    statusFilter === status.value
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {status.label}
                  <span className="ml-1.5 font-mono tabular-nums opacity-60">{count}</span>
                </button>
              )
            })}
          </div>

          <Select
            value={categoryFilter}
            onValueChange={(value) => setCategoryFilter(value as Category | "all")}
          >
            <SelectTrigger className="h-7 w-36 text-[11px]">
              {/* Base UI renders the raw value, so the label is mapped here. */}
              <SelectValue>
                {(value) =>
                  value === "all" ? "Any category" : CATEGORY_LABEL[value as Category]
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="text-xs">
                Any category
              </SelectItem>
              {KEEP_CATEGORIES.map((category) => (
                <SelectItem key={category} value={category} className="text-xs">
                  {CATEGORY_LABEL[category]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* Quick actions for the queue on screen. Keep all / Discard all are
              shown only while reviewing, because that is the only tab where
              "all of these" is one decision. Next is always there, so moving on
              does not depend on having just cleared something. */}
          <div className="ml-auto flex items-center gap-1">
            {/* The undo for Drop all. Only a person's drops come back, and they
                come back to review — never straight into an export. */}
            {statusFilter === "discarded" && (counts.discarded ?? 0) > 0 && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={bulk.isPending}
                  onClick={async () => {
                    if (!selectedBrochureId) return
                    const result = await bulk.mutateAsync({
                      brochureId: selectedBrochureId,
                      action: "restore_dropped",
                    })
                    setStatusFilter("needs_review")
                    toast.success(
                      result.changed > 0
                        ? `Restored ${result.changed} figures to review`
                        : "Nothing to restore",
                      {
                        description:
                          result.changed > 0
                            ? "Only figures a person dropped. The model's own drops stay dropped."
                            : "Every dropped figure here was dropped by the model, not by a person.",
                      },
                    )
                  }}
                  className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <RotateCcw className="size-3.5" />
                  Restore dropped
                </Button>
                <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
              </>
            )}
            {statusFilter === "needs_review" && toReview > 0 && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={bulk.isPending}
                  onClick={keepAll}
                  className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <CheckCheck className="size-3.5" />
                  Keep all
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={bulk.isPending}
                  onClick={discardAll}
                  className="h-7 px-2 text-[11px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                  Discard all
                  <span className="font-mono tabular-nums opacity-60">{toReview}</span>
                </Button>
                <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
              </>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={!hasNext}
              onClick={selectNextBrochure}
              title={hasNext ? "Open the next brochure in the list" : "Last brochure in the list"}
              className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            >
              Next PDF
              <ArrowRight className="size-3.5" />
            </Button>
          </div>
        </div>
      </header>

      {view === "amenities" ? (
        <AmenitiesPanel brochureId={brochure.id} />
      ) : (
      <ScrollArea className="flex-1">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3 p-4">
          {isLoading &&
            Array.from({ length: 8 }, (_, key) => (
              <Skeleton key={key} className="aspect-4/3 w-full rounded-lg" />
            ))}

          {!isLoading && visible.length === 0 && (
            <div className="col-span-full py-20">
              <Empty
                icon={<ImageOff className="size-8 text-muted-foreground/30" />}
                title={all.length === 0 ? "Nothing extracted yet" : "Nothing here"}
                hint={
                  all.length === 0
                    ? PROCESSING_ENABLED
                      ? "Figures appear as the worker classifies them."
                      : "Processing is paused here. Use Import from PDF to add figures."
                    : statusFilter === "needs_review"
                      ? "Everything has been reviewed."
                      : "Try a different filter."
                }
              />
            </div>
          )}

          {visible.map((figure) => (
            <div key={figure.id} className="flex flex-col gap-1">
              <FigureCard
                figure={figure}
                brochureId={selectedBrochureId}
                threshold={settings?.confidenceThreshold ?? 0.75}
                onCrop={() => selectFigure(figure.id)}
              />
              {/* Only master plans are offered this, and only where it is the
                  figure's own category — the button is the entry point, the
                  dialog does the comparing. */}
              {figure.classification?.category === "master_plan" && (
                <button
                  type="button"
                  onClick={() => setBgFor(figure.id)}
                  className={cn(
                    "flex items-center justify-center gap-1 rounded border px-2 py-1 text-[10px] font-medium transition-colors",
                    figure.bgStatus === "accepted"
                      ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                      : figure.bgStatus === "suggested"
                        ? "border-amber-500/40 text-amber-600 dark:text-amber-400"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <Eraser className="size-3" />
                  {figure.bgStatus === "accepted"
                    ? "background removed"
                    : figure.bgStatus === "suggested"
                      ? "suggestion ready"
                      : figure.bgStatus === "rejected"
                        ? "suggestion rejected"
                        : "remove background"}
                </button>
              )}
            </div>
          ))}
        </div>
      </ScrollArea>
      )}

      {importOpen && (
        <ImportFromPdfDialog
          brochureId={brochure.id}
          open={importOpen}
          onOpenChange={setImportOpen}
        />
      )}

      {bgFor && (
        <BgSuggestion
          figure={all.find((f) => f.id === bgFor)!}
          open={Boolean(bgFor)}
          onOpenChange={(next) => !next && setBgFor(null)}
        />
      )}
    </div>
  )
}

function Empty({
  icon,
  title,
  hint,
}: {
  icon: React.ReactNode
  title: string
  hint: string
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      {icon}
      <p className="text-[13px] font-medium">{title}</p>
      <p className="max-w-[28ch] text-xs text-muted-foreground">{hint}</p>
    </div>
  )
}
