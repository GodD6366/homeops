ALTER TABLE "artifacts" ADD COLUMN "version_group_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "artifacts" ADD COLUMN "version_number" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "artifacts" ADD COLUMN "is_latest" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "artifacts" ADD COLUMN "revision_of_id" TEXT;
UPDATE "artifacts" SET "version_group_id" = "id" WHERE "version_group_id" = '';
CREATE INDEX "idx_artifacts_version_group" ON "artifacts"("version_group_id", "version_number");
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_revision_of_id_fkey" FOREIGN KEY ("revision_of_id") REFERENCES "artifacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
