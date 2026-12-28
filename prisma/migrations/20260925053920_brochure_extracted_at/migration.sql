-- AlterTable
ALTER TABLE "brochure" ADD COLUMN     "extracted_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "brochure_extracted_at_idx" ON "brochure"("extracted_at");

-- CreateIndex
CREATE INDEX "figure_status_created_at_idx" ON "figure"("status", "created_at");

-- CreateIndex
CREATE INDEX "project_brochure_project_id_added_at_idx" ON "project_brochure"("project_id", "added_at");

-- Backfill from the table that owns this fact, so brochures already extracted
-- land in Done rather than being re-queued by the first Process all.
UPDATE "brochure" b
   SET "extracted_at" = j.finished_at
  FROM (
    SELECT brochure_id, max(finished_at) AS finished_at
      FROM "job"
     WHERE kind = 'EXTRACT' AND status = 'DONE' AND brochure_id IS NOT NULL
     GROUP BY brochure_id
  ) j
 WHERE b.id = j.brochure_id;
