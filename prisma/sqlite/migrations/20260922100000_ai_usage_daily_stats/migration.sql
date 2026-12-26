CREATE TABLE "ai_usage_daily_stats" (
 "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
 "key_id" INTEGER NOT NULL,
 "day" TEXT NOT NULL,
 "requests" INTEGER NOT NULL DEFAULT 0,
 "tokens" BIGINT NOT NULL DEFAULT 0,
 "cost" REAL NOT NULL DEFAULT 0,
 "updated_at" BIGINT NOT NULL
);
CREATE UNIQUE INDEX "uq_ai_usage_daily_key_day" ON "ai_usage_daily_stats"("key_id", "day");
CREATE INDEX "idx_ai_usage_daily_day" ON "ai_usage_daily_stats"("day");
