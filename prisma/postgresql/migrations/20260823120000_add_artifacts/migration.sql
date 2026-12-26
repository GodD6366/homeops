ALTER TABLE "ai_config" ADD COLUMN "embedding_model" TEXT NOT NULL DEFAULT 'qwen3-embedding:0.6b';

CREATE TABLE "artifact_batches" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "summary" TEXT,
    "source_type" TEXT NOT NULL,
    "agent_id" TEXT,
    "session_id" TEXT,
    "external_ref" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "metadata" JSONB NOT NULL,
    "produced_at" BIGINT NOT NULL,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "artifact_batches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "artifact_categories" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "artifact_categories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "artifacts" (
    "id" TEXT NOT NULL,
    "batch_id" TEXT,
    "category_id" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "kind" TEXT NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "agent_id" TEXT,
    "session_id" TEXT,
    "external_ref" TEXT,
    "file_name" TEXT,
    "mime_type" TEXT NOT NULL,
    "object_key" TEXT,
    "public_url" TEXT,
    "source_url" TEXT,
    "size_bytes" BIGINT,
    "checksum" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending_upload',
    "index_status" TEXT NOT NULL DEFAULT 'not_queued',
    "index_error" TEXT,
    "indexed_at" BIGINT,
    "produced_at" BIGINT NOT NULL,
    "metadata" JSONB NOT NULL,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "artifacts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "artifact_tags" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,
    CONSTRAINT "artifact_tags_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "artifact_tag_links" (
    "artifact_id" TEXT NOT NULL,
    "tag_id" TEXT NOT NULL,
    "assigned_at" BIGINT NOT NULL,
    CONSTRAINT "artifact_tag_links_pkey" PRIMARY KEY ("artifact_id", "tag_id")
);

CREATE TABLE "artifact_chunks" (
    "id" TEXT NOT NULL,
    "artifact_id" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" JSONB,
    "embedding_model" TEXT,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "artifact_chunks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "artifact_index_jobs" (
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
    CONSTRAINT "artifact_index_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_artifact_batches_source_time" ON "artifact_batches"("source_type", "produced_at");
CREATE INDEX "idx_artifact_batches_produced_at" ON "artifact_batches"("produced_at");
CREATE UNIQUE INDEX "uq_artifact_batches_source_external_ref" ON "artifact_batches"("source_type", "external_ref");
CREATE UNIQUE INDEX "artifact_categories_name_key" ON "artifact_categories"("name");
CREATE INDEX "idx_artifacts_batch_id" ON "artifacts"("batch_id");
CREATE INDEX "idx_artifacts_category_id" ON "artifacts"("category_id");
CREATE INDEX "idx_artifacts_kind" ON "artifacts"("kind");
CREATE INDEX "idx_artifacts_status" ON "artifacts"("status");
CREATE INDEX "idx_artifacts_index_status" ON "artifacts"("index_status");
CREATE INDEX "idx_artifacts_produced_at" ON "artifacts"("produced_at");
CREATE UNIQUE INDEX "artifacts_object_key_key" ON "artifacts"("object_key");
CREATE UNIQUE INDEX "uq_artifacts_source_external_ref" ON "artifacts"("source_type", "external_ref");
CREATE UNIQUE INDEX "artifact_tags_name_key" ON "artifact_tags"("name");
CREATE INDEX "idx_artifact_tag_links_tag_id" ON "artifact_tag_links"("tag_id");
CREATE UNIQUE INDEX "uq_artifact_chunks_artifact_ordinal" ON "artifact_chunks"("artifact_id", "ordinal");
CREATE INDEX "idx_artifact_chunks_artifact_id" ON "artifact_chunks"("artifact_id");
CREATE UNIQUE INDEX "artifact_index_jobs_artifact_id_key" ON "artifact_index_jobs"("artifact_id");
CREATE INDEX "idx_artifact_index_jobs_status_available" ON "artifact_index_jobs"("status", "available_at");

ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "artifact_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "artifact_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "artifact_tag_links" ADD CONSTRAINT "artifact_tag_links_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "artifact_tag_links" ADD CONSTRAINT "artifact_tag_links_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "artifact_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "artifact_chunks" ADD CONSTRAINT "artifact_chunks_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "artifact_index_jobs" ADD CONSTRAINT "artifact_index_jobs_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
