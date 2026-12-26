CREATE TABLE IF NOT EXISTS "ai_config" (
    "id" SERIAL NOT NULL,
    "api_key" TEXT NOT NULL DEFAULT '',
    "base_url" TEXT NOT NULL DEFAULT '',
    "fast_model" TEXT NOT NULL DEFAULT '',
    "text_model" TEXT NOT NULL DEFAULT '',
    "vlm_model" TEXT NOT NULL DEFAULT '',
    "hermes_enabled" BOOLEAN NOT NULL DEFAULT false,
    "hermes_url" TEXT NOT NULL DEFAULT '',
    "hermes_password" TEXT NOT NULL DEFAULT '',
    "hermes_model" TEXT NOT NULL DEFAULT 'gpt-5.6-luna',
    "hermes_wake_words" TEXT NOT NULL DEFAULT '',
    "hermes_session_id" TEXT NOT NULL DEFAULT '',
    "hermes_session_created_at" BIGINT NOT NULL DEFAULT 0,
    "updated_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,
    CONSTRAINT "ai_config_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ai_config"
    ADD COLUMN IF NOT EXISTS "fast_model" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "text_model" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "vlm_model" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "hermes_enabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "hermes_url" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "hermes_password" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "hermes_model" TEXT NOT NULL DEFAULT 'gpt-5.6-luna',
    ADD COLUMN IF NOT EXISTS "hermes_wake_words" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "hermes_session_id" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "hermes_session_created_at" BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "webhook_records" (
    "id" SERIAL NOT NULL,
    "type" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT '',
    "request" TEXT,
    "response" TEXT,
    "push_key" TEXT,
    "status" INTEGER NOT NULL DEFAULT 200,
    "created_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,
    CONSTRAINT "webhook_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_webhook_created_at" ON "webhook_records"("created_at");
CREATE INDEX IF NOT EXISTS "idx_webhook_type" ON "webhook_records"("type");

CREATE TABLE IF NOT EXISTS "webhook_configs" (
    "id" SERIAL NOT NULL,
    "type" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT 'text',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,
    CONSTRAINT "webhook_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "webhook_configs_type_key" ON "webhook_configs"("type");

CREATE TABLE IF NOT EXISTS "xmgpt_service_state" (
    "id" SERIAL NOT NULL,
    "desired_status" TEXT NOT NULL DEFAULT 'stopped',
    "active_dids" TEXT NOT NULL DEFAULT '',
    "hermes_status" TEXT NOT NULL DEFAULT 'disconnected',
    "hermes_error" TEXT,
    "last_started_at" BIGINT,
    "last_stopped_at" BIGINT,
    "created_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,
    "updated_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,
    CONSTRAINT "xmgpt_service_state_pkey" PRIMARY KEY ("id")
);

INSERT INTO "xmgpt_service_state" ("id")
SELECT 1
WHERE NOT EXISTS (SELECT 1 FROM "xmgpt_service_state" WHERE "id" = 1);
