"use client"

import { AlertTriangle, ChevronDown, ExternalLink, FileText, Loader2, MoreHorizontal, Play, RefreshCw, RotateCcw, Upload } from "lucide-react"
import { useEffect, useRef } from "react"
import { toast } from "sonner"

import {
  BROCHURE_STATES,
  useBrochureList,
  useBulkDecide,
  useProcessAll,
  useReprocessAll,
  useReprocess,
  useUploadBrochures,
  useUploadZip,
  type Brochure,
  type BrochureState,
  type StateCounts,
} from "@/app/_hooks/use-data"
import { useWorkspace } from "@/app/_stores/workspace"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDuration } from "@/lib/duration"
import { PROCESSING_ENABLED } from "@/lib/constants"
import { cn } from "@/lib/utils"

export function BrochureList() {
  const { projectId, brochureState, setBrochureState } = useWorkspace()
  const upload = useUploadBrochures(projectId)
  const uploadZip = useUploadZip(projectId)
  const processAll = useProcessAll(projectId)
  const reprocessAll = useReprocessAll(projectId)
  const fileInput = useRef<HTMLInputElement>(null)

  const list = useBrochureList(projectId, brochureState)
  const counts = list.counts
  const total = BROCHURE_STATES.reduce((sum, state) => sum + counts[state], 0)

  /**
   * The button follows the filter. On `failed` it retries those; everywhere
   * else it starts whatever has never been tried. It stays visible with a
   * reason when there is nothing to do, rather than vanishing and leaving you
   * wondering where it went.
   */
  const retrying = brochureState === "failed"
  const startable = retrying ? counts.failed : counts.unprocessed

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return
    const all = Array.from(files)
    const zips = all.filter((file) => file.name.toLowerCase().endsWith(".zip"))
    const pdfs = all.filter((file) => file.name.toLowerCase().endsWith(".pdf"))
    try {
      for (const zip of zips) {
        await uploadZip.mutateAsync(zip)
        toast.success(`${zip.name} uploaded — finding the PDFs inside it`)
      }
      if (pdfs.length === 0) return
      const result = await upload.mutateAsync(pdfs)
      const fresh = result.added.length - result.duplicates.length
      if (fresh > 0) toast.success(`Added ${fresh}`)
      if (result.duplicates.length > 0) {
        toast.info(
          PROCESSING_ENABLED
            ? `${result.duplicates.length} already processed — reused, not re-run`
            : `${result.duplicates.length} already here — not added twice`,
        )
      }
    } catch {
      /* surfaced by the api layer */
    } finally {
      if (fileInput.current) fileInput.current.value = ""
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2.5 border-b bg-muted/30 p-3">
        <div className="flex items-center justify-between">
          <h2 className="text-[13px] font-semibold tracking-tight">Brochures</h2>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{total}</span>
        </div>

        <input
          ref={fileInput}
          type="file"
          accept=".pdf,.zip,application/pdf,application/zip"
          multiple
          hidden
          onChange={(event) => void onFiles(event.target.files)}
        />
        <Button
          size="sm"
          variant="outline"
          className="w-full"
          disabled={!projectId || upload.isPending || uploadZip.isPending}
          onClick={() => fileInput.current?.click()}
        >
          {upload.isPending || uploadZip.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Upload className="size-3.5" />
          )}
          Upload PDFs or a .zip
        </Button>

        <StateChips counts={counts} total={total} active={brochureState} onPick={setBrochureState} />

        {/* Process all, with Reprocess all behind the arrow. The arrow stays
            enabled when the main button is not: "Nothing to process" is
            exactly when running everything again is the thing you want. */}
        {PROCESSING_ENABLED ? (
          <div className="flex w-full items-stretch">
            <Button
              size="sm"
              className="flex-1 rounded-r-none"
              disabled={processAll.isPending || startable === 0}
              onClick={async () => {
                try {
                  const result = await processAll.mutateAsync(retrying ? "failed" : "unprocessed")
                  toast.success(
                    result.queued > 0
                      ? `Queued ${result.queued} — this runs on the server, you can close the tab`
                      : "Nothing to start",
                  )
                } catch {
                  /* surfaced by the api layer */
                }
              }}
            >
              {processAll.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : retrying ? (
                <RefreshCw className="size-3.5" />
              ) : (
                <Play className="size-3.5" />
              )}
              {startable === 0
                ? counts.queued + counts.working > 0
                  ? `${counts.queued + counts.working} already running`
                  : "Nothing to process"
                : retrying
                  ? `Retry ${startable} failed`
                  : `Process ${startable}`}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={!projectId || reprocessAll.isPending}
                aria-label="More processing options"
                className={cn(
                  "inline-flex items-center justify-center rounded-r-md border-l border-primary-foreground/20 bg-primary px-2 text-primary-foreground transition-colors",
                  "hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  "disabled:opacity-50",
                )}
              >
                {reprocessAll.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem
                  className="flex-col items-start gap-0.5 text-xs"
                  // onClick, not onSelect: Base UI silently ignores onSelect.
                  onClick={async () => {
                    const ok = window.confirm(
                      `Reprocess all ${total} brochures?\n\n` +
                        "Anything never extracted is extracted. Everything already done is " +
                        "re-classified with the current prompt and rules.\n\n" +
                        "Decisions a person made — kept, dropped, re-typed — are not touched.",
                    )
                    if (!ok) return
                    try {
                      const result = await reprocessAll.mutateAsync()
                      const parts = [
                        result.reclassify > 0 ? `${result.reclassify} to re-classify` : null,
                        result.extract > 0 ? `${result.extract} to extract` : null,
                      ].filter(Boolean)
                      toast.success(
                        parts.length > 0 ? `Queued ${parts.join(", ")}` : "Everything is already queued",
                        { description: "Your own keep / drop decisions are left as they are." },
                      )
                    } catch {
                      /* surfaced by the api layer */
                    }
                  }}
                >
                  <span className="flex items-center gap-1.5 font-medium">
                    <RotateCcw className="size-3.5" />
                    Reprocess all
                  </span>
                  <span className="pl-5 text-[11px] text-muted-foreground">
                    Run everything again with the current prompt. Keeps your decisions.
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : (
          // QC-only deployment: nothing is extracted here, so there is nothing
          // to start. Said once, plainly, instead of a button that fails.
          <p className="rounded-md border border-dashed px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            Processing is paused here — this is set up for QC. Upload a PDF, then use{" "}
            <span className="font-medium text-foreground">Import from PDF</span> to add figures.
          </p>
        )}
      </div>

      <ScrollArea className="flex-1">
        <Rows query={list} />
      </ScrollArea>
    </div>
  )
}

/**
 * The state breakdown, as chips rather than a divided row.
 *
 * Each one is also the filter for that state, so the numbers double as
 * navigation. A state with nothing in it is hidden — five permanent zeroes
 * would be noise, and `failed` appearing at all is itself the signal.
 */
function StateChips({
  counts,
  total,
  active,
  onPick,
}: {
  counts: StateCounts
  total: number
  active: string
  onPick: (value: BrochureState | "all") => void
}) {
  const chip = (
    key: BrochureState | "all",
    label: string,
    count: number,
    dot?: string,
  ) => (
    <button
      key={key}
      type="button"
      onClick={() => onPick(key)}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-medium transition-all",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active === key
          ? "border-foreground/25 bg-foreground/[0.07] text-foreground shadow-sm"
          : "border-border/60 text-muted-foreground hover:border-border hover:bg-accent/40",
      )}
    >
      {dot && <span className={cn("size-1.5 rounded-full", dot)} />}
      {label}
      <span className="font-mono tabular-nums opacity-60">{count}</span>
    </button>
  )

  return (
    <div className="flex flex-wrap gap-1">
      {chip("all", "all", total)}
      {counts.unprocessed > 0 && chip("unprocessed", "not started", counts.unprocessed, "bg-muted-foreground/40")}
      {counts.queued > 0 && chip("queued", "queued", counts.queued, "bg-muted-foreground/60")}
      {counts.working > 0 && chip("working", "working", counts.working, "animate-pulse bg-sky-500")}
      {counts.done > 0 && chip("done", "done", counts.done, "bg-emerald-500")}
      {counts.failed > 0 && chip("failed", "failed", counts.failed, "bg-destructive")}
    </div>
  )
}

