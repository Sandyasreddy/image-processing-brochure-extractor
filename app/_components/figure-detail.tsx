"use client"

import { ChevronRight, Copy, Loader2, Replace, Tag, X } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import { CATEGORY_LABEL, CategoryBadge, ConfidenceBadge } from "@/app/_components/category-badge"
import { CropEditor, DEFAULT_CROP } from "@/app/_components/crop-editor"
import { useReview, useSettings } from "@/app/_hooks/use-data"
import { useVisibleFigures } from "@/app/_hooks/use-visible-figures"
import { useWorkspace } from "@/app/_stores/workspace"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { KEEP_CATEGORIES } from "@/lib/constants"
import { cn } from "@/lib/utils"
import type { FigureDto } from "@/app/_hooks/use-data"
import type { Category, KeepCategory, NormBox } from "@/types"

/**
 * Cropping, and nothing else.
 *
 * Keep, drop and re-categorise all happen on the card now, so this opens only
 * when someone needs room to draw a box. What the model thought moves into a
 * disclosure: it answers a question asked rarely and loudly — "why did it say
 * that?" — which does not justify a permanent third of the screen.
 */
/**
 * `siblings` is whatever list the figure was opened from — the brochure's grid
 * in the workspace, the project-wide queue in Review. It decides what Previous
 * and Next walk through, so stepping always follows the order actually on
 * screen rather than a list this component guessed at.
 */
export function FigureDetail({ siblings }: { siblings?: FigureDto[] }) {
  const { selectedBrochureId, selectedFigureId, selectFigure } = useWorkspace()
  const { data: settings } = useSettings()
  const grid = useVisibleFigures(selectedBrochureId)
  const review = useReview()

  const visible = siblings ?? grid.visible
  const figure = visible.find((entry) => entry.id === selectedFigureId) ?? null

  const [category, setCategory] = useState<KeepCategory>("gallery")
  const [box, setBox] = useState<NormBox>(DEFAULT_CROP)

  useEffect(() => {
    if (!figure) return
    const current = figure.classification?.category
    setCategory(
      current && (KEEP_CATEGORIES as readonly string[]).includes(current)
        ? (current as KeepCategory)
        : "gallery",
    )
    setBox(DEFAULT_CROP)
  }, [figure?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!figure) return null

  const close = () => selectFigure(null)

  const save = async (action: "recrop" | "crop_new") => {
    try {
      await review.mutateAsync({
        figureId: figure.id,
        action,
        category,
        crop: box,
        expectedVersion: figure.version,
      })
    } catch {
      return
    }
    if (action === "crop_new") {
      toast.success("Saved as a new image — the original is untouched")
      setBox(DEFAULT_CROP)
    } else {
      toast.success("Replaced")
      close()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[88vh] max-w-[1100px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1100px]"
      >
        <DialogTitle className="sr-only">
          Crop page {figure.page}, figure {figure.index}
        </DialogTitle>

        <div className="flex items-center justify-between border-b px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium">
              Page {figure.page} · figure {figure.index}
            </span>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {figure.width} × {figure.height}
            </span>
          </div>
          <Button size="icon" variant="ghost" className="size-7" onClick={close}>
            <X className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 bg-neutral-900">
          <CropEditor src={figure.imageUrl} value={box} onChange={setBox} />
        </div>

        <div className="flex flex-col gap-2 border-t px-4 py-3">
          <div className="flex items-center gap-2">
            <Select value={category} onValueChange={(value) => setCategory(value as KeepCategory)}>
              <SelectTrigger className="h-8 w-40 text-xs">
                {/* Base UI renders the raw value ("master_plan"), not the label. */}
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

            {category !== figure.classification?.category && (
              <Button
                size="sm"
                variant="ghost"
                className="text-xs"
                disabled={review.isPending}
                onClick={async () => {
                  try {
                    await review.mutateAsync({
                      figureId: figure.id,
                      action: "approve",
                      category,
                      expectedVersion: figure.version,
                    })
                  } catch {
                    return
                  }
                  toast.success(`Changed to ${CATEGORY_LABEL[category].toLowerCase()}`)
                }}
                title="Keep the image as it is and only change its type"
              >
                <Tag className="size-3.5" />
                Change type only
              </Button>
            )}

            <div className="ml-auto flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={review.isPending}
                onClick={() => void save("crop_new")}
                title="Keep the original and add this region as a second image"
              >
                {review.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Copy className="size-3.5" />
                )}
                Save as new
              </Button>
              <Button size="sm" disabled={review.isPending} onClick={() => void save("recrop")}>
                <Replace className="size-3.5" />
                Replace
              </Button>
            </div>
          </div>

          {figure.classification && (
            <Collapsible>
              <CollapsibleTrigger className="group inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                {/* Base UI marks open state with data-open, not data-state="open". */}
                <ChevronRight className="size-3 transition-transform group-data-open:rotate-90" />
                What the model saw
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-2">
                <div className="flex items-start gap-4">
                  <dl className="grid flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
                    <dt className="text-muted-foreground">Said</dt>
                    <dd>
                      <CategoryBadge category={figure.classification.category} />
                    </dd>
                    <dt className="text-muted-foreground">Confidence</dt>
                    <dd>
                      <ConfidenceBadge
                        value={figure.classification.confidence}
                        source={figure.classification.confidenceSource}
                        threshold={settings?.confidenceThreshold ?? 0.75}
                      />
                    </dd>
                    <dt className="text-muted-foreground">Issue</dt>
                    <dd
                      className={cn(
                        figure.classification.issue !== "none" && "text-amber-600 dark:text-amber-400",
                      )}
                    >
                      {figure.classification.issue}
                    </dd>
                    <dt className="text-muted-foreground">People</dt>
                    <dd>{figure.classification.peoplePresent ? "yes" : "no"}</dd>
                    <dt className="text-muted-foreground">Detector</dt>
                    <dd className="font-mono tabular-nums">
                      {figure.detectionConfidence.toFixed(2)}
                    </dd>
                  </dl>
                  {figure.vlmUrl && (
                    <div className="w-40 shrink-0">
                      <p className="mb-1 text-[10px] text-muted-foreground">
                        the {settings?.vlmTargetWidth ?? 1000}px copy it was sent
                      </p>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={figure.vlmUrl}
                        alt="Reduced-resolution copy sent to the model"
                        className="w-full rounded border bg-muted object-contain"
                        onError={(event) => {
                          event.currentTarget.style.display = "none"
                        }}
                      />
                    </div>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
