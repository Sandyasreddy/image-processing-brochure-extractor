/**
 * Every path, every tunable default, in one file.
 *
 * Rule: nothing outside this file hardcodes a directory name, a file name, a
 * threshold, or a URL. Path *construction* lives in `lib/paths.ts`, which is
 * the only module allowed to join these fragments together.
 */
import os from "node:os"
import path from "node:path"

// ─── Roots ──────────────────────────────────────────────────────────────────

export const PROJECT_ROOT = process.cwd()

/**
 * Local cache for the layout model only. Everything the app produces lives
 * under STORAGE_ROOT (services/storage) and is tracked in Postgres.
 */
export const DATA_ROOT = process.env.DATA_ROOT ?? path.join(PROJECT_ROOT, "data")

// ─── Directory + file names ─────────────────────────────────────────────────

/** Top-level directories under DATA_ROOT. */
export const DIR = {
  models: "models",
  pdfs: "pdfs",
  jobs: "jobs",
  batches: "batches",
  output: "output",
} as const

/** Subdirectories inside a single job folder. */
export const JOB_DIR = {
  /** Full-resolution page renders. THE MAIN THING — never downscaled. */
  pages: "pages",
  /** Full-resolution crops taken from `pages`. Also the main thing. */
  figures: "figures",
  /** The exactly-VISION.targetWidth copies actually sent to the VLM. */
  vlm: "vlm",
} as const

/** Subdirectories inside DATA_ROOT/output. Images and JSON stay separate. */
export const OUTPUT_DIR = {
  images: "images",
  json: "json",
} as const

export const FILE = {
  settings: "settings.json",
  job: "job.json",
  results: "results.json",
  source: "source.pdf",
  outputIndex: "_index.json",
} as const

// ─── Classification vocabulary ──────────────────────────────────────────────

export const CATEGORIES = [
  "master_plan",
  "floor_plan",
  "gallery",
  "people",
  "logo",
  "other",
] as const
export type Category = (typeof CATEGORIES)[number]

/**
 * The only three categories that are actually wanted as output. Everything else
 * is classified so the manifest can explain itself, then dropped.
 */
/**
 * Background removal for master plans.
 *
 * Optional by design: if python or its packages are missing the suggestion is
 * simply never offered, and nothing else in the pipeline notices.
 */
export const BG = {
  /** Override when python lives somewhere else, e.g. a venv on the box. */
  python: process.env.BG_PYTHON ?? "python3",
  /** OpenCV on a large page render is seconds, not minutes; this is headroom. */
  timeoutMs: 120_000,
  /** Only these categories are ever offered a background-removal suggestion. */
  categories: ["master_plan"] as const,
} as const

/**
 * The smallest a figure can be and still be a deliverable, on its short side.
 *
 * Measured on real data: the smallest figure anyone has ever KEPT is 223 px on
 * its short side; dropped logos go down to 90. North-arrow icons are 101x79.
 * At that size the model is shown a 10x upscale of a blurry triangle and cannot
 * classify it — measured, the new prompt still called them floor_plan. No prompt
 * fixes an image with nothing in it, so this is decided on pixels instead.
 */
export const MIN_FIGURE_SHORT_SIDE = 150

/**
 * Whether this deployment runs the pipeline at all.
 *
 * False on a QC-only install: output arrives already made, people check and fix
 * it, nothing is extracted or classified here, and there is no vision model to
 * call. Uploading still stores a PDF — Import from PDF needs one to cut from —
 * but nothing is queued, and the UI stops offering Process / Reprocess /
 * Amenities rather than queueing jobs no worker will ever pick up.
 *
 * NEXT_PUBLIC_ so the browser and the server read the same value; it is inlined
 * at build time, so changing it means a rebuild. Default on, so no existing
 * deployment changes.
 */
export const PROCESSING_ENABLED = process.env.NEXT_PUBLIC_PROCESSING_ENABLED !== "false"

/** The message every refused processing request returns. */
export const PROCESSING_PAUSED_MESSAGE =
  "Processing is paused on this deployment — it is set up for QC only."

export const KEEP_CATEGORIES = ["master_plan", "floor_plan", "gallery"] as const
export type KeepCategory = (typeof KEEP_CATEGORIES)[number]

export const isKeepCategory = (value: string): value is KeepCategory =>
  (KEEP_CATEGORIES as readonly string[]).includes(value)

/**
 * Classified, recorded in the manifest, but NOT copied into output/.
 * Overridable in settings, so keeping logos later needs no code change.
 */
export const DEFAULT_DISCARD_CATEGORIES: Category[] = ["people", "logo", "other"]

export const QUALITIES = ["good", "poor"] as const
export type Quality = (typeof QUALITIES)[number]

export const ISSUES = [
  "none",
  "tiled_repeat",
  "two_distinct_images",
  "cut_off",
  "low_res",
] as const
export type Issue = (typeof ISSUES)[number]

// ─── PDF rendering ──────────────────────────────────────────────────────────

export const PDF_POINTS_PER_INCH = 72

export const RENDER = {
  /**
   * "auto" renders each page at the resolution of the largest raster it
   * actually contains, so a crop is 1:1 with the source pixels instead of an
   * upscale. Measured on a real brochure: pages are natively 150 DPI, so a
   * fixed 300 DPI would have quadrupled disk use for zero added detail.
   */
  defaultDpi: "auto" as number | "auto",
  minDpi: 120,
  maxDpi: 400,
  /** Pages drawn as vectors have no native resolution to match. */
  vectorDpi: 200,
  /** Ceiling on one page render, so a pathological page cannot exhaust memory. */
  maxPixels: 40_000_000,
} as const

