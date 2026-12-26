-- AlterTable
ALTER TABLE "ai_config" DROP COLUMN "hermes_enabled",
DROP COLUMN "hermes_model",
DROP COLUMN "hermes_password",
DROP COLUMN "hermes_session_created_at",
DROP COLUMN "hermes_session_id",
DROP COLUMN "hermes_url",
DROP COLUMN "hermes_wake_words",
ADD COLUMN     "openclaw_agent" TEXT NOT NULL DEFAULT 'primary',
ADD COLUMN     "openclaw_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "openclaw_token" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "openclaw_url" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "openclaw_wake_words" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "xmgpt_service_state" DROP COLUMN "hermes_error",
DROP COLUMN "hermes_status",
ADD COLUMN     "openclaw_error" TEXT,
ADD COLUMN     "openclaw_status" TEXT NOT NULL DEFAULT 'disconnected';

