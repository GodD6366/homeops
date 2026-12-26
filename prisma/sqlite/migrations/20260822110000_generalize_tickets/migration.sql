PRAGMA foreign_keys=OFF;

CREATE TABLE "new_tickets" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "target" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "description" TEXT,
    "instructions" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "external_ref" TEXT,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "source_name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "dispatch_status" TEXT NOT NULL DEFAULT 'not_started',
    "result_summary" TEXT,
    "error_summary" TEXT,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL
);

INSERT INTO "new_tickets" (
    "id", "title", "category", "target", "priority", "description",
    "instructions", "metadata", "source_type", "source_id", "source_name",
    "status", "dispatch_status", "result_summary", "error_summary",
    "created_at", "updated_at"
)
SELECT
    "id",
    "title",
    '容器更新',
    "server",
    'normal',
    "description",
    '在 ' || "server" || ' 上更新容器镜像 ' || "image" ||
      CASE WHEN "new_digest" IS NOT NULL THEN ' 到 ' || "new_digest" ELSE '' END ||
      '，完成后验证相关服务健康状态。',
    json_object(
      'image', "image",
      'oldDigest', "old_digest",
      'newDigest', "new_digest",
      'legacyStatus', "status"
    ),
    'migration',
    'legacy-docker-ticket',
    '旧版 Docker 工单',
    CASE "status"
      WHEN 'approved' THEN 'queued'
      WHEN 'delivered' THEN 'queued'
      WHEN 'delivery_failed' THEN 'queued'
      WHEN 'deployed' THEN 'completed'
      ELSE "status"
    END,
    CASE "status"
      WHEN 'approved' THEN 'pending'
      WHEN 'delivered' THEN 'sent'
      WHEN 'delivery_failed' THEN 'failed'
      WHEN 'deployed' THEN 'sent'
      WHEN 'failed' THEN 'sent'
      ELSE 'not_started'
    END,
    CASE WHEN "status" = 'deployed' THEN '由旧版 Docker 工单迁移，历史记录显示已完成。' END,
    CASE WHEN "status" = 'failed' THEN '由旧版 Docker 工单迁移，旧系统未保存失败摘要。' END,
    "created_at",
    "updated_at"
FROM "tickets";

DROP TABLE "tickets";
ALTER TABLE "new_tickets" RENAME TO "tickets";

CREATE INDEX "idx_tickets_status" ON "tickets"("status");
CREATE INDEX "idx_tickets_dispatch_status" ON "tickets"("dispatch_status");
CREATE INDEX "idx_tickets_category" ON "tickets"("category");
CREATE INDEX "idx_tickets_created_at" ON "tickets"("created_at");
CREATE UNIQUE INDEX "uq_tickets_source_external_ref" ON "tickets"("source_type", "source_id", "external_ref");

CREATE TABLE "ticket_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ticket_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_name" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "data" JSONB,
    "created_at" BIGINT NOT NULL,
    CONSTRAINT "ticket_events_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "ticket_comments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ticket_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "author_type" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "author_name" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,
    CONSTRAINT "ticket_comments_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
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
    json_object('legacyStatus', json_extract("metadata", '$.legacyStatus')),
    "updated_at"
FROM "tickets";

PRAGMA foreign_keys=ON;
