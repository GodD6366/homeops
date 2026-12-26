ALTER TABLE "netdash_anomaly_events"
    ADD COLUMN IF NOT EXISTS "notification_attempted_at" BIGINT,
    ADD COLUMN IF NOT EXISTS "notified_at" BIGINT;
