-- NetDash 本地时序采样（60s 粒度，series + sampleAt + value）
CREATE TABLE IF NOT EXISTS "netdash_metric_samples" (
    "id" SERIAL NOT NULL,
    "series" TEXT NOT NULL,
    "sample_at" BIGINT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "netdash_metric_samples_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_netdash_metric_series_time"
    ON "netdash_metric_samples"("series", "sample_at");
CREATE INDEX IF NOT EXISTS "idx_netdash_metric_sample_time"
    ON "netdash_metric_samples"("sample_at");

-- NetDash 异常事件历史（去重窗口合并，记录起止时间与出现次数）
CREATE TABLE IF NOT EXISTS "netdash_anomaly_events" (
    "id" SERIAL NOT NULL,
    "rule_id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "entity" TEXT NOT NULL DEFAULT '',
    "started_at" BIGINT NOT NULL,
    "last_seen_at" BIGINT NOT NULL,
    "ended_at" BIGINT,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "netdash_anomaly_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_netdash_anomaly_started"
    ON "netdash_anomaly_events"("started_at");
CREATE INDEX IF NOT EXISTS "idx_netdash_anomaly_recent"
    ON "netdash_anomaly_events"("rule_id", "entity", "last_seen_at");
