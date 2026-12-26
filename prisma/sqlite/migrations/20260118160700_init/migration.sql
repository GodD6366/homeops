-- CreateTable
CREATE TABLE "instance_owners" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ai_config" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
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
    "updated_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "webhook_records" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "type" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT '',
    "request" TEXT,
    "response" TEXT,
    "status" INTEGER NOT NULL DEFAULT 200,
    "created_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "webhook_configs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "type" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT 'text',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "awtrix_rules" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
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
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "awtrix_market_rules" (
    "index" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "xmgpt_service_state" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "desired_status" TEXT NOT NULL DEFAULT 'stopped',
    "active_dids" TEXT NOT NULL DEFAULT '',
    "hermes_status" TEXT NOT NULL DEFAULT 'disconnected',
    "hermes_error" TEXT,
    "last_started_at" BIGINT,
    "last_stopped_at" BIGINT,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "netdash_configs" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" JSONB NOT NULL,
    "updated_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "netdash_devices" (
    "device_key" TEXT NOT NULL PRIMARY KEY,
    "mac" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ip_address" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "seen_ikuai" BOOLEAN NOT NULL DEFAULT false,
    "seen_surge" BOOLEAN NOT NULL DEFAULT false,
    "managed" BOOLEAN,
    "actually_managed" BOOLEAN,
    "first_seen_at" BIGINT NOT NULL,
    "last_seen_at" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "netdash_device_aliases" (
    "device_key" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "netdash_device_aliases_device_key_fkey" FOREIGN KEY ("device_key") REFERENCES "netdash_devices" ("device_key") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "netdash_metric_samples" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "series" TEXT NOT NULL,
    "sample_at" BIGINT NOT NULL,
    "value" REAL NOT NULL
);

-- CreateTable
CREATE TABLE "netdash_anomaly_events" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "rule_id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "entity" TEXT NOT NULL DEFAULT '',
    "started_at" BIGINT NOT NULL,
    "last_seen_at" BIGINT NOT NULL,
    "ended_at" BIGINT,
    "occurrences" INTEGER NOT NULL DEFAULT 1
);

-- CreateTable
CREATE TABLE "netdash_service_probes" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "service_id" TEXT NOT NULL,
    "timestamp" BIGINT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "status" INTEGER,
    "dns_ms" REAL NOT NULL,
    "https_ms" REAL NOT NULL,
    "total_ms" REAL NOT NULL,
    "address" TEXT,
    "error" TEXT
);

-- CreateTable
CREATE TABLE "app_configs" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" JSONB NOT NULL,
    "updated_at" BIGINT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "instance_owners_username_key" ON "instance_owners"("username");

-- CreateIndex
CREATE INDEX "idx_webhook_created_at" ON "webhook_records"("created_at");

-- CreateIndex
CREATE INDEX "idx_webhook_type" ON "webhook_records"("type");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_configs_type_key" ON "webhook_configs"("type");

-- CreateIndex
CREATE UNIQUE INDEX "awtrix_rules_webhook_token_key" ON "awtrix_rules"("webhook_token");

-- CreateIndex
CREATE INDEX "idx_awtrix_rules_enabled_trigger" ON "awtrix_rules"("enabled", "trigger_type");

-- CreateIndex
CREATE INDEX "idx_netdash_devices_first_seen" ON "netdash_devices"("first_seen_at" DESC);

-- CreateIndex
CREATE INDEX "idx_netdash_devices_last_seen" ON "netdash_devices"("last_seen_at" DESC);

-- CreateIndex
CREATE INDEX "idx_netdash_metric_series_time" ON "netdash_metric_samples"("series", "sample_at");

-- CreateIndex
CREATE INDEX "idx_netdash_metric_sample_time" ON "netdash_metric_samples"("sample_at");

-- CreateIndex
CREATE INDEX "idx_netdash_anomaly_started" ON "netdash_anomaly_events"("started_at");

-- CreateIndex
CREATE INDEX "idx_netdash_anomaly_recent" ON "netdash_anomaly_events"("rule_id", "entity", "last_seen_at");

-- CreateIndex
CREATE INDEX "idx_netdash_service_probe_service_time" ON "netdash_service_probes"("service_id", "timestamp");

-- CreateIndex
CREATE INDEX "idx_netdash_service_probe_timestamp" ON "netdash_service_probes"("timestamp");

