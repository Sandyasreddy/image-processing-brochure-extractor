/**
 * Classify one full-resolution crop.
 *
 * The reduced copy goes to the model; the caller keeps the original. Anything
 * the model says about coordinates is in the reduced copy's space, so it is
 * returned alongside the dimensions needed to scale it back up.
 */
import { VISION } from "@/lib/constants"
import type { Classification, PipelineSettings, Result } from "@/types"
import { err } from "@/types"

import { prepareForVision, type PreparedImage } from "@/services/imaging/prepare"
import { generate } from "@/services/vision/client"
import { categoryConfidence } from "@/services/vision/logprobs"
import { parseClassification } from "@/services/vision/parse"
import { buildPrompt } from "@/services/vision/prompt"

export interface ClassifyOutcome {
  classification: Classification
  prepared: PreparedImage
}

export async function classifyImage(
  source: Buffer | string,
  settings: PipelineSettings,
): Promise<Result<ClassifyOutcome>> {
  let prepared: PreparedImage
  try {
    prepared = await prepareForVision(source, settings.vlmTargetWidth || VISION.targetWidth)
  } catch (error) {
    return err("IO_ERROR", `could not prepare image for vision: ${message(error)}`)
  }

  let raw: string
  let latencyMs: number
  let measured: ReturnType<typeof categoryConfidence> = null
  try {
    const result = await generate({
      url: settings.visionUrl,
      fallbackUrl: settings.visionFallbackUrl,
      model: settings.model,
      prompt: buildPrompt(settings.prompt, prepared.width, prepared.height),
      imageBase64: prepared.base64,
    })
    raw = result.response
    latencyMs = result.latencyMs
    measured = categoryConfidence(result.logprobs)
  } catch (error) {
    return err("VISION_UNREACHABLE", message(error))
  }

  const parsed = parseClassification(raw)
  if (!parsed) {
    return err("VISION_BAD_RESPONSE", `could not parse a classification from: ${raw.slice(0, 200)}`)
  }

  return {
    ok: true,
    classification: {
      category: parsed.category,
      confidence: measured ? measured.probability : parsed.confidence,
      confidenceSource: measured ? "logprob" : "self_reported",
      alternatives: measured?.alternatives ?? [],
      quality: parsed.quality,
      issue: parsed.issue,
      peoplePresent: parsed.peoplePresent,
      cleanBbox: parsed.cleanBbox,
      boxes: parsed.boxes,
      raw,
      model: settings.model,
      latencyMs,
    },
    prepared,
  }
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
