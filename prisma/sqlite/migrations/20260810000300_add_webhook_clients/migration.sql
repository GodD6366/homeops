-- CreateTable
CREATE TABLE "webhook_clients" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "webhook_clients_prefix_key" ON "webhook_clients"("prefix");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_clients_token_hash_key" ON "webhook_clients"("token_hash");

