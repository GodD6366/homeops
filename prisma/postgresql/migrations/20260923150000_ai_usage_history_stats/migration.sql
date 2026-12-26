-- AI 用量历史全量落库：按 Key 天/小时、全平台天、账号天、模型天四类快照。
-- 数据均为 T+1 只增（写入已完结的桶），因此不再受上游约 90/190 天明细保留期限制。

-- 天维度快照加入数据源标识：同一 keyId 在更换数据源后的历史不再混用。
ALTER TABLE "ai_usage_daily_stats" ADD COLUMN "source_id" TEXT NOT NULL DEFAULT '';
DROP INDEX "uq_ai_usage_daily_key_day";
DROP INDEX "idx_ai_usage_daily_day";
CREATE UNIQUE INDEX "uq_ai_usage_daily_key_day" ON "ai_usage_daily_stats"("source_id", "key_id", "day");
CREATE INDEX "idx_ai_usage_daily_day" ON "ai_usage_daily_stats"("source_id", "day");

-- 按 Key 小时粒度快照（bucket = "YYYY-MM-DD HH:00"，Asia/Shanghai）。
CREATE TABLE "ai_usage_hourly_stats" (
    "id" SERIAL NOT NULL,
    "source_id" TEXT NOT NULL DEFAULT '',
    "key_id" INTEGER NOT NULL,
    "bucket" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "tokens" BIGINT NOT NULL DEFAULT 0,
    "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "ai_usage_hourly_stats_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "uq_ai_usage_hourly_key_bucket" ON "ai_usage_hourly_stats"("source_id", "key_id", "bucket");
CREATE INDEX "idx_ai_usage_hourly_bucket" ON "ai_usage_hourly_stats"("source_id", "bucket");

-- 全平台天粒度快照（趋势接口无 Key 过滤时的全局口径）。
CREATE TABLE "ai_usage_platform_daily_stats" (
    "id" SERIAL NOT NULL,
    "source_id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "tokens" BIGINT NOT NULL DEFAULT 0,
    "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "ai_usage_platform_daily_stats_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "uq_ai_usage_platform_daily_day" ON "ai_usage_platform_daily_stats"("source_id", "day");

-- 按监控账号天粒度快照（账号卡片 30 天图表的长期历史）。
CREATE TABLE "ai_usage_account_daily_stats" (
    "id" SERIAL NOT NULL,
    "source_id" TEXT NOT NULL,
    "account_id" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "tokens" BIGINT NOT NULL DEFAULT 0,
    "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "actual_cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "user_cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "ai_usage_account_daily_stats_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "uq_ai_usage_account_daily_day" ON "ai_usage_account_daily_stats"("source_id", "account_id", "day");

-- 全平台按天模型分布快照（模型分布图表的长期历史）。
CREATE TABLE "ai_usage_model_daily_stats" (
    "id" SERIAL NOT NULL,
    "source_id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" BIGINT NOT NULL DEFAULT 0,
    "output_tokens" BIGINT NOT NULL DEFAULT 0,
    "cache_creation_tokens" BIGINT NOT NULL DEFAULT 0,
    "cache_read_tokens" BIGINT NOT NULL DEFAULT 0,
    "total_tokens" BIGINT NOT NULL DEFAULT 0,
    "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "actual_cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updated_at" BIGINT NOT NULL,
    CONSTRAINT "ai_usage_model_daily_stats_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "uq_ai_usage_model_daily_day_model" ON "ai_usage_model_daily_stats"("source_id", "day", "model");
