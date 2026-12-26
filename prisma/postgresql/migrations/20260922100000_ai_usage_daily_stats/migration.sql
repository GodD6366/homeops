CREATE TABLE "ai_usage_daily_stats" (
 "id" SERIAL NOT NULL,
 "key_id" INTEGER NOT NULL,
 "day" TEXT NOT NULL,
 "requests" INTEGER NOT NULL DEFAULT 0,
 "tokens" BIGINT NOT NULL DEFAULT 0,
 "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
 "updated_at" BIGINT NOT NULL,
 CONSTRAINT "ai_usage_daily_stats_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "uq_ai_usage_daily_key_day" ON "ai_usage_daily_stats"("key_id", "day");
CREATE INDEX "idx_ai_usage_daily_day" ON "ai_usage_daily_stats"("day");
