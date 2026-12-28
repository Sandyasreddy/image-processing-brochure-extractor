/**
 * Settings are a single row. The job snapshots them at claim time, so changing
 * a threshold never rewrites the history of a run that already happened.
 */
import { z } from "zod"

import { CATEGORIES, CONCURRENCY, RENDER } from "@/lib/constants"
import { prisma } from "@/lib/prisma"
import type { PipelineSettings, Settings } from "@/types"

import { DEFAULT_SETTINGS } from "@/services/settings/defaults"
import { promptHasSizeToken } from "@/services/vision/prompt"

export { DEFAULT_SETTINGS }

const dpi = z.union([
  z.literal("auto"),
  z.number().int().min(RENDER.minDpi).max(RENDER.maxDpi),
])

export const settingsSchema = z.object({
  visionUrl: z.string().url(),
  visionFallbackUrl: z.string().url().or(z.literal("")),
  model: z.string().min(1),
  prompt: z.string().min(1).refine(promptHasSizeToken, {
    message: "prompt must contain the {WIDTH}x{HEIGHT} token so image dimensions can be injected",
  }),
  confidenceThreshold: z.number().min(0).max(1),
  yoloConf: z.number().min(0.01).max(0.95),
  renderDpi: dpi,
  vlmTargetWidth: z.number().int().min(256).max(2048),
  discardCategories: z.array(z.enum(CATEGORIES)),
  detectWorkers: z.number().int().min(1).max(16),
  vlmConcurrency: z.number().int().min(1).max(CONCURRENCY.vlmMax),
  keepVlmImages: z.boolean(),
})

export async function getSettings(): Promise<Settings> {
  const row = await prisma.setting.findUnique({ where: { id: "singleton" } })
  const merged = { ...DEFAULT_SETTINGS, ...((row?.value as Partial<Settings>) ?? {}) }
  const parsed = settingsSchema.safeParse(merged)
  return parsed.success ? parsed.data : DEFAULT_SETTINGS
}

export async function saveSettings(
  patch: Partial<Settings>,
): Promise<{ ok: true; settings: Settings } | { ok: false; message: string }> {
  const current = await getSettings()
  const parsed = settingsSchema.safeParse({ ...current, ...patch })
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "invalid settings" }
  }
  await prisma.setting.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", value: parsed.data as unknown as object },
    update: { value: parsed.data as unknown as object },
  })
  return { ok: true, settings: parsed.data }
}

/** The subset snapshotted onto a job. */
export function toPipelineSettings(settings: Settings): PipelineSettings {
  return {
    visionUrl: settings.visionUrl,
    visionFallbackUrl: settings.visionFallbackUrl,
    model: settings.model,
    prompt: settings.prompt,
    confidenceThreshold: settings.confidenceThreshold,
    yoloConf: settings.yoloConf,
    renderDpi: settings.renderDpi,
    vlmTargetWidth: settings.vlmTargetWidth,
    discardCategories: settings.discardCategories,
  }
}