// ─── Layout detection (DocLayout-YOLO, ONNX) ────────────────────────────────

export const YOLO = {
  /** Same DocStructBench checkpoint the Python pipeline uses, exported to ONNX. */
  modelUrl:
    "https://huggingface.co/wybxc/DocLayout-YOLO-DocStructBench-onnx/resolve/main/doclayout_yolo_docstructbench_imgsz1024.onnx",
  modelFile: "doclayout_yolo_docstructbench_imgsz1024.onnx",
  modelBytes: 75_324_598,

  /** Long-side target for the letterbox. From the model's own `imgsz` metadata. */
  imgsz: 1024,
  /** Input is padded to a multiple of this. From the model's `stride` metadata. */
  stride: 32,
  /** Ultralytics' standard letterbox pad colour. */
  letterboxFill: 114,
  inputName: "images",

  /** DocStructBench class names that count as an extractable figure. */
  figureClasses: ["figure", "picture", "image"] as string[],

  /**
   * Deliberately below the Python pipeline's 0.25. A spurious crop is cheap —
   * the VLM classifies it as junk and it is discarded — but a lost master plan
   * is not. Measured on 27 real pages: 0.25 recovers 91.5% of the reference
   * figures, 0.20 recovers 94.4% for four extra false positives.
   */
  defaultConf: 0.2,
} as const

// ─── Vision service (qwen2.5-VL over vLLM) ──────────────────────────────────

export const VISION = {
  defaultUrl: "http://10.0.0.1:8000",
  /**
   * Empty on purpose. This was a Tailscale address, but Tailscale is not
   * installed on the box (see deploy/VLLM.md) — so every vision failure paid a
   * full connection timeout to a host that could never answer. `client.ts`
   * skips a blank fallback. Set it again only if there is a second real route.
   */
  fallbackUrl: "",
  /** vLLM's OpenAI-compatible API. */
  chatPath: "/v1/chat/completions",
  modelsPath: "/v1/models",
  /** The name vLLM serves the AWQ checkpoint under (`--served-model-name`). */
  defaultModel: "qwen2.5vl:7b",
  /**
   * Room for the reply JSON with a few `boxes`. The server's context is 4096
   * tokens and the image plus prompt use up to ~2200 of them.
   */
  maxTokens: 512,

  /**
   * EXACT width every image is resized to before being sent. Not a cap.
   * Constant-size requests keep per-request cost predictable, and the logprob
   * confidence threshold was calibrated on images of exactly this size.
   */
  targetWidth: 1000,
  jpegQuality: 85,

  timeoutMs: 90_000,
  retries: 1,
} as const

/** The token the prompt must contain so we can inject the resized dimensions. */
export const PROMPT_SIZE_TOKEN = "{WIDTH}x{HEIGHT}"

// ─── Decision thresholds ────────────────────────────────────────────────────

export const DEFAULT_CONFIDENCE_THRESHOLD = 0.75

// ─── Seam detection (splitting two_distinct_images) ─────────────────────────

/**
 * Ported from the verified `find_gaps` heuristic. These numbers were tuned on
 * real brochure data — smaller minGapWidth picks up false seams from a floor
 * plan's own internal whitespace.
 */
export const SEAM = {
  minGapWidth: 40,
  varianceThreshFrac: 0.08,
  minRegionSize: 20,
} as const

// ─── Concurrency ────────────────────────────────────────────────────────────

export const CONCURRENCY = {
  /** render + detect + crop is CPU-bound and parallelises across pages. */
  detectWorkers: Math.max(1, Math.min(4, os.cpus().length - 1)),
  /**
   * vLLM batches concurrent requests together on the GPU in a single pass, so
   * sending them one at a time leaves most of the throughput on the table.
   * Measured on the office box: 0.55 s per figure serially, 0.37 s each with 24
   * in flight. This was 1 under Ollama, which genuinely could only queue.
   *
   * The server runs --max-num-seqs 16; 8 keeps headroom for the Settings page
   * to be raised without reconfiguring vLLM.
   */
  vlm: 8,
  vlmMax: 16,
} as const

// ─── Misc ───────────────────────────────────────────────────────────────────

/** Figures smaller than this in either axis are dropped before classification. */
export const MIN_FIGURE_PX = 64

/**
 * Figures more extreme than this aspect ratio (long side / short side) are
 * dropped before classification. A sliver detection resized to VISION.targetWidth
 * would otherwise balloon its other axis to tens of thousands of pixels —
 * exactly the "unresized image reached it" OOM the vision service reports,
 * even though the crop was never anything but a stray rule or border.
 */
export const MAX_FIGURE_ASPECT_RATIO = 8

/**
 * Budgets for an uploaded archive.
 *
 * A zip is attacker-controlled input even when a colleague sends it. Every one
 * of these has a specific failure in mind, and `maxTotalUncompressed` and
 * `maxRatio` are checked from the central directory BEFORE anything is
 * extracted — which is the whole reason the reader is yauzl.
 */
export const ZIP = {
  /** The upload itself, enforced by a byte meter while streaming to disk. */
  maxBytes: 2 * 1024 ** 3,
  /** A directory of millions of tiny entries is its own denial of service. */
  maxEntries: 5_000,
  /** Sum of every entry's uncompressed size. */
  maxTotalUncompressed: 2 * 1024 ** 3,
  /** Per entry. The classic bomb is one small entry that expands forever. */
  maxRatio: 100,
  /** Nested archives have to stop somewhere. */
  maxDepth: 3,
} as const
