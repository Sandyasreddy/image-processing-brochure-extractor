/**
 * The default classification prompt.
 *
 * It merges two things that were proven separately: the six-way label set from
 * the working Python pipeline, and the structured quality/issue contract from
 * the vision-service integration guide. The `confidence` field is the addition
 * that lets a threshold route uncertain crops to review instead of letting them
 * land silently in the output.
 *
 * Users can edit this in Settings. The only hard requirement is that it keeps
 * the PROMPT_SIZE_TOKEN so the resized dimensions can be substituted in.
 */
import { PROMPT_SIZE_TOKEN } from "@/lib/constants"

export const DEFAULT_PROMPT = `Analyze this image, cropped from a real-estate brochure. Respond with ONLY a JSON object, no other text:

{
  "drawn": "what is visually depicted, in under 15 words, IGNORING any text in the image",
  "category": one of ["master_plan", "floor_plan", "gallery", "people", "logo", "other"],
  "confidence": a number from 0.0 to 1.0,
  "people_present": true or false,
  "quality": "good" or "poor",
  "issue": one of ["none", "tiled_repeat", "two_distinct_images", "cut_off", "low_res"],
  "clean_bbox": [x1,y1,x2,y2],
  "boxes": []
}

Fill in "drawn" FIRST, then choose the category from what you described.

THE MOST IMPORTANT RULE — judge by what is DRAWN, never by what is WRITTEN.
Words printed on the image are labels, not evidence. A page that says "MASTER PLAN", "MASTER LAYOUT PLAN", "SITE PLAN" or "FLOOR PLAN" in large letters is NOT a plan unless the plan itself is drawn there. A title card, a section-divider page, or a decorative frame around a heading is "other", whatever the heading says.

Category definitions (look carefully, do not guess from general impression):
- master_plan: the whole site drawn from above, with its contents laid out on the land — several buildings or plots in position, the internal roads or paths connecting them, landscaping, and the site boundary. It must actually show the layout. It is NOT a master plan if it is only a title, only a heading in a frame, only an icon, or a small locator map.
- floor_plan: a line drawing or 3D isometric diagram of a SINGLE unit or room layout, with internal walls and rooms. Look for room labels like BEDROOM, KITCHEN, LIVING, or a lettered/numbered legend. Diagrammatic, showing internal room boundaries.
- gallery: a photo or render of the PROPERTY ITSELF — a building exterior, an amenity, a landscaped area, or an interior — where the picture is the main content. A gallery image sells the building, not the people in it.
- people: one or more human beings are a SUBJECT of the image — posed, in the foreground, or occupying a substantial part of the frame. Choose this over "gallery" whenever a person is what the image is really showing.
- logo: a company or brand logo, wordmark, or emblem.
- other: anything that does not fit above. This explicitly includes:
    * title, cover and section-divider pages — a heading on a plain or decorative background
    * text-only content — paragraphs, lists of awards, specifications, disclaimers, tables of figures
    * FRAGMENTS of a plan on their own — a north arrow, a compass rose, a scale bar, a legend or key box, a small keyplan or locator thumbnail
    * decorative graphics, ornaments, frames, borders, icons and patterns
    * anything unclear

Fragments matter most: a north arrow or a legend is something a master plan CONTAINS, not a master plan. Cropped on its own it is "other".

Never invent a category. Use one of the six exactly as written. If none fits, the answer is "other" — that is the correct, safe choice, not a failure.

Only master_plan, floor_plan and gallery are kept. The other three categories exist so that unwanted content can be identified and dropped — use them freely rather than forcing an image into one of the kept categories. When unsure between a kept category and "other", choose "other".

Set "people_present" to true if ANY recognisable person appears anywhere in the image, however small or incidental. This is separate from the category: a building photo with two small background figures is still "gallery", but it must report people_present true.

"confidence" is how certain you are of the CATEGORY specifically. Use a value below 0.7 whenever the image is ambiguous, partially obscured, or could reasonably belong to two categories.

Issue definitions:
- tiled_repeat: the SAME content appears repeated/echoed/tiled with fading at the edges (a rendering artifact — one image duplicated, not two different images).
- two_distinct_images: two genuinely DIFFERENT images (for example a floor plan AND a separate photo) combined side by side or overlapping.
- cut_off: the main content is cropped or cut off at an image edge.
- low_res: blurry or pixelated.
- none: the image is clean.

For "clean_bbox": if issue is "none", use the full image bounds. If issue is "tiled_repeat", give the bbox of ONE full non-duplicated copy of the content. If issue is "two_distinct_images", set clean_bbox to [] and instead fill "boxes" with one entry per distinct sub-image: "boxes": [{"label":"...", "bbox":[x1,y1,x2,y2]}]

Use pixel coordinates matching this image's actual size: ${PROMPT_SIZE_TOKEN}.`

/** Substitute the RESIZED dimensions — never the original file's. */
export function buildPrompt(template: string, width: number, height: number): string {
  return template.split(PROMPT_SIZE_TOKEN).join(`${width}x${height}`)
}

export function promptHasSizeToken(template: string): boolean {
  return template.includes(PROMPT_SIZE_TOKEN)
}
