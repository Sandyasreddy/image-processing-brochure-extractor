"use client"

import { useMemo } from "react"

import { useFigures, type FigureDto } from "@/app/_hooks/use-data"
import { useWorkspace } from "@/app/_stores/workspace"

/**
 * The same filter and sort the grid applies, shared so the focused viewer's
 * Previous/Next walks exactly the order on screen.
 */
export function useVisibleFigures(brochureId: string | null, isWorking = false) {
  const { statusFilter, categoryFilter } = useWorkspace()
  const { data: figures, isLoading } = useFigures(brochureId, isWorking)

  const visible = useMemo(() => {
    let list = figures ?? []
    if (statusFilter !== "all") list = list.filter((figure) => figure.status === statusFilter)
    if (categoryFilter !== "all") {
      list = list.filter((figure) => figure.classification?.category === categoryFilter)
    }
    // Anything needing a human comes first — that is the only part of the grid
    // that is actually work.
    return [...list].sort((a, b) => {
      const rank = (figure: FigureDto) => (figure.status === "needs_review" ? 0 : 1)
      return rank(a) - rank(b) || a.page - b.page || a.index - b.index
    })
  }, [figures, statusFilter, categoryFilter])

  /**
   * The figures the status tabs should count: the category filter applied, the
   * status filter not. The tabs used to count `all`, so with Gallery selected
   * they read "All 134" over a grid of ten — every category counted, one shown.
   */
  const inCategory = useMemo(
    () =>
      categoryFilter === "all"
        ? (figures ?? [])
        : (figures ?? []).filter((figure) => figure.classification?.category === categoryFilter),
    [figures, categoryFilter],
  )

  return { visible, all: figures ?? [], inCategory, isLoading }
}
