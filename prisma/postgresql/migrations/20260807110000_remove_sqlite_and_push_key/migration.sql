-- Webhook credentials are no longer retained in history.
UPDATE "webhook_records"
SET "request" = (("request"::jsonb - 'key') - 'pushKey')::text
WHERE "request" IS NOT NULL
  AND jsonb_typeof("request"::jsonb) = 'object';

ALTER TABLE "webhook_records" DROP COLUMN "push_key";

-- Move NetDash device history and aliases from the local SQLite store to PostgreSQL.
CREATE TABLE "netdash_devices" (
    "device_key" TEXT NOT NULL,
    "mac" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ip_address" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "seen_ikuai" BOOLEAN NOT NULL DEFAULT false,
    "seen_surge" BOOLEAN NOT NULL DEFAULT false,
    "managed" BOOLEAN,
    "actually_managed" BOOLEAN,
    "first_seen_at" BIGINT NOT NULL,
    "last_seen_at" BIGINT NOT NULL,

    CONSTRAINT "netdash_devices_pkey" PRIMARY KEY ("device_key")
);

CREATE TABLE "netdash_device_aliases" (
    "device_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "updated_at" BIGINT NOT NULL,

    CONSTRAINT "netdash_device_aliases_pkey" PRIMARY KEY ("device_key")
);

CREATE INDEX "idx_netdash_devices_first_seen" ON "netdash_devices"("first_seen_at" DESC);
CREATE INDEX "idx_netdash_devices_last_seen" ON "netdash_devices"("last_seen_at" DESC);

ALTER TABLE "netdash_device_aliases"
ADD CONSTRAINT "netdash_device_aliases_device_key_fkey"
FOREIGN KEY ("device_key") REFERENCES "netdash_devices"("device_key")
ON DELETE CASCADE ON UPDATE CASCADE;
