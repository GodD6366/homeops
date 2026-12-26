CREATE TABLE IF NOT EXISTS "awtrix_rules" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "trigger_type" TEXT NOT NULL,
    "webhook_token" TEXT,
    "schedule" TEXT,
    "payload" TEXT NOT NULL,
    "last_run_at" BIGINT,
    "last_status" INTEGER,
    "last_error" TEXT,
    "next_run_at" BIGINT,
    "created_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,
    "updated_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,

    CONSTRAINT "awtrix_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "awtrix_rules_webhook_token_key"
  ON "awtrix_rules"("webhook_token");

CREATE INDEX IF NOT EXISTS "idx_awtrix_rules_enabled_trigger"
  ON "awtrix_rules"("enabled", "trigger_type");
