-- At most one EXTRACT job may be queued or running for a given brochure.
--
-- This is the "don't process duplicates" rule enforced where it cannot be raced:
-- two requests arriving at the same instant cannot both create a job, because the
-- second INSERT violates this index rather than losing a check-then-act race in
-- application code. Prisma's @@unique cannot express a partial index, so this
-- migration is hand-written.
CREATE UNIQUE INDEX "job_one_active_per_brochure"
  ON "job" ("brochure_id")
  WHERE "status" IN ('QUEUED', 'RUNNING', 'CANCEL_REQUESTED')
    AND "brochure_id" IS NOT NULL
    AND "kind" = 'EXTRACT';

-- The export queue's dedupe: one in-flight export per project per filter shape.
CREATE UNIQUE INDEX "export_one_active_per_filter"
  ON "export" ("project_id", md5("filter"::text))
  WHERE "status" IN ('REQUESTED', 'RUNNING');
