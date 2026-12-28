-- Amenities read from brochure pages, and background-removal suggestions on
-- master-plan figures. Both are review surfaces: nothing here replaces anything
-- automatically.

ALTER TYPE "job_kind" ADD VALUE IF NOT EXISTS 'AMENITIES';

CREATE TYPE "bg_status" AS ENUM ('NONE', 'SUGGESTED', 'ACCEPTED', 'REJECTED');
CREATE TYPE "amenity_status" AS ENUM ('PENDING', 'APPROVED', 'DISCARDED');

ALTER TABLE "figure"
  ADD COLUMN "bg_storage_key" TEXT,
  ADD COLUMN "bg_meta" JSONB,
  ADD COLUMN "bg_status" "bg_status" NOT NULL DEFAULT 'NONE';

CREATE TABLE "amenity" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "brochure_id"    UUID NOT NULL,
  "name"           TEXT NOT NULL,
  "raw"            TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "category"       TEXT,
  "pages"          INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "printed"        BOOLEAN NOT NULL DEFAULT true,
  "status"         "amenity_status" NOT NULL DEFAULT 'PENDING',
  "reviewed_by_id" TEXT,
  "reviewed_at"    TIMESTAMP(3),
  "version"        INTEGER NOT NULL DEFAULT 1,
  "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "amenity_pkey" PRIMARY KEY ("id")
);

-- The dedup key. A second sighting of the same amenity updates this row and
-- appends its page, rather than inserting a duplicate.
CREATE UNIQUE INDEX "amenity_brochure_id_name_key" ON "amenity" ("brochure_id", "name");
CREATE INDEX "amenity_brochure_id_status_idx" ON "amenity" ("brochure_id", "status");

ALTER TABLE "amenity" ADD CONSTRAINT "amenity_brochure_id_fkey"
  FOREIGN KEY ("brochure_id") REFERENCES "brochure"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "amenity" ADD CONSTRAINT "amenity_reviewed_by_id_fkey"
  FOREIGN KEY ("reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
