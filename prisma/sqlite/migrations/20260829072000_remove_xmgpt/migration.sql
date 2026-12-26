-- Remove XMGPT runtime state and its dedicated AI routing configuration.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_ai_config" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "api_key" TEXT NOT NULL DEFAULT '',
    "base_url" TEXT NOT NULL DEFAULT '',
    "fast_model" TEXT NOT NULL DEFAULT '',
    "text_model" TEXT NOT NULL DEFAULT '',
    "vlm_model" TEXT NOT NULL DEFAULT '',
    "embedding_model" TEXT NOT NULL DEFAULT 'qwen3-embedding:0.6b',
    "updated_at" BIGINT NOT NULL
);
INSERT INTO "new_ai_config" (
    "api_key", "base_url", "embedding_model", "fast_model", "id", "text_model", "updated_at", "vlm_model"
) SELECT
    "api_key", "base_url", "embedding_model", "fast_model", "id", "text_model", "updated_at", "vlm_model"
FROM "ai_config";
DROP TABLE "ai_config";
ALTER TABLE "new_ai_config" RENAME TO "ai_config";

DROP TABLE "xmgpt_service_state";

UPDATE "app_configs"
SET "value" = json_remove(
    "value",
    '$.env.XIAOAI_DIDS',
    '$.env.XIAOAI_DID',
    '$.env.XIAOAI_USER_ID',
    '$.env.XIAOAI_PASSWORD',
    '$.env.XIAOMI_PASSTOKEN',
    '$.env.XIAOAI_HEARTBEAT_MS',
    '$.env.XMGPT_CALL_AI_KEYWORDS',
    '$.env.XMGPT_SYSTEM_PROMPT',
    '$.env.XMGPT_OPENCLAW_ENABLED',
    '$.env.XMGPT_OPENCLAW_URL',
    '$.env.XMGPT_OPENCLAW_TOKEN',
    '$.env.XMGPT_OPENCLAW_AGENT',
    '$.env.XMGPT_OPENCLAW_WAKE_WORDS',
    '$.env.XMGPT_LOG_MAX',
    '$.features.xmgpt'
)
WHERE "key" = 'runtime-settings';

UPDATE "app_configs"
SET "value" = json_remove("value", '$.xmgpt')
WHERE "key" IN ('feature-flags', 'feature-anonymous');

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
