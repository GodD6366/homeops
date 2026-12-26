-- CreateTable
CREATE TABLE "ai_config" (
    "id" SERIAL NOT NULL,
    "api_key" TEXT NOT NULL DEFAULT '',
    "base_url" TEXT NOT NULL DEFAULT '',
    "sms_model" TEXT NOT NULL DEFAULT '',
    "notice_model" TEXT NOT NULL DEFAULT '',
    "intent_model" TEXT NOT NULL DEFAULT '',
    "updated_at" BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,

    CONSTRAINT "ai_config_pkey" PRIMARY KEY ("id")
);
