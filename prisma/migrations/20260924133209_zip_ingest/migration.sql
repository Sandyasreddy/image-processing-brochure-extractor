-- AlterEnum
ALTER TYPE "job_kind" ADD VALUE 'INGEST';

-- AlterTable
ALTER TABLE "job" ADD COLUMN     "result" JSONB;

-- AlterTable
ALTER TABLE "project_brochure" ADD COLUMN     "source_path" TEXT,
ADD COLUMN     "source_zip" TEXT;
