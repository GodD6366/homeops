ALTER TABLE "artifacts" ADD COLUMN "thumbnail_key" TEXT;
ALTER TABLE "artifacts" ADD COLUMN "thumbnail_url" TEXT;
ALTER TABLE "artifacts" ADD COLUMN "thumbnail_status" TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE "artifacts" ADD COLUMN "thumbnail_error" TEXT;

CREATE UNIQUE INDEX "artifacts_thumbnail_key_key" ON "artifacts"("thumbnail_key");
CREATE INDEX "idx_artifacts_thumbnail_status" ON "artifacts"("thumbnail_status");

CREATE TABLE "artifact_thumbnail_jobs" (
  "id" TEXT NOT NULL,
  "artifact_id" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" BIGINT NOT NULL,
  "locked_at" BIGINT,
  "locked_by" TEXT,
  "last_error" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  CONSTRAINT "artifact_thumbnail_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "artifact_thumbnail_jobs_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "artifact_thumbnail_jobs_artifact_id_key" ON "artifact_thumbnail_jobs"("artifact_id");
CREATE INDEX "idx_artifact_thumbnail_jobs_status_available" ON "artifact_thumbnail_jobs"("status", "available_at");
