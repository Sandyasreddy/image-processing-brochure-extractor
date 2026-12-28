"use client"

import { Check, ChevronDown, Crop, MoreHorizontal, Users, X } from "lucide-react"
import { useState } from "react"

import { CATEGORY_LABEL, CategoryBadge, ConfidenceBadge } from "@/app/_components/category-badge"
import type { FigureDto } from "@/app/_hooks/use-data"
import { useFigureDecision } from "@/app/_hooks/use-figure-decision"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { isKeepCategory, KEEP_CATEGORIES } from "@/lib/constants"
import { cn } from "@/lib/utils"

/**
 * The whole review, without opening anything.
 *
 * The three controls are always visible rather than revealed on hover: this is
 * the primary action of the entire screen, and a hover-only control is invisible
 * to a touchpad sweep and unreachable from the keyboard.
 */
export function FigureCard({
  figure,
  brochureId,
  threshold,
  onCrop,
}: {
  figure: FigureDto
  brochureId: string | null
  threshold: number
  onCrop: () => void
}) {
  const { decide, recategorise, isPending } = useFigureDecision(brochureId)

  const category = figure.classification?.category
  // Where Keep sends this figure without asking: its own type, if that type is
  // one that is ever kept. Otherwise nothing — and Keep asks instead of guessing.
  const keepTarget = category && isKeepCategory(category) ? category : null
  const [picking, setPicking] = useState(false)
  const needsReview = figure.status === "needs_review"
  const decided = figure.status === "approved" || figure.status === "discarded"

  return (
    <div
      className={cn(
        "group flex flex-col overflow-hidden rounded-lg border bg-card transition-colors",
        // Amber marks one thing only: a human is needed here.
        needsReview && "border-amber-500/40",
        figure.status === "discarded" && "opacity-45",
      )}
    >
      {/* The image itself opens the figure — clicking a picture to see it
          bigger is the expectation, and the menu is for everything else. */}
      <button
        type="button"
        onClick={onCrop}
        title="Open"
        className="relative aspect-4/3 cursor-zoom-in bg-neutral-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:bg-neutral-900"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={figure.imageUrl}
          alt={`Page ${figure.page}, figure ${figure.index}`}
          loading="lazy"
          className="size-full object-contain"
        />

        {figure.classification?.peoplePresent && (
          <span
            title="People are visible"
            className="absolute top-1.5 right-1.5 rounded bg-amber-500/90 p-1 text-black"
          >
            <Users className="size-3" />
          </span>
        )}

        <span className="absolute bottom-1.5 left-1.5 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white/90 tabular-nums">
          p{figure.page}
        </span>

        {figure.status === "approved" && (
          <span className="absolute top-1.5 left-1.5 rounded bg-emerald-600/90 p-1 text-white">
            <Check className="size-3" />
          </span>
        )}
      </button>

      <div className="flex flex-col gap-1.5 p-2">
        <div className="flex items-center justify-between gap-2">
          {category ? (
            <CategoryBadge category={category} />
          ) : (
            <span className="text-[11px] text-muted-foreground">unclassified</span>
          )}
          {figure.createdBy === "review" ? (
            <span className="font-mono text-[10px] text-muted-foreground">manual</span>
          ) : (
            figure.classification && (
              <ConfidenceBadge
                value={figure.classification.confidence}
                source={figure.classification.confidenceSource}
                threshold={threshold}
              />
            )
          )}
        </div>

        <p className="font-mono text-[10px] text-muted-foreground tabular-nums">
          {figure.width} × {figure.height}
        </p>

        <div className="mt-0.5 flex items-stretch gap-1">
          {/* Keep always says where it is keeping to.
              It used to send no category, and the review route turns an
              approval into a category that is never kept into a discard — so
              Keep on a dropped logo or an unclassified crop silently dropped it
              again, and nothing moved. Now: a figure with a kept type keeps as
              that type in one click; one without opens the picker, because
              there is no right default to guess. The chevron is always there,
              so any image can be moved to any type from any tab. */}
          <div className="flex flex-1 items-stretch">
            <button
              type="button"
              disabled={isPending}
              onClick={() => {
                if (keepTarget) recategorise(figure, keepTarget)
                else setPicking(true)
              }}
              title={keepTarget ? `Keep as ${CATEGORY_LABEL[keepTarget].toLowerCase()}` : "Choose a type to keep it as"}
              className={cn(
                "inline-flex flex-1 items-center justify-center gap-1 rounded-l-md border px-2 py-1.5 text-[11px] font-medium transition-colors",
                "hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-300",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                "disabled:opacity-50",
                figure.status === "approved" && "border-emerald-600/30 text-emerald-700 dark:text-emerald-300",
              )}
            >
              <Check className="size-3" />
              {keepTarget ? "Keep" : "Keep as…"}
            </button>
            <DropdownMenu open={picking} onOpenChange={setPicking}>
              <DropdownMenuTrigger
                disabled={isPending}
                aria-label="Keep as a different type"
                className={cn(
                  "inline-flex items-center justify-center rounded-r-md border border-l-0 px-1 transition-colors",
                  "hover:bg-emerald-500/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  "disabled:opacity-50",
                  figure.status === "approved" && "border-emerald-600/30",
                )}
              >
                <ChevronDown className="size-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44">
                {/* GroupLabel throws outside a Group in Base UI. */}
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                    Keep as
                  </DropdownMenuLabel>
                  {KEEP_CATEGORIES.map((option) => (
                    <DropdownMenuItem
                      key={option}
                      className="text-xs"
                      // onClick, not onSelect: Base UI silently ignores onSelect.
                      onClick={() => recategorise(figure, option)}
                    >
                      {CATEGORY_LABEL[option]}
                      {figure.status === "approved" && category === option && (
                        <Check className="ml-auto size-3" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <button
            type="button"
            disabled={isPending}
            onClick={() => void decide(figure, "discard")}
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors",
              "hover:bg-destructive/10 hover:text-destructive",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              "disabled:opacity-50",
              figure.status === "discarded" && "border-destructive/30 text-destructive",
            )}
          >
            <X className="size-3" />
            Drop
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex items-center justify-center rounded-md border px-2 transition-colors",
                "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              )}
              aria-label="Change category or crop"
            >
              <MoreHorizontal className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {/* The label is Base UI's GroupLabel, which throws outside a Group. */}
              <DropdownMenuGroup>
                <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                  Save as
                </DropdownMenuLabel>
                {KEEP_CATEGORIES.map((option) => (
                  <DropdownMenuItem
                    key={option}
                    className="text-xs"
                    disabled={isPending}
                    // Base UI uses onClick; onSelect is the Radix spelling and
                    // is silently ignored here.
                    onClick={() => recategorise(figure, option)}
                  >
                    {CATEGORY_LABEL[option]}
                    {category === option && <Check className="ml-auto size-3" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-xs" onClick={onCrop}>
                <Crop className="size-3" />
                Crop
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {needsReview && figure.reviewReasons.length > 0 && (
          <p className="text-[10px] leading-snug text-amber-700 dark:text-amber-400/90">
            {figure.reviewReasons[0]}
          </p>
        )}
        {decided && figure.status === "discarded" && (
          <p className="text-[10px] text-muted-foreground">Not exported</p>
        )}
      </div>
    </div>
  )
}
