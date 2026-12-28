"use client"

import { cn } from "@/lib/utils"
import type { Category } from "@/types"

/**
 * Three tints, not six.
 *
 * `people`, `logo` and `other` are never written to the output, so giving each
 * its own colour spends attention on things that are already decided. They share
 * one muted grey; the three kept categories get the only colour in the chrome,
 * because those are the distinction the whole screen exists to make.
 */
const TINT: Record<Category, string> = {
  master_plan:
    "bg-sky-500/10 text-sky-700 ring-sky-600/20 dark:bg-sky-400/10 dark:text-sky-300 dark:ring-sky-400/20",
  floor_plan:
    "bg-indigo-500/10 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-400/10 dark:text-indigo-300 dark:ring-indigo-400/20",
  gallery:
    "bg-emerald-500/10 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-400/10 dark:text-emerald-300 dark:ring-emerald-400/20",
  people: "bg-muted text-muted-foreground ring-border",
  logo: "bg-muted text-muted-foreground ring-border",
  other: "bg-muted text-muted-foreground ring-border",
}

export const CATEGORY_LABEL: Record<Category, string> = {
  master_plan: "Master plan",
  floor_plan: "Floor plan",
  gallery: "Gallery",
  people: "People",
  logo: "Logo",
  other: "Other",
}

export function CategoryBadge({
  category,
  className,
}: {
  category: Category
  className?: string
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded px-1.5 py-0.5 text-[11px] leading-none font-medium ring-1 ring-inset",
        TINT[category],
        className,
      )}
    >
      {CATEGORY_LABEL[category]}
    </span>
  )
}

/**
 * Confidence, read from the model's token distribution.
 *
 * Set in mono with tabular figures so a column of these reads as data rather
 * than as text that happens to be numeric. Below the review threshold it is the
 * only thing on the card that carries weight.
 */
export function ConfidenceBadge({
  value,
  source,
  threshold = 0.75,
  className,
}: {
  value: number
  source?: string
  threshold?: number
  className?: string
}) {
  const low = value < threshold
  const measured = source === "logprob"
  return (
    <span
      title={
        measured
          ? "measured from the model's token distribution"
          : "self-reported by the model, and not calibrated"
      }
      className={cn(
        "font-mono text-[11px] tabular-nums",
        low ? "font-medium text-amber-600 dark:text-amber-400" : "text-muted-foreground",
        !measured && "italic opacity-60",
        className,
      )}
    >
      {value.toFixed(2)}
    </span>
  )
}
