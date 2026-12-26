CREATE TABLE "app_configs" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint,

    CONSTRAINT "app_configs_pkey" PRIMARY KEY ("key")
);
