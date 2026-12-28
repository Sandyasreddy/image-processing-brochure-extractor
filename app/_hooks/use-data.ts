"use client"

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api } from "@/lib/api"
import type { KeepCategory } from "@/lib/constants"
import type { Category, Settings } from "@/types"
import type { FigureDto } from "@/services/store/figures"

export type { FigureDto }

export interface Project {
  id: string
  name: string
  slug: string
  _count?: { brochures: number }
}

export interface Brochure {
  id: string
  sha256: string
  originalName: string
  bytes: number
  pageCount: number
  addedAt: string
  extractedAt: string | null
  state: BrochureState
  processingMs: number
  figureCount: number
  approved: number
  needsReview: number
  discarded: number
  job: JobRow | null
}

export const BROCHURE_STATES = ["unprocessed", "queued", "working", "failed", "done"] as const
export type BrochureState = (typeof BROCHURE_STATES)[number]
export type StateFilter = BrochureState | "all"

export type StateCounts = Record<BrochureState, number>

interface BrochurePage {
  items: Brochure[]
  nextCursor: string | null
  counts: StateCounts
}

export interface ReviewItem extends FigureDto {
  brochureName: string
}

export interface JobRow {
  id: string
  kind: "EXTRACT" | "EXPORT" | "INGEST"
  status: "QUEUED" | "RUNNING" | "CANCEL_REQUESTED" | "DONE" | "FAILED" | "CANCELLED"
  brochureId: string | null
  progress: { done?: number; total?: number; label?: string }
  settings: { originalName?: string } | null
  result: {
    found?: number
    queued?: number
    duplicates?: number
    skipped?: { path: string; reason: string }[]
    archives?: number
  } | null
  error: string | null
  createdAt: string
  /** 1-based place in the queue; null once it is running or finished. */
  position: number | null
  brochure?: { id: string; originalName: string; pageCount: number } | null
}

export interface ExportRow {
  id: string
  status: "REQUESTED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED"
  stage: string | null
  progress: number
  sizeBytes: number | null
  fileCount: number | null
  error: string | null
  createdAt: string
  ahead: number | null
}

/** A job or export still moving is worth re-asking about; a finished one is not. */
const WORKING_JOB = ["QUEUED", "RUNNING", "CANCEL_REQUESTED"]
const WORKING_EXPORT = ["REQUESTED", "RUNNING"]
const POLL_MS = 2000

export const useProjects = () =>
  useQuery({ queryKey: ["projects"], queryFn: () => api.get<Project[]>("/api/projects") })

/**
 * One section of the brochure list, paged from Postgres as you scroll.
 *
 * Only the first page polls. Re-fetching every loaded page every two seconds
 * would put the whole list back on the wire, which is the thing paging exists
 * to avoid.
 */
/**
 * The brochure list, filtered to a state and paged from Postgres as you scroll.
 *
 * Only the first page polls. Re-fetching every loaded page every two seconds
 * would put the whole list back on the wire, which is what paging exists to
 * avoid — but the first page is where anything actively working shows up.
 */
export function useBrochures(projectId: string | null, state: StateFilter) {
  return useInfiniteQuery({
    queryKey: ["brochures", projectId, state],
    enabled: Boolean(projectId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ projectId: projectId ?? "", state })
      if (pageParam) query.set("cursor", pageParam)
      return api.get<BrochurePage>(`/api/brochures?${query}`)
    },
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: (query) => {
      const counts = query.state.data?.pages[0]?.counts
      // Keep refreshing while anything is moving, even if this filter shows none
      // of it — that is how a row leaves "queued" and turns up under "done".
      return counts && (counts.queued > 0 || counts.working > 0) ? POLL_MS : false
    },
  })
}

const EMPTY_COUNTS: StateCounts = {
  unprocessed: 0,
  queued: 0,
  working: 0,
  failed: 0,
  done: 0,
}

export function useBrochureList(projectId: string | null, state: StateFilter) {
  const query = useBrochures(projectId, state)
  return {
    ...query,
    items: query.data?.pages.flatMap((page) => page.items) ?? [],
    counts: query.data?.pages[0]?.counts ?? EMPTY_COUNTS,
  }
}

export const useJobs = (projectId: string | null) =>
  useQuery({
    queryKey: ["jobs", projectId],
    queryFn: () => api.get<JobRow[]>(`/api/jobs?projectId=${projectId}`),
    enabled: Boolean(projectId),
    refetchInterval: (query) =>
      query.state.data?.some((j) => WORKING_JOB.includes(j.status)) ? POLL_MS : false,
  })

/**
 * A brochure's figures.
 *
 * Polls while its extraction is running, so the grid fills in as the worker
 * classifies rather than sitting still until someone refreshes. Stops the
 * moment the job is not working — an idle brochure makes no requests.
 */
