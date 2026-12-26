CREATE TABLE "ai_usage_key_policies" (
 "source_id" TEXT NOT NULL,
 "key_id" INTEGER NOT NULL,
 "home_group_id" INTEGER NOT NULL,
 "home_account_id" INTEGER NOT NULL,
 "enabled" BOOLEAN NOT NULL DEFAULT false,
 "expected_group_id" INTEGER NOT NULL,
 "home_reset_at" BIGINT,
 "version" INTEGER NOT NULL DEFAULT 0,
 "state" TEXT NOT NULL DEFAULT 'idle',
 "message" TEXT,
 "pending_from" INTEGER,
 "pending_to" INTEGER,
 "pending_kind" TEXT,
 "pending_at" BIGINT,
 "lease_owner" TEXT,
 "lease_until" BIGINT,
 "history" JSONB NOT NULL,
 "updated_at" BIGINT NOT NULL,
 PRIMARY KEY ("source_id", "key_id")
);
CREATE INDEX "idx_ai_usage_policy_enabled" ON "ai_usage_key_policies"("source_id", "enabled");
