/**
 * Amenities for one brochure: read each page, then collapse the readings.
 *
 * The merge is the part worth getting right. A brochure names the same pool on
 * the cover, in a feature list and again under the site plan; three sightings
 * are one amenity that appears on three pages, not three amenities. Dedup is by
 * a normalised key, and every raw spelling is kept so a merge that swallowed two
 * genuinely different things can be spotted afterwards.
 */
import { prisma } from "@/lib/prisma"
import { amenityKey, displayName, type AmenityPageRead } from "@/services/vision/amenities"

export interface MergedAmenity {
  name: string
  category: string | null
  pages: number[]
  raw: string[]
  printed: boolean
}

/**
 * Collapse per-page readings into one list.
 *
 * `printed` is true only if *some* page printed it. One page reading the words
 * outweighs another page guessing from a picture, because the guess adds no
 * doubt to a sighting that was actually read.
 */
export function mergeReadings(
  readings: { page: number; read: AmenityPageRead }[],
): MergedAmenity[] {
  const byKey = new Map<string, MergedAmenity>()

  for (const { page, read } of readings) {
    for (const item of read.amenities) {
      const key = amenityKey(item.name)
      if (!key) continue

      const existing = byKey.get(key)
      if (!existing) {
        byKey.set(key, {
          name: displayName(item.name),
          category: item.category ?? null,
          pages: [page],
          raw: [item.name],
          printed: item.printed !== false,
        })
        continue
      }

      if (!existing.pages.includes(page)) existing.pages.push(page)
      if (!existing.raw.includes(item.name)) existing.raw.push(item.name)
      // First non-null category wins; a later page disagreeing is not worth a
      // tie-break nobody would be able to audit.
      existing.category ??= item.category ?? null
      existing.printed ||= item.printed !== false
    }
  }

  return [...byKey.values()]
    .map((a) => ({ ...a, pages: a.pages.sort((x, y) => x - y) }))
    .sort((a, b) => b.pages.length - a.pages.length || a.name.localeCompare(b.name))
}

/**
 * Write the merged list, without discarding decisions already made.
 *
 * A re-run must not resurrect something a human dropped, so an existing row
 * keeps its status and only gains the new pages and spellings. That is why the
 * unique key is (brochureId, name) — the upsert is the dedup.
 */
export async function saveAmenities(
  brochureId: string,
  merged: MergedAmenity[],
): Promise<{ created: number; updated: number }> {
  let created = 0
  let updated = 0

  for (const a of merged) {
    const key = amenityKey(a.name)
    const existing = await prisma.amenity.findUnique({
      where: { brochureId_name: { brochureId, name: key } },
    })

    if (existing) {
      await prisma.amenity.update({
        where: { id: existing.id },
        data: {
          pages: [...new Set([...existing.pages, ...a.pages])].sort((x, y) => x - y),
          raw: [...new Set([...existing.raw, ...a.raw])],
          category: existing.category ?? a.category,
          printed: existing.printed || a.printed,
        },
      })
      updated++
    } else {
      await prisma.amenity.create({
        data: {
          brochureId,
          name: key,
          raw: a.raw,
          category: a.category,
          pages: a.pages,
          printed: a.printed,
        },
      })
      created++
    }
  }

  return { created, updated }
}

export interface AmenityDto {
  id: string
  name: string
  raw: string[]
  category: string | null
  pages: number[]
  printed: boolean
  status: string
  version: number
}

const toDto = (row: {
  id: string
  name: string
  raw: string[]
  category: string | null
  pages: number[]
  printed: boolean
  status: string
  version: number
}): AmenityDto => ({
  id: row.id,
  // Stored normalised for the unique key; shown the way a person would write it.
  name: displayName(row.raw[0] ?? row.name),
  raw: row.raw,
  category: row.category,
  pages: row.pages,
  printed: row.printed,
  status: row.status.toLowerCase(),
  version: row.version,
})

export async function listAmenities(brochureId: string): Promise<AmenityDto[]> {
  const rows = await prisma.amenity.findMany({
    where: { brochureId },
    orderBy: [{ status: "asc" }, { name: "asc" }],
  })
  return rows.map(toDto)
}

export async function decideAmenity(input: {
  id: string
  action: "approve" | "discard"
  userId: string
  expectedVersion?: number
}): Promise<{ ok: true } | { ok: false; code: "NOT_FOUND" | "CONFLICT" }> {
  const result = await prisma.amenity.updateMany({
    where: {
      id: input.id,
      ...(input.expectedVersion !== undefined ? { version: input.expectedVersion } : {}),
    },
    data: {
      status: input.action === "approve" ? "APPROVED" : "DISCARDED",
      reviewedById: input.userId,
      reviewedAt: new Date(),
      version: { increment: 1 },
    },
  })
  if (result.count > 0) return { ok: true }
  const exists = await prisma.amenity.findUnique({ where: { id: input.id } })
  return { ok: false, code: exists ? "CONFLICT" : "NOT_FOUND" }
}