export const useFigures = (brochureId: string | null, isWorking = false) =>
  useQuery({
    queryKey: ["figures", brochureId],
    queryFn: () => api.get<FigureDto[]>(`/api/brochures/${brochureId}/figures`),
    enabled: Boolean(brochureId),
    refetchInterval: isWorking ? POLL_MS : false,
  })

export const useExports = (projectId: string | null) =>
  useQuery({
    queryKey: ["exports", projectId],
    queryFn: () => api.get<ExportRow[]>(`/api/exports?projectId=${projectId}`),
    enabled: Boolean(projectId),
    refetchInterval: (query) =>
      query.state.data?.some((e) => WORKING_EXPORT.includes(e.status)) ? 1000 : false,
  })

export type QueueStatus = "NEEDS_REVIEW" | "APPROVED"

export function useReviewQueue(projectId: string | null, status: QueueStatus = "NEEDS_REVIEW") {
  const query = useInfiniteQuery({
    queryKey: ["review", projectId, status],
    enabled: Boolean(projectId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ projectId: projectId ?? "", status })
      if (pageParam) params.set("cursor", pageParam)
      return api.get<{ items: ReviewItem[]; nextCursor: string | null }>(`/api/review?${params}`)
    },
    getNextPageParam: (last) => last.nextCursor,
    // Only the first page refreshes; re-fetching every loaded page would put
    // the whole queue back on the wire.
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
  })
  return { ...query, items: query.data?.pages.flatMap((page) => page.items) ?? [] }
}

export const useReviewCount = (projectId: string | null, status: QueueStatus = "NEEDS_REVIEW") =>
  useQuery({
    queryKey: ["review-count", projectId, status],
    queryFn: () =>
      api.get<{ count: number }>(`/api/review/count?projectId=${projectId}&status=${status}`),
    enabled: Boolean(projectId),
    refetchInterval: 10_000,
  })

export interface ProjectStats {
  kept: number
  review: number
  dropped: number
  failed: number
  total: number
  /** Total compute across the project, excluding time queued. */
  processingMs: number
}

/** Project-wide totals. Must not be summed from a paged list. */
export const useProjectStats = (projectId: string | null) =>
  useQuery({
    queryKey: ["stats", projectId],
    queryFn: () => api.get<ProjectStats>(`/api/stats?projectId=${projectId}`),
    enabled: Boolean(projectId),
    refetchInterval: 5_000,
  })

/** One brochure by id. The list is paged, so it cannot be looked up there. */
export const useBrochure = (brochureId: string | null) =>
  useQuery({
    queryKey: ["brochure", brochureId],
    queryFn: () => api.get<Brochure>(`/api/brochures/${brochureId}`),
    enabled: Boolean(brochureId),
    // Follows its own job, so the header counts and the grid agree.
    refetchInterval: (query) =>
      query.state.data?.job && WORKING_JOB.includes(query.state.data.job.status) ? POLL_MS : false,
  })

export const useSettings = () =>
  useQuery({ queryKey: ["settings"], queryFn: () => api.get<Settings>("/api/settings") })

// ─── Mutations ──────────────────────────────────────────────────────────────

export function useRenameProject() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api.patch<Project>(`/api/projects/${id}`, { name }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects"] }),
  })
}

export function useCreateProject() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => api.post<Project>("/api/projects", { name }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects"] }),
  })
}

export function useUploadBrochures(projectId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (files: File[]) => {
      const form = new FormData()
      form.append("projectId", projectId ?? "")
      for (const file of files) form.append("files", file)
      return api.upload<{ added: Brochure[]; duplicates: string[]; errors: string[] }>(
        "/api/brochures",
        form,
      )
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["brochures"] })
      void qc.invalidateQueries({ queryKey: ["jobs"] })
    },
  })
}

export function useUploadZip(projectId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (file: File) => {
      // The raw file is the body — not multipart. See app/api/brochures/zip.
      const query = new URLSearchParams({
        projectId: projectId ?? "",
        filename: file.name,
      })
      return api.raw<{ jobId: string; bytes: number; originalName: string }>(
        `/api/brochures/zip?${query}`,
        file,
      )
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs"] })
      void qc.invalidateQueries({ queryKey: ["brochures"] })
    },
  })
}

export function useReprocess(projectId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (brochureIds: string[]) =>
      api.post<{ queued: string[]; skipped: string[] }>("/api/jobs", { brochureIds, projectId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["brochures"] })
      void qc.invalidateQueries({ queryKey: ["jobs"] })
    },
  })
}

export function useProcessAll(projectId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (scope: "unprocessed" | "failed" = "unprocessed") =>
      api.post<{ queued: number }>("/api/brochures/process-all", { projectId, scope }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["brochures"] })
      void qc.invalidateQueries({ queryKey: ["jobs"] })
    },
  })
}

