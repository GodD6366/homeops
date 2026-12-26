ALTER TABLE "netdash_anomaly_events"
    ADD COLUMN "notification_attempted_at" BIGINT;

ALTER TABLE "netdash_anomaly_events"
    ADD COLUMN "notified_at" BIGINT;
