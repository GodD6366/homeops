ALTER TABLE "tickets"
  ADD COLUMN "category" TEXT,
  ADD COLUMN "target" TEXT,
  ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'normal',
  ADD COLUMN "instructions" TEXT,
  ADD COLUMN "metadata" JSONB,
  ADD COLUMN "external_ref" TEXT,
  ADD COLUMN "source_type" TEXT,
  ADD COLUMN "source_id" TEXT,
  ADD COLUMN "source_name" TEXT,
  ADD COLUMN "dispatch_status" TEXT NOT NULL DEFAULT 'not_started',
  ADD COLUMN "result_summary" TEXT,
  ADD COLUMN "error_summary" TEXT;

UPDATE "tickets"
SET
  "category" = '容器更新',
  "target" = "server",
  "instructions" = '在 ' || "server" || ' 上更新容器镜像 ' || "image" ||
    CASE WHEN "new_digest" IS NOT NULL THEN ' 到 ' || "new_digest" ELSE '' END ||
    '，完成后验证相关服务健康状态。',
  "metadata" = jsonb_build_object(
    'image', "image",
    'oldDigest', "old_digest",
    'newDigest', "new_digest",
    'legacyStatus', "status"
  ),
  "source_type" = 'migration',
  "source_id" = 'legacy-docker-ticket',
  "source_name" = '旧版 Docker 工单',
  "dispatch_status" = CASE "status"
    WHEN 'approved' THEN 'pending'
    WHEN 'delivered' THEN 'sent'
    WHEN 'delivery_failed' THEN 'failed'
    WHEN 'deployed' THEN 'sent'
    WHEN 'failed' THEN 'sent'
    ELSE 'not_started'
  END,
  "result_summary" = CASE WHEN "status" = 'deployed' THEN '由旧版 Docker 工单迁移，历史记录显示已完成。' END,
  "error_summary" = CASE WHEN "status" = 'failed' THEN '由旧版 Docker 工单迁移，旧系统未保存失败摘要。' END,
  "status" = CASE "status"
    WHEN 'approved' THEN 'queued'
    WHEN 'delivered' THEN 'queued'
    WHEN 'delivery_failed' THEN 'queued'
    WHEN 'deployed' THEN 'completed'
    ELSE "status"
  END;

ALTER TABLE "tickets"
  ALTER COLUMN "category" SET NOT NULL,
  ALTER COLUMN "instructions" SET NOT NULL,
  ALTER COLUMN "metadata" SET NOT NULL,
  ALTER COLUMN "source_type" SET NOT NULL,
  ALTER COLUMN "source_id" SET NOT NULL,
  ALTER COLUMN "source_name" SET NOT NULL,
  DROP COLUMN "server",
  DROP COLUMN "image",
  DROP COLUMN "old_digest",
  DROP COLUMN "new_digest";

CREATE INDEX "idx_tickets_dispatch_status" ON "tickets"("dispatch_status");
CREATE INDEX "idx_tickets_category" ON "tickets"("category");
CREATE UNIQUE INDEX "uq_tickets_source_external_ref" ON "tickets"("source_type", "source_id", "external_ref");

CREATE TABLE "ticket_events" (
    "id" TEXT NOT NULL,
    "ticket_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_name" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "data" JSONB,
    "created_at" BIGINT NOT NULL,
    CONSTRAINT "ticket_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ticket_events_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "ticket_comments" (
    "id" TEXT NOT NULL,
    "ticket_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "author_type" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "author_name" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,
    CONSTRAINT "ticket_comments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ticket_comments_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_ticket_events_ticket_time" ON "ticket_events"("ticket_id", "created_at");
CREATE INDEX "idx_ticket_comments_ticket_time" ON "ticket_comments"("ticket_id", "created_at");

INSERT INTO "ticket_events" (
    "id", "ticket_id", "type", "actor_type", "actor_id", "actor_name", "message", "data", "created_at"
)
SELECT
    "id" || '-migration',
    "id",
    'migrated',
    'system',
    'ticket-generalization',
    '系统迁移',
    '从旧版 Docker 更新工单迁移为通用龙虾工单。',
    jsonb_build_object('legacyStatus', "metadata"->>'legacyStatus'),
    "updated_at"
FROM "tickets";