export function useReprocessAll(projectId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<{ extract: number; reclassify: number }>("/api/brochures/reprocess-all", {
        projectId,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["brochures"] })
      void qc.invalidateQueries({ queryKey: ["jobs"] })
    },
  })
}

export function useBulkDecide() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      brochureId,
      action,
    }: {
      brochureId: string
      action: "keep_all" | "drop_all" | "drop_unreviewed" | "restore_dropped"
    }) => api.post<{ changed: number }>(`/api/brochures/${brochureId}/bulk`, { action }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["brochures"] })
      void qc.invalidateQueries({ queryKey: ["figures"] })
      void qc.invalidateQueries({ queryKey: ["review"] })
      void qc.invalidateQueries({ queryKey: ["review-count"] })
    },
  })
}

export function useReview() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      figureId,
      ...body
    }: {
      figureId: string
      action: "approve" | "discard" | "recrop" | "crop_new"
      category?: Category
      crop?: [number, number, number, number]
      expectedVersion?: number
    }) => api.patch<{ id: string }>(`/api/figures/${figureId}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["figures"] })
      void qc.invalidateQueries({ queryKey: ["brochures"] })
      void qc.invalidateQueries({ queryKey: ["review"] })
      void qc.invalidateQueries({ queryKey: ["review-count"] })
    },
  })
}

export function useRequestExport(projectId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (filter: { categories?: Category[]; brochureIds?: string[] }) =>
      api.post<ExportRow>("/api/exports", { projectId, ...filter }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["exports"] }),
  })
}

export function useSaveSettings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (patch: Partial<Settings>) => api.put<Settings>("/api/settings", patch),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["settings"] }),
  })
}

// ─── Amenities ──────────────────────────────────────────────────────────────

export interface AmenityRow {
  id: string
  name: string
  raw: string[]
  category: string | null
  pages: number[]
  printed: boolean
  status: string
  version: number
}

export function useAmenities(brochureId: string | null) {
  return useQuery({
    queryKey: ["amenities", brochureId],
    queryFn: () => api.get<AmenityRow[]>(`/api/brochures/${brochureId}/amenities`),
    enabled: Boolean(brochureId),
  })
}

export function useExtractAmenities(brochureId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<{ jobId: string; alreadyQueued: boolean }>(
        `/api/brochures/${brochureId}/amenities`,
        {},
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["amenities", brochureId] })
      void qc.invalidateQueries({ queryKey: ["jobs"] })
    },
  })
}

export function useDecideAmenity(brochureId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      action,
      expectedVersion,
    }: {
      id: string
      action: "approve" | "discard"
      expectedVersion: number
    }) => api.patch<{ ok: true }>(`/api/amenities/${id}`, { action, expectedVersion }),
    // Optimistic: a list of forty rows has to feel immediate or reviewing it
    // is miserable.
    onMutate: async ({ id, action }) => {
      const key = ["amenities", brochureId]
      await qc.cancelQueries({ queryKey: key })
      const before = qc.getQueryData<AmenityRow[]>(key)
      qc.setQueryData<AmenityRow[]>(key, (rows) =>
        rows?.map((row) =>
          row.id === id
            ? { ...row, status: action === "approve" ? "approved" : "discarded", version: row.version + 1 }
            : row,
        ),
      )
      return { before }
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(["amenities", brochureId], ctx.before)
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["amenities", brochureId] }),
  })
}

// ─── Background removal ─────────────────────────────────────────────────────

export function useSuggestBackground(brochureId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (figureId: string) =>
      api.post<{ applied: boolean; reason?: string; method?: string; removed?: number }>(
        `/api/figures/${figureId}/background`,
        {},
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["figures", brochureId] }),
  })
}

export function useDecideBackground(brochureId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      figureId,
      action,
      expectedVersion,
    }: {
      figureId: string
      action: "accept" | "reject"
      expectedVersion: number
    }) =>
      api.patch<{ status: string }>(`/api/figures/${figureId}/background`, {
        action,
        expectedVersion,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["figures", brochureId] })
      void qc.invalidateQueries({ queryKey: ["review"] })
    },
  })
}

// ─── Import from PDF ────────────────────────────────────────────────────────

export function useImportCrops(brochureId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (
      crops: { page: number; box: [number, number, number, number]; category: KeepCategory }[],
    ) =>
      api.post<{ created: number; figureIds: string[] }>(
        `/api/brochures/${brochureId}/import`,
        { crops },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["figures", brochureId] })
      void qc.invalidateQueries({ queryKey: ["brochures"] })
      void qc.invalidateQueries({ queryKey: ["review"] })
    },
  })
}
