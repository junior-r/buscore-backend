-- Phase 4 foundation: generated schematics (BSG + renderings), PROJECT_PROPOSAL §5.4.

-- CreateEnum
CREATE TYPE "SchematicKind" AS ENUM ('BLOCK', 'POWER_TREE', 'POWER_SEQUENCE', 'SIGNAL_FLOW', 'STAGE_TOPOLOGY');

-- CreateEnum
CREATE TYPE "SchematicStatus" AS ENUM ('PENDING', 'WAITING_QUOTA', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "schematics" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "kind" "SchematicKind" NOT NULL,
    "status" "SchematicStatus" NOT NULL,
    "status_reason" VARCHAR(300),
    "title" VARCHAR(200),
    "graph" JSONB,
    "mermaid" TEXT,
    "dot" TEXT,
    "wavedrom" JSONB,
    "ai_run_id" UUID,
    "requested_by" UUID NOT NULL,
    "retry_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "schematics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "schematics_session_id_idx" ON "schematics"("session_id");

-- CreateIndex
CREATE INDEX "schematics_status_updated_at_idx" ON "schematics"("status", "updated_at");

