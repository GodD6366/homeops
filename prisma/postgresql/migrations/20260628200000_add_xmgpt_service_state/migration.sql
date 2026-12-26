-- 创建 XMGPT 服务状态表，用于持久化运行状态

CREATE TABLE IF NOT EXISTS "xmgpt_service_state" (
  "id" SERIAL PRIMARY KEY,
  "desired_status" TEXT NOT NULL DEFAULT 'stopped',
  "active_dids" TEXT NOT NULL DEFAULT '',
  "hermes_status" TEXT NOT NULL DEFAULT 'disconnected',
  "hermes_error" TEXT,
  "last_started_at" BIGINT,
  "last_stopped_at" BIGINT,
  "created_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,
  "updated_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint
);

-- 确保只有一条记录
INSERT INTO "xmgpt_service_state" ("id")
SELECT 1
WHERE NOT EXISTS (SELECT 1 FROM "xmgpt_service_state" WHERE "id" = 1);