function Rows({ query }: { query: ReturnType<typeof useBrochureList> }) {
  const { projectId, selectedBrochureId, selectBrochure, setOrderedBrochureIds } = useWorkspace()
  const reprocess = useReprocess(projectId)
  const sentinel = useRef<HTMLDivElement>(null)

  // Publish the order for "next brochure", and open the top one so the
  // workspace is never an empty pane waiting for a click. The top row is the
  // one with the most to review, so the default lands on the real work.
  const ids = query.items.map((brochure) => brochure.id)
  const idKey = ids.join(",")
  useEffect(() => {
    setOrderedBrochureIds(ids)
    if (!selectedBrochureId && ids[0]) selectBrochure(ids[0])
    // idKey stands in for ids: a new array every render would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idKey, selectedBrochureId, selectBrochure, setOrderedBrochureIds])

  useEffect(() => {
    const node = sentinel.current
    if (!node) return
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && query.hasNextPage && !query.isFetchingNextPage) {
        void query.fetchNextPage()
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [query])

  if (query.isLoading) {
    return (
      <div className="space-y-1 p-2">
        {[0, 1, 2].map((key) => (
          <Skeleton key={key} className="h-12 w-full" />
        ))}
      </div>
    )
  }

  if (query.items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1.5 px-3 py-10 text-center">
        <FileText className="size-6 text-muted-foreground/30" />
        <p className="text-[11px] text-muted-foreground">Nothing here</p>
      </div>
    )
  }

  return (
    <div className="space-y-1 p-2 pb-6">
      {query.items.map((brochure) => (
        <Row
          key={brochure.id}
          brochure={brochure}
          active={selectedBrochureId === brochure.id}
          onSelect={() => selectBrochure(brochure.id)}
          onRerun={() => void reprocess.mutateAsync([brochure.id])}
        />
      ))}
      <div ref={sentinel} className="h-4">
        {query.isFetchingNextPage && (
          <p className="py-1 text-center text-[10px] text-muted-foreground">loading…</p>
        )}
      </div>
    </div>
  )
}

/**
 * Whether retrying could plausibly help.
 *
 * A PDF with no pages, or one that cannot be opened, will fail identically
 * however many times you ask — offering "Try again" there is a button that
 * wastes GPU time and lies about the outcome. A worker restart or an
 * unreachable model is the opposite: retrying is exactly the fix.
 */
function classifyFailure(error: string | null): { terminal: boolean; text: string } {
  const message = (error ?? "").toLowerCase()
  if (message.includes("no pages") || message.includes("0 pages")) {
    return { terminal: true, text: "No pages in this PDF" }
  }
  if (message.includes("could not be opened") || message.includes("pdf_unreadable")) {
    return { terminal: true, text: "This PDF could not be opened" }
  }
  if (message.includes("no images") || message.includes("no figures")) {
    return { terminal: true, text: "No images found in this PDF" }
  }
  if (message.includes("interrupted too often") || message.includes("stopped 3 times")) {
    return { terminal: true, text: "Stopped repeatedly — needs a look" }
  }
  return { terminal: false, text: error ?? "Extraction failed" }
}

function Row({
  brochure,
  active,
  onSelect,
  onRerun,
}: {
  brochure: Brochure
  active: boolean
  onSelect: () => void
  onRerun: () => void
}) {
  const bulk = useBulkDecide()
  const job = brochure.job
  const working = brochure.state === "working"
  const failed = brochure.state === "failed"

  const run = async (
    action: "keep_all" | "drop_all" | "drop_unreviewed" | "restore_dropped",
    label: string,
  ) => {
    const result = await bulk.mutateAsync({ brochureId: brochure.id, action })
    toast.success(result.changed > 0 ? `${label} — ${result.changed} figures` : "Nothing to change")
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") onSelect()
      }}
      className={cn(
        "group relative cursor-pointer overflow-hidden rounded-md border py-2 pr-2 pl-3 transition-all",
        active
          ? "border-primary/40 bg-accent shadow-sm"
          : "border-transparent hover:border-border/60 hover:bg-accent/40",
      )}
    >
      {/* A state rail: the list gets rhythm without a colour per row. */}
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-1 left-0 w-0.5 rounded-full",
          working
            ? "animate-pulse bg-sky-500"
            : failed
              ? "bg-destructive"
              : brochure.state === "done"
                ? "bg-emerald-500/70"
                : brochure.state === "queued"
                  ? "bg-muted-foreground/30"
                  : "bg-transparent",
        )}
      />
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {/* The name opens the source PDF; the rest of the row selects. The
              click is stopped here so one does not also do the other. */}
          <a
            href={`/api/brochures/${brochure.id}/file`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            title={`${brochure.originalName} — open the PDF in a new tab`}
            className="flex min-w-0 items-center gap-1 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="truncate text-[13px] font-medium underline-offset-2 hover:underline">
              {brochure.originalName}
            </span>
            <ExternalLink className="size-2.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-70" />
          </a>
          {/* Facts about the file itself, including what it cost to extract.
              Compute sits here rather than with the review counts because it
              describes the PDF, not the state of anyone's decisions about it. */}
          <p className="font-mono text-[10px] text-muted-foreground tabular-nums">
            {brochure.pageCount} pages · {(brochure.bytes / 1e6).toFixed(1)} MB
            {brochure.processingMs > 0 && (
              <span title="Compute spent extracting this PDF, not counting time queued">
                {" · "}
                {formatDuration(brochure.processingMs)}
              </span>
            )}
          </p>

          <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] tabular-nums">
            {working && (
              <span className="flex items-center gap-1 text-sky-600 dark:text-sky-400">
                <Loader2 className="size-2.5 animate-spin" />
                {job?.progress?.label ?? "working"}
              </span>
            )}
            {brochure.state === "queued" && <span className="text-muted-foreground">queued</span>}
            {brochure.approved > 0 && (
              <span className="text-muted-foreground">{brochure.approved} kept</span>
            )}
            {brochure.needsReview > 0 && (
              <span className="text-amber-600 dark:text-amber-400">
                {brochure.needsReview} to review
              </span>
            )}
          </div>

          {failed &&
            (() => {
              const reason = classifyFailure(job?.error ?? null)
              return (
                <div
                  className={cn(
                    "mt-1.5 flex items-start gap-1.5 rounded border p-1.5",
                    reason.terminal
                      ? "border-border bg-muted/50"
                      : "border-destructive/30 bg-destructive/5",
                  )}
                >
                  <AlertTriangle
                    className={cn(
                      "mt-px size-3 shrink-0",
                      reason.terminal ? "text-muted-foreground" : "text-destructive",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        "text-[10px] leading-snug break-words",
                        reason.terminal ? "text-muted-foreground" : "text-destructive",
                      )}
                    >
                      {reason.text}
                    </p>
                    {/* No retry when retrying cannot help — it would burn GPU
                        time to reach the same answer. */}
                    {!reason.terminal && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation()
                          onRerun()
                        }}
                        className="mt-1 text-[10px] font-medium text-destructive underline-offset-2 hover:underline"
                      >
                        Try again
                      </button>
                    )}
                  </div>
                </div>
              )
            })()}

          {working && job?.progress?.total ? (
            <div className="mt-1.5 h-0.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-sky-500 transition-[width] duration-500"
                style={{
                  width: `${Math.min(100, ((job.progress.done ?? 0) / job.progress.total) * 100)}%`,
                }}
              />
            </div>
          ) : null}
        </div>

        {brochure.state === "done" && (
          <DropdownMenu>
            <DropdownMenuTrigger
              onClick={(event) => event.stopPropagation()}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              aria-label={`Actions for ${brochure.originalName}`}
            >
              <MoreHorizontal className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuGroup>
                <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                  {brochure.figureCount} figures
                </DropdownMenuLabel>
                <DropdownMenuItem
                  className="text-xs"
                  disabled={bulk.isPending || brochure.needsReview === 0}
                  onClick={() => void run("keep_all", "Kept")}
                >
                  Keep all
                  <span className="ml-auto font-mono text-[10px] text-muted-foreground tabular-nums">
                    {brochure.needsReview}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="text-xs"
                  disabled={bulk.isPending || brochure.needsReview === 0}
                  onClick={() => void run("drop_unreviewed", "Dropped unreviewed")}
                >
                  Drop unreviewed
                  <span className="ml-auto font-mono text-[10px] text-muted-foreground tabular-nums">
                    {brochure.needsReview}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="text-xs text-destructive"
                  disabled={bulk.isPending || brochure.figureCount === 0}
                  onClick={() => {
                    if (window.confirm(`Drop all ${brochure.figureCount} figures from this brochure?`)) {
                      void run("drop_all", "Dropped all")
                    }
                  }}
                >
                  Drop all
                  <span className="ml-auto font-mono text-[10px] tabular-nums">
                    {brochure.figureCount}
                  </span>
                </DropdownMenuItem>
                {/* Sits beside Drop all, because that is where someone who just
                    regretted it will look. */}
                <DropdownMenuItem
                  className="text-xs"
                  disabled={bulk.isPending || brochure.discarded === 0}
                  onClick={() => void run("restore_dropped", "Restored to review")}
                >
                  Restore dropped
                </DropdownMenuItem>
              </DropdownMenuGroup>
              {PROCESSING_ENABLED && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-xs" onClick={onRerun}>
                    <RefreshCw className="size-3" />
                    Re-run extraction
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  )
}

