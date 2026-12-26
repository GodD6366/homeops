-- Remove XMGPT runtime state and its dedicated AI routing configuration.
ALTER TABLE "ai_config"
DROP COLUMN "openclaw_enabled",
DROP COLUMN "openclaw_url",
DROP COLUMN "openclaw_token",
DROP COLUMN "openclaw_agent",
DROP COLUMN "openclaw_wake_words";

DROP TABLE "xmgpt_service_state";

UPDATE "app_configs"
SET "value" = "value"
    #- '{env,XIAOAI_DIDS}'
    #- '{env,XIAOAI_DID}'
    #- '{env,XIAOAI_USER_ID}'
    #- '{env,XIAOAI_PASSWORD}'
    #- '{env,XIAOMI_PASSTOKEN}'
    #- '{env,XIAOAI_HEARTBEAT_MS}'
    #- '{env,XMGPT_CALL_AI_KEYWORDS}'
    #- '{env,XMGPT_SYSTEM_PROMPT}'
    #- '{env,XMGPT_OPENCLAW_ENABLED}'
    #- '{env,XMGPT_OPENCLAW_URL}'
    #- '{env,XMGPT_OPENCLAW_TOKEN}'
    #- '{env,XMGPT_OPENCLAW_AGENT}'
    #- '{env,XMGPT_OPENCLAW_WAKE_WORDS}'
    #- '{env,XMGPT_LOG_MAX}'
    #- '{features,xmgpt}'
WHERE "key" = 'runtime-settings';

UPDATE "app_configs"
SET "value" = "value" - 'xmgpt'
WHERE "key" IN ('feature-flags', 'feature-anonymous');
