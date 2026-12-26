-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ai_config" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "api_key" TEXT NOT NULL DEFAULT '',
    "base_url" TEXT NOT NULL DEFAULT '',
    "fast_model" TEXT NOT NULL DEFAULT '',
    "text_model" TEXT NOT NULL DEFAULT '',
    "vlm_model" TEXT NOT NULL DEFAULT '',
    "openclaw_enabled" BOOLEAN NOT NULL DEFAULT false,
    "openclaw_url" TEXT NOT NULL DEFAULT '',
    "openclaw_token" TEXT NOT NULL DEFAULT '',
    "openclaw_agent" TEXT NOT NULL DEFAULT 'primary',
    "openclaw_wake_words" TEXT NOT NULL DEFAULT '',
    "updated_at" BIGINT NOT NULL
);
INSERT INTO "new_ai_config" ("api_key", "base_url", "fast_model", "id", "text_model", "updated_at", "vlm_model") SELECT "api_key", "base_url", "fast_model", "id", "text_model", "updated_at", "vlm_model" FROM "ai_config";
DROP TABLE "ai_config";
ALTER TABLE "new_ai_config" RENAME TO "ai_config";
CREATE TABLE "new_xmgpt_service_state" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "desired_status" TEXT NOT NULL DEFAULT 'stopped',
    "active_dids" TEXT NOT NULL DEFAULT '',
    "openclaw_status" TEXT NOT NULL DEFAULT 'disconnected',
    "openclaw_error" TEXT,
    "last_started_at" BIGINT,
    "last_stopped_at" BIGINT,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL
);
INSERT INTO "new_xmgpt_service_state" ("active_dids", "created_at", "desired_status", "id", "last_started_at", "last_stopped_at", "updated_at") SELECT "active_dids", "created_at", "desired_status", "id", "last_started_at", "last_stopped_at", "updated_at" FROM "xmgpt_service_state";
DROP TABLE "xmgpt_service_state";
ALTER TABLE "new_xmgpt_service_state" RENAME TO "xmgpt_service_state";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

