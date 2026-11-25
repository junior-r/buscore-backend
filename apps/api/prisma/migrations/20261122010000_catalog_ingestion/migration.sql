-- Phase 1: catalog (category tree + topics), lectures, ingestion (AudioJob state machine),
-- transcripts, outbox/inbox/idempotency (PROJECT_PROPOSAL §6, §7.2).

-- access_grants.category_id gets its foreign key now. Category grants created before the
-- catalog existed cannot point at a real category; they are removed (dev seed data only).
DELETE FROM "access_grants" WHERE "scope_type" = 'CATEGORY';

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('DRAFT', 'PROCESSING', 'READY', 'PARTIAL');

-- CreateEnum
CREATE TYPE "AudioSource" AS ENUM ('MOBILE_RECORDING', 'MOBILE_IMPORT', 'WEB_UPLOAD');

-- CreateEnum
CREATE TYPE "AudioJobState" AS ENUM ('UPLOADING', 'UPLOADED', 'PREPARING', 'READY_FOR_TRANSCRIPTION', 'SUBMITTING', 'WAITING_TRANSCRIPTION_API', 'TRANSCRIBING_REMOTE', 'TRANSCRIPT_RECEIVED', 'INDEXING', 'ENRICHING', 'COMPLETED', 'COMPLETED_PARTIAL', 'FAILED_PERMANENT', 'CANCELLED');

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL,
    "parent_id" UUID,
    "path" ltree NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "description" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "external_ai_allowed" BOOLEAN,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "topics" (
    "id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "summary" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "topics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "class_sessions" (
    "id" UUID NOT NULL,
    "topic_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "held_on" DATE,
    "language" VARCHAR(10) NOT NULL DEFAULT 'es',
    "duration_sec" DOUBLE PRECISION,
    "status" "SessionStatus" NOT NULL DEFAULT 'DRAFT',
    "current_transcript_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "class_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audio_assets" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "original_path" TEXT NOT NULL,
    "playback_path" TEXT,
    "transcription_path" TEXT,
    "peaks_path" TEXT,
    "mime_type" VARCHAR(100) NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "transcription_size" BIGINT,
    "sha256" CHAR(64),
    "declared_sha256" CHAR(64),
    "duration_sec" DOUBLE PRECISION,
    "recorded_at" TIMESTAMPTZ(3),
    "source" "AudioSource" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "audio_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audio_jobs" (
    "id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "client_upload_id" UUID NOT NULL,
    "state" "AudioJobState" NOT NULL,
    "state_reason" VARCHAR(200),
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "provider" VARCHAR(32) NOT NULL DEFAULT 'avra',
    "remote_job_id" VARCHAR(64),
    "remote_upload_url" TEXT,
    "remote_status" VARCHAR(32),
    "remote_progress" DOUBLE PRECISION,
    "submitted_at" TIMESTAMPTZ(3),
    "last_remote_signal" TIMESTAMPTZ(3),
    "last_error_code" VARCHAR(64),
    "last_error_message" TEXT,
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "audio_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audio_job_events" (
    "id" UUID NOT NULL,
    "audio_job_id" UUID NOT NULL,
    "from_state" "AudioJobState",
    "to_state" "AudioJobState" NOT NULL,
    "reason" VARCHAR(200),
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audio_job_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transcripts" (
    "id" UUID NOT NULL,
    "audio_job_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "remote_job_id" VARCHAR(64) NOT NULL,
    "language" VARCHAR(10),
    "model" VARCHAR(64),
    "duration_sec" DOUBLE PRECISION,
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transcripts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transcript_segments" (
    "transcript_id" UUID NOT NULL,
    "idx" INTEGER NOT NULL,
    "start_ms" INTEGER NOT NULL,
    "end_ms" INTEGER NOT NULL,
    "speaker" VARCHAR(32),
    "text" TEXT NOT NULL,

    CONSTRAINT "transcript_segments_pkey" PRIMARY KEY ("transcript_id","idx")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "aggregate_type" VARCHAR(64) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbox_messages" (
    "source" VARCHAR(32) NOT NULL,
    "message_id" VARCHAR(128) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "payload" JSONB NOT NULL,

    CONSTRAINT "inbox_messages_pkey" PRIMARY KEY ("source","message_id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "key" VARCHAR(128) NOT NULL,
    "user_id" UUID NOT NULL,
    "method" VARCHAR(10) NOT NULL,
    "path" VARCHAR(512) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "status_code" INTEGER,
    "response_body" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("user_id","key")
);

-- CreateIndex
CREATE INDEX "categories_path_idx" ON "categories" USING GIST ("path");

-- CreateIndex
CREATE UNIQUE INDEX "categories_parent_id_slug_key" ON "categories"("parent_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "topics_category_id_slug_key" ON "topics"("category_id", "slug");

-- CreateIndex
CREATE INDEX "class_sessions_topic_id_idx" ON "class_sessions"("topic_id");

-- CreateIndex
CREATE INDEX "audio_assets_owner_id_sha256_idx" ON "audio_assets"("owner_id", "sha256");

-- CreateIndex
CREATE INDEX "audio_jobs_state_updated_at_idx" ON "audio_jobs"("state", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "audio_jobs_owner_id_client_upload_id_key" ON "audio_jobs"("owner_id", "client_upload_id");

-- CreateIndex
CREATE UNIQUE INDEX "audio_jobs_remote_job_id_key" ON "audio_jobs"("remote_job_id");

-- CreateIndex
CREATE INDEX "audio_job_events_audio_job_id_at_idx" ON "audio_job_events"("audio_job_id", "at");

-- CreateIndex
CREATE INDEX "transcripts_session_id_idx" ON "transcripts"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "transcripts_audio_job_id_attempt_key" ON "transcripts"("audio_job_id", "attempt");

-- CreateIndex
CREATE INDEX "outbox_events_published_at_created_at_idx" ON "outbox_events"("published_at", "created_at");

-- CreateIndex
CREATE INDEX "inbox_messages_processed_at_received_at_idx" ON "inbox_messages"("processed_at", "received_at");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "topics" ADD CONSTRAINT "topics_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "topics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audio_assets" ADD CONSTRAINT "audio_assets_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "class_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audio_jobs" ADD CONSTRAINT "audio_jobs_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "audio_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audio_job_events" ADD CONSTRAINT "audio_job_events_audio_job_id_fkey" FOREIGN KEY ("audio_job_id") REFERENCES "audio_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_transcript_id_fkey" FOREIGN KEY ("transcript_id") REFERENCES "transcripts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tree integrity: one path per category; root slugs unique (parent_id NULL escapes the unique key).
CREATE UNIQUE INDEX "categories_path_key" ON "categories" ("path");
CREATE UNIQUE INDEX "categories_root_slug_key" ON "categories" ("slug") WHERE "parent_id" IS NULL;

-- Outbox relay scans only unpublished rows.
CREATE INDEX "outbox_events_unpublished_idx" ON "outbox_events" ("created_at") WHERE "published_at" IS NULL;
