CREATE TABLE IF NOT EXISTS "awtrix_market_rules" (
    "index" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,

    CONSTRAINT "awtrix_market_rules_pkey" PRIMARY KEY ("index")
);

INSERT INTO "awtrix_market_rules" ("index", "enabled")
VALUES ('sse', true), ('nasdaq', true)
ON CONFLICT ("index") DO NOTHING;
