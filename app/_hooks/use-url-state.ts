"use client"

import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef } from "react"

import { useWorkspace, type CategoryFilter, type StatusFilter } from "@/app/_stores/workspace"
import { CATEGORIES } from "@/lib/constants"

const STATUSES: StatusFilter[] = [
  "all",
  "pending",
  "approved",
  "needs_review",
  "discarded",
  "failed",
]
const LIST_STATES = ["all", "unprocessed", "queued", "working", "failed", "done"] as const

/** Only accept a value the store actually understands. */
function pick<T extends string>(raw: string | null, allowed: readonly T[]): T | null {
  return raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : null
}

/**
 * Keep what you are looking at in the address bar: project, brochure, which
 * list filter, and which status/category the grid is showing.
 *
 * Reading happens once. After that the URL is written from the store rather
 * than read back, so a round trip cannot fight the user — and `replace` rather
 * than `push`, because changing a filter is not a navigation you want to walk
 * back through twenty times.
 */
export function useUrlState() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const hydrated = useRef(false)

  useEffect(() => {
    if (hydrated.current) return
    hydrated.current = true
    useWorkspace.getState().hydrate({
      projectId: params.get("project"),
      selectedBrochureId: params.get("pdf"),
      brochureState: pick(params.get("list"), LIST_STATES),
      statusFilter: pick(params.get("status"), STATUSES),
      categoryFilter: pick(params.get("category"), ["all", ...CATEGORIES] as CategoryFilter[]),
    })
    // Once, on mount. Later changes flow the other way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const projectId = useWorkspace((s) => s.projectId)
  const selectedBrochureId = useWorkspace((s) => s.selectedBrochureId)
  const brochureState = useWorkspace((s) => s.brochureState)
  const statusFilter = useWorkspace((s) => s.statusFilter)
  const categoryFilter = useWorkspace((s) => s.categoryFilter)

  useEffect(() => {
    if (!hydrated.current) return
    const next = new URLSearchParams()
    if (projectId) next.set("project", projectId)
    if (selectedBrochureId) next.set("pdf", selectedBrochureId)
    if (brochureState !== "all") next.set("list", brochureState)
    if (statusFilter !== "all") next.set("status", statusFilter)
    if (categoryFilter !== "all") next.set("category", categoryFilter)

    const query = next.toString()
    const current = params.toString()
    if (query === current) return
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }, [
    projectId,
    selectedBrochureId,
    brochureState,
    statusFilter,
    categoryFilter,
    params,
    pathname,
    router,
  ])
}
