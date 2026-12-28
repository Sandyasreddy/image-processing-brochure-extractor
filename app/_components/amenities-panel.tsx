"use client"

import { Check, ListChecks, Loader2, Sparkles, Trash2, TriangleAlert } from "lucide-react"

import { useAmenities, useDecideAmenity, useExtractAmenities } from "@/app/_hooks/use-data"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { PROCESSING_ENABLED } from "@/lib/constants"
import { cn } from "@/lib/utils"

/**
 * Everything the brochure says it offers, for checking.
 *
 * Two things this view exists to make visible. First, which pages an amenity
 * came from — the same pool named on three pages is one row, and the page list
 * is how you confirm the merge was right rather than trusting it. Second,
 * whether the model *read* the words or *inferred* them from a picture: a
 * guess dressed as a fact is the failure mode worth designing against, so an
 * inferred row is marked and never looks like a printed one.
 */
export function AmenitiesPanel({ brochureId }: { brochureId: string }) {
  const { data, isLoading } = useAmenities(brochureId)
  const extract = useExtractAmenities(brochureId)
  const decide = useDecideAmenity(brochureId)

  const rows = data ?? []
  const pending = rows.filter((r) => r.status === "pending")
  const inferred = rows.filter((r) => !r.printed)

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-4 py-2.5">
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {rows.length} found
          {pending.length > 0 && ` · ${pending.length} to check`}
          {inferred.length > 0 && ` · ${inferred.length} inferred`}
        </span>
{PROCESSING_ENABLED && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto h-7 text-[11px]"
          disabled={extract.isPending}
          onClick={() => extract.mutate()}
        >
          {extract.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Sparkles className="size-3.5" />
          )}
          {rows.length > 0 ? "Read again" : "Read the pages"}
        </Button>
        )}
      </div>

      <ScrollArea className="flex-1">
        <div className="p-3">
          {isLoading && (
            <div className="space-y-1.5">
              {[0, 1, 2, 3, 4].map((k) => (
                <Skeleton key={k} className="h-11 w-full rounded-md" />
              ))}
            </div>
          )}

          {!isLoading && rows.length === 0 && (
            <div className="flex flex-col items-center gap-2 py-20 text-center">
              <ListChecks className="size-8 text-muted-foreground/30" />
              <p className="text-[13px] font-medium">Nothing read yet</p>
              <p className="max-w-[34ch] text-xs text-muted-foreground">
                {PROCESSING_ENABLED
                  ? "Reading every page takes a few seconds. Amenities found on more than one page are merged into one row."
                  : "Reading amenities needs the vision model, which is paused on this deployment."}
              </p>
            </div>
          )}

          <div className="space-y-1">
            {rows.map((row) => {
              const decided = row.status !== "pending"
              return (
                <div
                  key={row.id}
                  className={cn(
                    "group flex items-center gap-2.5 rounded-md border px-2.5 py-2 transition-colors",
                    row.status === "discarded" && "border-transparent opacity-40",
                    row.status === "approved" && "border-emerald-500/30 bg-emerald-500/5",
                    row.status === "pending" && "hover:bg-accent/40",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium">{row.name}</span>
                      {!row.printed && (
                        <span
                          title="The model inferred this from a picture — these words are not printed on the page"
                          className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/15 px-1 py-px text-[9px] font-medium text-amber-600 dark:text-amber-400"
                        >
                          <TriangleAlert className="size-2.5" />
                          inferred
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                      {row.category ?? "uncategorised"}
                      {" · "}
                      {row.pages.length === 1
                        ? `page ${row.pages[0]}`
                        : `pages ${row.pages.join(", ")}`}
                      {row.raw.length > 1 && ` · ${row.raw.length} spellings`}
                    </p>
                  </div>

                  <div
                    className={cn(
                      "flex shrink-0 items-center gap-1",
                      decided && "opacity-0 group-hover:opacity-100",
                    )}
                  >
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      disabled={row.status === "approved"}
                      onClick={() =>
                        decide.mutate({ id: row.id, action: "approve", expectedVersion: row.version })
                      }
                    >
                      <Check className="size-3.5" />
                      Keep
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px] hover:bg-destructive/10 hover:text-destructive"
                      disabled={row.status === "discarded"}
                      onClick={() =>
                        decide.mutate({ id: row.id, action: "discard", expectedVersion: row.version })
                      }
                    >
                      <Trash2 className="size-3.5" />
                      Drop
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </ScrollArea>
    </div>
  )
}
