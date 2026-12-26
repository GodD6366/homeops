CREATE TABLE "netdash_service_probes" (
    "id" SERIAL NOT NULL,
    "service_id" TEXT NOT NULL,
    "timestamp" BIGINT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "status" INTEGER,
    "dns_ms" DOUBLE PRECISION NOT NULL,
    "https_ms" DOUBLE PRECISION NOT NULL,
    "total_ms" DOUBLE PRECISION NOT NULL,
    "address" TEXT,
    "error" TEXT,

    CONSTRAINT "netdash_service_probes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_netdash_service_probe_service_time" ON "netdash_service_probes"("service_id", "timestamp");
CREATE INDEX "idx_netdash_service_probe_timestamp" ON "netdash_service_probes"("timestamp");
