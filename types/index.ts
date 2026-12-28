import type { Category, Issue, KeepCategory, Quality } from "@/lib/constants"

export type { Category, Issue, KeepCategory, Quality }

// ─── Result ─────────────────────────────────────────────────────────────────

/**
 * Expected failures are values, not exceptions. Services throw only for
 * "we should never get here" bugs.
 */
export type Ok<T> = { ok: true } & T
export type Err = { ok: false; code: ErrorCode; message: string }
export type Result<T> = Ok<T> | Err

export type ErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "PDF_UNREADABLE"
  | "MODEL_UNAVAILABLE"
  | "VISION_UNREACHABLE"
  | "VISION_BAD_RESPONSE"
  | "IO_ERROR"
  | "CANCELLED"
  | "WRONG_STATE"
  | "VERSION_CONFLICT"
  | "FORBIDDEN"

export const err = (code: ErrorCode, message: string): Err => ({ ok: false, code, message })

// ─── Geometry ───────────────────────────────────────────────────────────────

/**
 * Normalised 0..1 box, [x1, y1, x2, y2], relative to the image it was found in.
 * Boxes cross every module boundary in this form and never in pixels, so a
 * scale bug cannot survive a refactor.
 */
export type NormBox = [number, number, number, number]

/** Absolute pixel box, [x1, y1, x2, y2]. Only ever built at the point of use. */
export type PixelBox = [number, number, number, number]

export interface Detection {
  box: NormBox
  label: string
  confidence: number
}

// ─── Projects ───────────────────────────────────────────────────────────────

/**
 * A project is a namespace: its own PDFs, jobs, batches, and output, isolated
 * from every other project by having its own `dataRoot`. Exactly one project
 * is active at a time — `DATA_ROOT` in `lib/constants.ts` always points at it.
 */
export interface Project {
  id: string
  name: string
  dataRoot: string
  createdAt: string
}

// ─── PDFs ───────────────────────────────────────────────────────────────────

export interface Pdf {
  id: string
  /** Filesystem-safe name derived from the original filename; used in output/. */
  slug: string
  originalName: string
  /** Where it came from, when registered by path rather than uploaded. */
  sourcePath: string | null
  bytes: number
  pageCount: number
  addedAt: string
  /** Most recent job for this PDF, if any. */
  lastJobId: string | null
}

// ─── Jobs ───────────────────────────────────────────────────────────────────

export const JOB_STAGES = [
  "queued",
  "rendering",
  "detecting",
  "cropping",
  "classifying",
  "deciding",
  "done",
  "failed",
  "cancelled",
] as const
export type JobStage = (typeof JOB_STAGES)[number]

export interface JobCounters {
  pagesTotal: number
  pagesRendered: number
  pagesDetected: number
  figuresFound: number
  figuresClassified: number
  approved: number
  needsReview: number
  discarded: number
  failed: number
}

export interface Job {
  id: string
  pdfId: string
  slug: string
  batchId: string | null
  stage: JobStage
  counters: JobCounters
  /** Settings snapshot, so a re-run is reproducible and an old job is explainable. */
  settingsUsed: PipelineSettings
  startedAt: string | null
  finishedAt: string | null
  error: string | null
}

// ─── Figures ────────────────────────────────────────────────────────────────

export type FigureStatus = "pending" | "approved" | "needs_review" | "discarded" | "failed"

export interface Classification {
  category: Category
  /** Probability of the chosen category. See `confidenceSource`. */
  confidence: number
  /**
   * "logprob" is measured from the model's token distribution and is the signal
   * the review threshold is tuned against. "self_reported" means the service
   * returned no logprobs and we fell back to the number the model wrote, which
   * on real data is a near-constant 0.95 and should not be trusted.
   */
  confidenceSource: "logprob" | "self_reported"
  /** Runner-up categories, when the token distribution is available. */
  alternatives: { category: Category; probability: number }[]
  /**
   * Whether recognisable people appear in the image at all. A gallery shot is
   * meant to sell the property, not its occupants, so any person in one is a
   * reason for a human to look rather than an automatic pass.
   */
  peoplePresent: boolean
  quality: Quality
  issue: Issue
  /** Model-reported, in the coordinate space of the reduced-resolution image. */
  cleanBbox: PixelBox | null
  boxes: { label: string; bbox: PixelBox }[]
  /** Raw model text, kept so a parse failure is debuggable after the fact. */
  raw: string
  model: string
  latencyMs: number
}

export interface FigureRecord {
  id: string
  jobId: string
  page: number
  index: number
  /** Where YOLO found it on the page. */
  box: NormBox
  detectionConfidence: number
  /** Full-resolution crop dimensions — the main thing. */
  width: number
  height: number
  status: FigureStatus
  classification: Classification | null
  /** Set when a human overrides the model. */
  override: {
    category: Category | null
    /** Crop applied in the UI, normalised against the full-res figure. */
    crop: NormBox | null
    at: string
  } | null
  /** Populated once the figure lands in output/. */
  outputPath: string | null
  /** Set when this figure was produced by splitting or re-cropping another. */
  parentFigureId: string | null
  /** "review" means a human cut this out of another figure by hand. */
  createdBy: "pipeline" | "review"
  reviewReasons: string[]
  error: string | null
}

// ─── Batches ────────────────────────────────────────────────────────────────

export interface Batch {
  id: string
  jobIds: string[]
  createdAt: string
  finishedAt: string | null
}

// ─── Settings ───────────────────────────────────────────────────────────────

/** The subset of settings snapshotted onto a job for reproducibility. */
export interface PipelineSettings {
  visionUrl: string
  visionFallbackUrl: string
  model: string
  prompt: string
  confidenceThreshold: number
  yoloConf: number
  /** A fixed DPI, or "auto" to match each page's native raster resolution. */
  renderDpi: number | "auto"
  vlmTargetWidth: number
  discardCategories: Category[]
}

export interface Settings extends PipelineSettings {
  detectWorkers: number
  vlmConcurrency: number
  /** Keep the reduced-resolution image the model saw, for review. */
  keepVlmImages: boolean
}

// ─── Progress events (SSE) ──────────────────────────────────────────────────

export type ProgressEvent =
  | { type: "job:stage"; jobId: string; stage: JobStage; counters: JobCounters }
  | { type: "job:counters"; jobId: string; counters: JobCounters }
  | { type: "figure:new"; jobId: string; figure: FigureRecord }
  | { type: "figure:update"; jobId: string; figure: FigureRecord }
  | { type: "batch:done"; batchId: string }
  | { type: "log"; area: LogArea; level: "info" | "warn" | "error"; message: string; at: string }

export type LogArea = "render" | "detect" | "crop" | "vlm" | "decide" | "pool" | "store"
