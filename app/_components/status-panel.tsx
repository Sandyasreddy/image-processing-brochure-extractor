"use client"

import { Download, Loader2, Package } from "lucide-react"
import { toast } from "sonner"

import {
  useExports,
  useJobs,
  useProjectStats,
  useRequestExport,
  type ExportRow,
  type JobRow,
} from "@/app/_hooks/use-data"
import { useWorkspace } from "@/app/_stores/workspace"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { formatDuration } from "@/lib/duration"
import { cn } from "@/lib/utils"

const WORKING = ["QUEUED", "RUNNING", "CANCEL_REQUESTED"]

export function StatusPanel() {
  const { projectId } = useWorkspace()
  const { data: jobs } = useJobs(projectId)
  const { data: stats } = useProjectStats(projectId)
  const { data: exports } = useExports(projectId)
  const requestExport = useRequestExport(projectId)

  // Already in queue order from the API: running first, then oldest-queued.
  const active = (jobs ?? []).filter((job) => WORKING.includes(job.status))
  const totals = stats ?? { kept: 0, review: 0, dropped: 0, processingMs: 0 }

  const latest = exports?.[0]
  const earlier = exports?.slice(1) ?? []

  return (
    <div className="flex h-full flex-col">
      {/* One line of figures, not three tiles. */}
      <div className="border-b bg-muted/30 px-4 py-3">
        <dl className="grid grid-cols-3 gap-2">
          <Stat value={totals.kept} label="kept" />
          <Stat
            value={totals.review}
            label="to review"
            tone={totals.review > 0 ? "text-amber-600 dark:text-amber-400" : undefined}
          />
          <Stat value={totals.dropped} label="dropped" tone="text-muted-foreground" />
        </dl>
        {totals.processingMs > 0 && (
          <p
            className="mt-2 font-mono text-[10px] text-muted-foreground tabular-nums"
            title="GPU and CPU time actually spent extracting, not counting anything waiting in the queue"
          >
            {formatDuration(totals.processingMs)} compute
          </p>
        )}
      </div>

      <div className="flex items-baseline justify-between px-4 pt-3 pb-1">
        <span className="text-[11px] font-medium text-muted-foreground">Queue</span>
        {active.length > 0 && (
          <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
            {active.length}
          </span>
        )}
      </div>
      <ScrollArea className="flex-1">
        <div className="space-y-1.5 px-3 pb-3">
          {active.length === 0 && (
            <p className="py-6 text-center text-[11px] text-muted-foreground">
              Nothing queued.
            </p>
          )}
          {active.map((job) => (
            <RunningJob key={job.id} job={job} />
          ))}
        </div>
      </ScrollArea>

      <Separator />

      <div className="space-y-2 p-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Package className="size-3" />
            Export
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-[11px]"
            disabled={!projectId || requestExport.isPending || totals.kept === 0}
            onClick={async () => {
              try {
                await requestExport.mutateAsync({})
                toast.success("Export queued")
              } catch {
                /* surfaced by the api layer */
              }
            }}
          >
            {requestExport.isPending && <Loader2 className="size-3 animate-spin" />}
            Export {totals.kept > 0 ? totals.kept : ""} kept
          </Button>
        </div>

        {totals.kept === 0 && (
          <p className="text-[10px] text-muted-foreground">
            Keep some figures and they will be zipped up here.
          </p>
        )}

        {latest && <ExportRowView row={latest} />}

        {earlier.length > 0 && (
          <Collapsible>
            <CollapsibleTrigger className="text-[10px] text-muted-foreground hover:text-foreground">
              earlier ({earlier.length})
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1.5 space-y-1.5">
              {earlier.map((row) => (
                <ExportRowView key={row.id} row={row} />
              ))}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  )
}

function Stat({
  value,
  label,
  tone,
}: {
  value: number
  label: string
  tone?: string
}) {
  return (
    <div>
      <dd className={cn("font-mono text-xl leading-none tabular-nums", tone)}>{value}</dd>
      <dt className="mt-1 text-[10px] text-muted-foreground">{label}</dt>
    </div>
  )
}

function RunningJob({ job }: { job: JobRow }) {
  const done = job.progress?.done ?? 0
  const total = job.progress?.total ?? job.brochure?.pageCount ?? 0
  const name =
    job.kind === "INGEST"
      ? `Reading ${job.settings?.originalName ?? "archive"}`
      : (job.brochure?.originalName ?? job.id)

  // A queued job has not started and will not for a while; saying "starting…"
  // for forty of them at once is just wrong.
  const queued = job.status === "QUEUED"

  return (
    <div
      className={cn(
        "rounded-md border p-2",
        queued ? "border-dashed bg-transparent" : "bg-card",
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <p
          className={cn(
            "truncate text-[11px]",
            queued ? "text-muted-foreground" : "font-medium",
          )}
        >
          {name}
        </p>
        {queued && job.position !== null && (
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
            #{job.position}
          </span>
        )}
      </div>

      {queued ? (
        <p className="mt-0.5 text-[10px] text-muted-foreground">
          {job.position === 1 ? "next" : "waiting"}
        </p>
      ) : (
        <>
          <p className="mt-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
            {job.progress?.label ?? "starting…"}
          </p>
          <div className="mt-1.5 h-0.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-sky-500 transition-[width] duration-500"
              style={{ width: total ? `${Math.min(100, (done / total) * 100)}%` : "0%" }}
            />
          </div>
        </>
      )}
    </div>
  )
}

function ExportRowView({ row }: { row: ExportRow }) {
  if (row.status === "DONE") {
    return (
      <a
        href={`/api/exports/${row.id}/file`}
        className="flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-[11px] transition-colors hover:bg-accent"
      >
        <Download className="size-3 shrink-0" />
        <span className="font-mono tabular-nums">{row.fileCount}</span>
        <span className="text-muted-foreground">images</span>
        <span className="ml-auto font-mono text-[10px] text-muted-foreground tabular-nums">
          {((row.sizeBytes ?? 0) / 1e6).toFixed(1)} MB
        </span>
      </a>
    )
  }

  if (row.status === "FAILED" || row.status === "CANCELLED") {
    return (
      <p className="px-2 text-[10px] text-destructive">{row.error ?? row.status.toLowerCase()}</p>
    )
  }

  return (
    <div className="rounded-md border px-2 py-1.5">
      <p className="text-[10px] text-muted-foreground">
        {row.status === "REQUESTED"
          ? `Queued${row.ahead ? ` · ${row.ahead} ahead` : ""}`
          : (row.stage ?? "working…")}
      </p>
      <div className="mt-1 h-0.5 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full bg-foreground/70 transition-[width]"
          style={{ width: `${row.progress}%` }}
        />
      </div>
    </div>
  )
}
