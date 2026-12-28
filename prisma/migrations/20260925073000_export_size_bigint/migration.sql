-- A full-project export of full-resolution PNGs exceeds the 2.1 GB signed-int
-- ceiling. The overflow failed the completion update after the zip was already
-- built, so the work was done and then thrown away.
ALTER TABLE "export" ALTER COLUMN "size_bytes" TYPE bigint;
