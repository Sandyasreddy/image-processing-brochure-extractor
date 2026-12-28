/**
 * Default settings, with no database import — the seed script and the worker
 * both need these before any row exists.
 */
import {
  CONCURRENCY,
  DEFAULT_CONFIDENCE_THRESHOLD,
  DEFAULT_DISCARD_CATEGORIES,
  RENDER,
  VISION,
  YOLO,
} from "@/lib/constants"
import type { Settings } from "@/types"

import { DEFAULT_PROMPT } from "@/services/vision/prompt"

export const DEFAULT_SETTINGS: Settings = {
  visionUrl: process.env.VISION_URL ?? VISION.defaultUrl,
  visionFallbackUrl: process.env.VISION_FALLBACK_URL ?? VISION.fallbackUrl,
  model: process.env.VISION_MODEL ?? VISION.defaultModel,
  prompt: DEFAULT_PROMPT,
  confidenceThreshold: DEFAULT_CONFIDENCE_THRESHOLD,
  yoloConf: YOLO.defaultConf,
  renderDpi: RENDER.defaultDpi,
  vlmTargetWidth: VISION.targetWidth,
  discardCategories: DEFAULT_DISCARD_CATEGORIES,
  detectWorkers: CONCURRENCY.detectWorkers,
  vlmConcurrency: CONCURRENCY.vlm,
  keepVlmImages: true,
}
