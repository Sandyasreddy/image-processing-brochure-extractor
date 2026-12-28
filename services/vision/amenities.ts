/**
 * Reading a brochure page for the amenities it advertises.
 *
 * A separate prompt from the figure classifier, and deliberately so: that one
 * looks at a crop and answers "what kind of picture is this", this one reads a
 * whole page and answers "what does it say the project has". Sharing a prompt
 * would mean compromising both.
 *
 * The rule the prompt exists to enforce: **report what is written, not what the
 * picture suggests.** Measured on a real page, the model returned "Clubhouse,
 * Pools, Landscaping, Sports Facilities" for a page whose only text was "MASTER
 * LAYOUT PLAN" — it had read those off the site render. Some were even there.
 * But an amenity nobody printed is a guess, and a guess that arrives in the same
 * shape as a fact is worse than no answer, so `printed` separates them and the
 * UI shows inferred ones differently.
 */
import { z } from "zod"

export const AMENITY_CATEGORIES = [
  "clubhouse",
  "sports",
  "pool",
  "wellness",
  "kids",
  "landscape",
  "convenience",
  "safety",
  "sustainability",
  "parking",
  "other",
] as const

export type AmenityCategory = (typeof AMENITY_CATEGORIES)[number]

export const amenityPageSchema = z.object({
  /** A few words on what the page is, purely to make a bad read debuggable. */
  page_is_about: z.string().max(120).optional().default(""),
  amenities: z
    .array(
      z.object({
        /** Exactly as printed, before any normalisation. */
        name: z.string().min(1).max(120),
        category: z.enum(AMENITY_CATEGORIES).optional(),
        /**
         * True only when the words appear on the page. False means the model
         * worked it out from a picture, which is a guess.
         */
        printed: z.boolean().optional().default(true),
      }),
    )
    .default([]),
})

export type AmenityPageRead = z.infer<typeof amenityPageSchema>

export const AMENITIES_PROMPT = `You are reading one page of a real-estate brochure.

List the amenities, facilities and features the project offers, as the page states them.

Rules:
- Transcribe the wording that is printed. Do not tidy it up, expand it or translate it.
- One entry per amenity. If the page prints a list, return every item in it.
- A room label inside a floor plan (BEDROOM, KITCHEN, BALCONY, TOILET, FOYER) is part of an apartment, not a project amenity. Never return those.
- A tower name, a unit number, an area figure, a legal note or a page heading is not an amenity.
- Set "printed": true only when the words actually appear on the page as text.
  If you are naming something because you can see it in a photograph or a plan
  rather than read it, set "printed": false. Be strict about this.
- If the page advertises no amenities, return an empty list. An empty list is a
  correct and useful answer — do not invent entries to fill it.

Categories: ${AMENITY_CATEGORIES.join(", ")}.

Reply with JSON only, no prose and no code fence:
{"page_is_about": "<3-6 words>", "amenities": [{"name": "...", "category": "...", "printed": true}]}`

/**
 * Collapse a printed name to a dedup key.
 *
 * Brochures write the same amenity a dozen ways — "Swimming Pool", "SWIMMING
 * POOL", "Swimming pool.", "Swimming  Pool". All four are one amenity. This is
 * deliberately conservative: it folds case, punctuation and spacing, and does
 * nothing clever with synonyms, because merging "Kids Pool" into "Pool" would
 * silently lose a real distinction and no one would ever see it happen.
 */
export function amenityKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
}

/** Title-case for display, preserving the words the brochure chose. */
export function displayName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, " ").replace(/[.,;:]+$/, "")
  if (cleaned === cleaned.toUpperCase() && cleaned.length > 3) {
    return cleaned
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase())
  }
  return cleaned
}
