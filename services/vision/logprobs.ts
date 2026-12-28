/**
 * A calibrated confidence for the chosen category.
 *
 * Asking the model to report its own confidence does not work: on real crops it
 * returns a constant 0.95 regardless of how ambiguous the image is, which makes
 * a confidence threshold inert. The token logprobs are the real signal — the
 * service returns them, and the category value happens to be emitted as a
 * single discriminative token, so its probability is directly readable.
 *
 * Token stream for a reply, with the category token marked:
 *   "{\n" " " " \"" "category" "\":" " \"" "logo" "\",\n" ...
 *                                           ^^^^^^
 */
import { CATEGORIES } from "@/lib/constants"
import type { Category } from "@/types"

export interface TokenLogprob {
  token: string
  logprob: number
  top_logprobs?: { token: string; logprob: number }[]
}

export interface CategoryConfidence {
  probability: number
  alternatives: { category: Category; probability: number }[]
}

/** The text immediately preceding the category value, once tokens are joined. */
const CATEGORY_PREFIX = /"category"\s*:\s*"$/

/** Match a token against the category it would begin (`master` -> master_plan). */
function categoryFor(token: string): Category | null {
  const cleaned = token.replace(/["\s,{}[\]:]/g, "")
  if (!cleaned) return null
  return (
    CATEGORIES.find((category) => category === cleaned) ??
    CATEGORIES.find((category) => category.startsWith(cleaned)) ??
    null
  )
}

export function categoryConfidence(tokens: TokenLogprob[] | undefined): CategoryConfidence | null {
  if (!tokens?.length) return null

  let accumulated = ""
  for (const token of tokens) {
    if (CATEGORY_PREFIX.test(accumulated)) {
      const probability = Math.exp(token.logprob)
      const alternatives: { category: Category; probability: number }[] = []
      for (const option of token.top_logprobs ?? []) {
        const category = categoryFor(option.token)
        if (!category) continue
        if (alternatives.some((entry) => entry.category === category)) continue
        alternatives.push({ category, probability: Math.exp(option.logprob) })
      }
      alternatives.sort((a, b) => b.probability - a.probability)
      return { probability, alternatives }
    }
    accumulated += token.token
    // The reply is short; stop once we are clearly past the category field.
    if (accumulated.length > 400) break
  }
  return null
}
