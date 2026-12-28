"use client"

import { create } from "zustand"
import { persist } from "zustand/middleware"

import type { Category } from "@/types"

export type CategoryFilter = Category | "all"
export type StatusFilter = "all" | "pending" | "approved" | "needs_review" | "discarded" | "failed"

interface WorkspaceState {
  projectId: string | null
  /** Which brochure state the left list is showing. */
  brochureState: "all" | "unprocessed" | "queued" | "working" | "failed" | "done"
  selectedBrochureId: string | null
  selectedFigureId: string | null
  statusFilter: StatusFilter
  categoryFilter: CategoryFilter
  /**
   * The ids the left list is showing, in the order it shows them. Published by
   * the list so "next brochure" means the next one on screen — following the
   * review-first sort rather than some second notion of order that could drift
   * away from what you are looking at.
   */
  orderedBrochureIds: string[]
  selectProject: (id: string | null) => void
  setBrochureState: (value: WorkspaceState["brochureState"]) => void
  selectBrochure: (id: string | null) => void
  setOrderedBrochureIds: (ids: string[]) => void
  /** Advance to the next brochure in list order. No-op on the last one. */
  selectNextBrochure: () => void
  selectFigure: (id: string | null) => void
  setStatusFilter: (value: StatusFilter) => void
  setCategoryFilter: (value: CategoryFilter) => void
  /**
   * Apply state restored from the address bar. Null means "the URL said
   * nothing about this", so what is already in the store wins.
   */
  hydrate: (from: {
    projectId: string | null
    selectedBrochureId: string | null
    brochureState: WorkspaceState["brochureState"] | null
    statusFilter: StatusFilter | null
    categoryFilter: CategoryFilter | null
  }) => void
  /**
   * The brochure whose status filter came from the URL. The work area seeds its
   * "already defaulted" marker with this, so restoring a link to the Kept tab
   * is not immediately overwritten by the open-on-review default.
   */
  restoredStatusFor: string | null
}

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set) => ({
      projectId: null,
      brochureState: "all",
      selectedBrochureId: null,
      selectedFigureId: null,
      statusFilter: "all",
      categoryFilter: "all",
      orderedBrochureIds: [],
      restoredStatusFor: null,
      // Switching project invalidates both narrower selections.
      selectProject: (projectId) =>
        set({ projectId, selectedBrochureId: null, selectedFigureId: null }),
      setBrochureState: (brochureState) => set({ brochureState }),
      selectBrochure: (selectedBrochureId) => set({ selectedBrochureId, selectedFigureId: null }),
      selectFigure: (selectedFigureId) => set({ selectedFigureId }),
      setOrderedBrochureIds: (orderedBrochureIds) =>
        set((state) =>
          // Reference-stable when nothing moved, so publishing on every list
          // render does not re-render every subscriber.
          state.orderedBrochureIds.length === orderedBrochureIds.length &&
          state.orderedBrochureIds.every((id, at) => id === orderedBrochureIds[at])
            ? state
            : { orderedBrochureIds },
        ),
      selectNextBrochure: () =>
        set((state) => {
          const at = state.orderedBrochureIds.indexOf(state.selectedBrochureId ?? "")
          const next = state.orderedBrochureIds[at + 1]
          return next ? { selectedBrochureId: next, selectedFigureId: null } : state
        }),
      setStatusFilter: (statusFilter) => set({ statusFilter }),
      setCategoryFilter: (categoryFilter) => set({ categoryFilter }),
      hydrate: (from) =>
        set((state) => ({
          projectId: from.projectId ?? state.projectId,
          selectedBrochureId: from.selectedBrochureId ?? state.selectedBrochureId,
          brochureState: from.brochureState ?? state.brochureState,
          statusFilter: from.statusFilter ?? state.statusFilter,
          categoryFilter: from.categoryFilter ?? state.categoryFilter,
          restoredStatusFor: from.statusFilter ? from.selectedBrochureId : null,
        })),
    }),
    {
      name: "brochure-workspace",
      // Only the project is worth remembering across reloads; a stale figure id
      // would reopen a dialog nobody asked for.
      partialize: (state) => ({ projectId: state.projectId }),
    },
  ),
)
