/**
 * The only module that talks to the vision service.
 *
 * The LAN address and the Tailscale address are the same machine, so a
 * connection failure on one is worth retrying on the other rather than failing
 * the job. Whichever answered last is remembered for the rest of the process so
 * a whole batch does not pay the failed-connection timeout on every image.
 */
import { VISION } from "@/lib/constants"
import type { TokenLogprob } from "@/services/vision/logprobs"

let preferred: string | null = null

export interface GenerateRequest {
  url: string
  fallbackUrl?: string
  model: string
  prompt: string
  imageBase64: string
  timeoutMs?: number
}

export interface GenerateResult {
  response: string
  /** Per-token logprobs, when the service supports them. The real confidence
   *  signal — the model's self-reported number is a constant. */
  logprobs?: TokenLogprob[]
  url: string
  latencyMs: number
}

async function postOnce(
  base: string,
  body: unknown,
  timeoutMs: number,
): Promise<{ response: string; logprobs?: TokenLogprob[] }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${base.replace(/\/+$/, "")}${VISION.chatPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      // vLLM preallocates its memory, so an oversized image is refused up
      // front as too many tokens rather than OOMing the server.
      if (detail.includes("maximum context length") || detail.includes("out of memory")) {
        throw new Error(
          `vision service refused an oversized request (HTTP ${res.status}) — an unresized image reached it`,
        )
      }
      throw new Error(`vision service HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`)
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string }; logprobs?: { content?: TokenLogprob[] } | null }[]
    }
    const choice = data.choices?.[0]
    const response = choice?.message?.content
    if (typeof response !== "string") throw new Error("vision service returned no message content")
    return { response, logprobs: choice?.logprobs?.content ?? undefined }
  } finally {
    clearTimeout(timer)
  }
}

export async function generate({
  url,
  fallbackUrl,
  model,
  prompt,
  imageBase64,
  timeoutMs = VISION.timeoutMs,
}: GenerateRequest): Promise<GenerateResult> {
  // OpenAI chat-completions shape, as served by vLLM. The image goes first so
  // the prompt reads as instructions about it.
  const body = {
    model,
    messages: [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
          { type: "text", text: prompt },
        ],
      },
    ],
    // Deterministic classification: the same crop must not drift between runs.
    temperature: 0,
    max_tokens: VISION.maxTokens,
    // What makes a real confidence threshold possible — see logprobs.ts.
    logprobs: true,
    top_logprobs: 8,
  }

  // Try the endpoint that worked last first, then the configured order.
  const candidates = [...new Set([preferred, url, fallbackUrl].filter(Boolean) as string[])]
  let lastError: unknown

  for (const candidate of candidates) {
    const started = Date.now()
    try {
      const result = await postOnce(candidate, body, timeoutMs)
      preferred = candidate
      return { ...result, url: candidate, latencyMs: Date.now() - started }
    } catch (error) {
      lastError = error
      // A timeout or an HTTP error is the service's answer, not a bad route —
      // only a genuine connection failure is worth trying the other address for.
      const message = error instanceof Error ? error.message : String(error)
      const isUnreachable =
        message.includes("fetch failed") ||
        message.includes("ECONNREFUSED") ||
        message.includes("EHOSTUNREACH") ||
        message.includes("ETIMEDOUT")
      if (!isUnreachable) throw error
      if (preferred === candidate) preferred = null
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("vision service unreachable on every configured address")
}

/** Probe an endpoint and list its models. Powers the Settings "test" button. */
export async function probe(
  base: string,
  timeoutMs = 8000,
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${base.replace(/\/+$/, "")}${VISION.modelsPath}`, {
      signal: controller.signal,
    })
    if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}` }
    const data = (await res.json()) as { data?: { id?: string }[] }
    return {
      ok: true,
      models: (data.data ?? []).map((m) => m.id ?? "").filter(Boolean),
    }
  } catch (error) {
    return { ok: false, models: [], error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
  }
}
