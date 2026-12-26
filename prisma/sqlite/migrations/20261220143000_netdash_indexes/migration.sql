-- Deduplicate any existing metric samples before creating unique index
DELETE FROM "netdash_metric_samples"
WHERE "id" NOT IN (
  SELECT MIN("id") FROM "netdash_metric_samples" GROUP BY "series", "sample_at"
);

DROP INDEX IF EXISTS "idx_netdash_metric_series_time";
CREATE UNIQUE INDEX "idx_netdash_metric_series_time" ON "netdash_metric_samples"("series", "sample_at");

CREATE INDEX IF NOT EXISTS "idx_netdash_anomaly_ended_recent" ON "netdash_anomaly_events"("ended_at", "last_seen_at");
