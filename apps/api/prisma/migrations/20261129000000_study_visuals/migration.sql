-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SchematicKind" ADD VALUE 'MIND_MAP';
ALTER TYPE "SchematicKind" ADD VALUE 'DIAGNOSTIC_FLOW';
ALTER TYPE "SchematicKind" ADD VALUE 'CLASS_TIMELINE';
ALTER TYPE "SchematicKind" ADD VALUE 'KEY_COMPONENTS';

-- AlterTable
ALTER TABLE "schematics" ADD COLUMN     "content" JSONB,
ADD COLUMN     "focus" VARCHAR(160);

-- CreateTable
CREATE TABLE "visual_suggestions" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "status" "SchematicStatus" NOT NULL,
    "status_reason" VARCHAR(300),
    "items" JSONB,
    "ai_run_id" UUID,
    "requested_by" UUID NOT NULL,
    "retry_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "visual_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "visual_suggestions_session_id_created_at_idx" ON "visual_suggestions"("session_id", "created_at");

-- CreateIndex
CREATE INDEX "visual_suggestions_status_updated_at_idx" ON "visual_suggestions"("status", "updated_at");

