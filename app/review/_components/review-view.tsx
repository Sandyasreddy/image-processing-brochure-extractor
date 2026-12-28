"use client"

import { ArrowLeft, CheckCheck, ImageOff, Loader2 } from "lucide-react"
import Link from "next/link"
import { useEffect, useRef } from "react"

import { FigureCard } from "@/app/_components/figure-card"
import { FigureDetail } from "@/app/_components/figure-detail"
import { useReviewQueue, useSettings, type QueueStatus } from "@/app/_hooks/use-data"
import { useWorkspace } from "@/app/_stores/workspace"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * Every flagged figure in the project, in one grid.
 *
 * Reviewing brochure-by-brochure is the wrong shape once a zip of sixty-five
 * lands — the job is "clear what is flagged", not "open each file in turn". The
 * card is the same one the workspace grid uses, so a decision here behaves
 * identically; the only addition is a line naming where each figure came from,
 * which is the context the per-brochure view gave for free.
 */
const COPY: Record<
  QueueStatus,
  { title: string; unit: string; emptyTitle: string; emptyHint: string }
> = {
  NEEDS_REVIEW: {
    title: "Review",
    unit: "flagged",
    emptyTitle: "Nothing left to review",
    emptyHint: "Every figure in this project has been decided.",
  },
  APPROVED: {
    title: "Curated",
    unit: "kept",
    emptyTitle: "Nothing kept yet",
    emptyHint: "Figures you approve land here, ready to check before they ship.",
  },
}

export function ReviewView({
  fallbackProjectId,
  status = "NEEDS_REVIEW",
}: {
  fallbackProjectId: string | null
  status?: QueueStatus
}) {
  const { projectId: stored, selectFigure } = useWorkspace()
  const projectId = stored ?? fallbackProjectId
  const { data: settings } = useSettings()
  const queue = useReviewQueue(projectId, status)
  const copy = COPY[status]
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = sentinel.current
    if (!node) return
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && queue.hasNextPage && !queue.isFetchingNextPage) {
        void queue.fetchNextPage()
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [queue])

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b px-3">
        <Link
          href="/workspace"
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          Workspace
        </Link>
        <h1 className="text-[13px] font-medium">{copy.title}</h1>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {queue.items.length}
          {queue.hasNextPage ? "+" : ""} {copy.unit}
        </span>
        <Link
          href={status === "APPROVED" ? "/review" : "/curated"}
          className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {status === "APPROVED" ? "Review queue" : "Curated"}
        </Link>
      </header>

      <ScrollArea className="flex-1">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3 p-4">
          {queue.isLoading &&
            Array.from({ length: 12 }, (_, key) => (
              <Skeleton key={key} className="aspect-4/3 w-full rounded-lg" />
            ))}

          {!queue.isLoading && queue.items.length === 0 && (
            <div className="col-span-full flex flex-col items-center justify-center gap-2 py-24 text-center">
              {status === "APPROVED" ? (
                <ImageOff className="size-8 text-muted-foreground/30" />
              ) : (
                <CheckCheck className="size-8 text-muted-foreground/30" />
              )}
              <p className="text-[13px] font-medium">{copy.emptyTitle}</p>
              <p className="max-w-[32ch] text-xs text-muted-foreground">{copy.emptyHint}</p>
            </div>
          )}

          {queue.items.map((figure) => (
            <div key={figure.id} className="flex flex-col gap-1">
              <p
                className="truncate px-0.5 font-mono text-[10px] text-muted-foreground"
                title={`${figure.brochureName} — page ${figure.page}`}
              >
                {figure.brochureName}
                <span className="opacity-60"> · p{figure.page}</span>
              </p>
              <FigureCard
                figure={figure}
                brochureId={figure.brochureId}
                threshold={settings?.confidenceThreshold ?? 0.75}
                // Opens here rather than navigating to the workspace — the
                // queue is the list being worked, so it is also what the
                // modal's Previous/Next should walk.
                onCrop={() => selectFigure(figure.id)}
              />
            </div>
          ))}
        </div>

        <div ref={sentinel} className="h-8">
          {queue.isFetchingNextPage && (
            <p className="flex items-center justify-center gap-1.5 py-2 text-[11px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              loading more
            </p>
          )}
        </div>
      </ScrollArea>

      <FigureDetail siblings={queue.items} />
    </div>
  )
}
