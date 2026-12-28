"use client"

import { useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { toast } from "sonner"

import type { FigureDto } from "@/app/_hooks/use-data"
import { useReview } from "@/app/_hooks/use-data"
import { CATEGORY_LABEL } from "@/app/_components/category-badge"
import type { Category } from "@/types"

/**
 * Deciding a figure from the grid.
 *
 * Two things this adds over calling the mutation directly:
 *
 *  - The card changes immediately. Waiting ~200ms for a round trip before the
 *    tile responds makes clearing sixty figures feel like wading.
 *  - Drop is undoable. It is one click away from removing something from the
 *    export, and "find it again under the Discarded filter" is not a recovery
 *    path anyone will use.
 */
export function useFigureDecision(brochureId: string | null) {
  const queryClient = useQueryClient()
  const review = useReview()
  const key = ["figures", brochureId]

  /**
   * The same figure can be on screen from two different caches: the brochure's
   * grid (`["figures", id]`, a flat list) and the project-wide review queue
   * (`["review", projectId]`, paged InfiniteData). Patch whichever holds it, or
   * the card the user just clicked sits there unchanged until a refetch.
   */
  const patchCache = useCallback(
    (figureId: string, patch: Partial<FigureDto>) => {
      queryClient.setQueryData<FigureDto[]>(key, (current) =>
        current?.map((figure) => (figure.id === figureId ? { ...figure, ...patch } : figure)),
      )

      queryClient.setQueriesData<{ pages: { items: FigureDto[]; nextCursor: string | null }[] }>(
        { queryKey: ["review"] },
        (current) =>
          current && {
            ...current,
            pages: current.pages.map((page) => ({
              ...page,
              items: page.items.map((figure) =>
                figure.id === figureId ? { ...figure, ...patch } : figure,
              ),
            })),
          },
      )
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, brochureId],
  )

  /**
   * A decided figure is no longer flagged, so it leaves the review queue. Doing
   * it here rather than waiting for the refetch is what makes clearing a long
   * queue feel like progress instead of a list that never shrinks.
   */
  /**
   * A figure leaves a project-wide queue when it stops matching that queue.
   *
   * Which is not the same as "after any decision": the review queue holds what
   * is undecided, so deciding always removes it, but the curated queue holds
   * what is approved, so approving something there must leave it in place. The
   * queue's status is the third segment of its key.
   */
  const dropFromQueues = useCallback(
    (figureId: string, nextStatus: "approved" | "discarded") => {
      for (const query of queryClient.getQueryCache().findAll({ queryKey: ["review"] })) {
        const queueStatus = query.queryKey[2]
        if (queueStatus === "APPROVED" && nextStatus === "approved") continue

        queryClient.setQueryData<{ pages: { items: FigureDto[]; nextCursor: string | null }[] }>(
          query.queryKey,
          (current) =>
            current && {
              ...current,
              pages: current.pages.map((page) => ({
                ...page,
                items: page.items.filter((figure) => figure.id !== figureId),
              })),
            },
        )
      }
    },
    [queryClient],
  )

  const decide = useCallback(
    async (
      figure: FigureDto,
      action: "approve" | "discard",
      category?: Category,
    ) => {
      const chosen = category ?? figure.classification?.category
      const before: Partial<FigureDto> = {
        status: figure.status,
        classification: figure.classification,
      }

      patchCache(figure.id, {
        status: action === "approve" ? "approved" : "discarded",
        ...(chosen && figure.classification
          ? { classification: { ...figure.classification, category: chosen } }
          : {}),
      })

      try {
        await review.mutateAsync({
          figureId: figure.id,
          action,
          category: chosen,
          expectedVersion: figure.version,
        })
      } catch {
        // Put it back exactly as it was — including its category, not a default.
        patchCache(figure.id, before)
        return
      }

      dropFromQueues(figure.id, action === "approve" ? "approved" : "discarded")

      if (action === "discard") {
        toast("Dropped", {
          description: `Page ${figure.page} · figure ${figure.index}`,
          action: {
            label: "Undo",
            onClick: () => {
              void review
                .mutateAsync({
                  figureId: figure.id,
                  action: "approve",
                  category: chosen,
                  // The row moved on when we dropped it.
                  expectedVersion: figure.version + 1,
                })
                .catch(() => toast.error("Could not undo — reload and try again"))
            },
          },
        })
      }
    },
    [patchCache, dropFromQueues, review],
  )

  const recategorise = useCallback(
    (figure: FigureDto, category: Category) => {
      const label = CATEGORY_LABEL[category]
      void decide(figure, "approve", category).then(() => toast.success(`Kept as ${label.toLowerCase()}`))
    },
    [decide],
  )

  return { decide, recategorise, isPending: review.isPending }
}
