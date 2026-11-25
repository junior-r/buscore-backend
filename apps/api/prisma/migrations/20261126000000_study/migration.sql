-- Phase 4: active recall (study cards, FSRS card states, review logs), PROJECT_PROPOSAL §7.2.

-- CreateEnum
CREATE TYPE "CardType" AS ENUM ('DEFINITION', 'CLOZE', 'QA');

-- CreateEnum
CREATE TYPE "CardOrigin" AS ENUM ('DETERMINISTIC', 'AI');

-- CreateEnum
CREATE TYPE "CardStatus" AS ENUM ('ACTIVE', 'RETIRED');

-- CreateTable
CREATE TABLE "study_cards" (
    "id" UUID NOT NULL,
    "concept_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "type" "CardType" NOT NULL,
    "origin" "CardOrigin" NOT NULL,
    "front" TEXT NOT NULL,
    "back" TEXT NOT NULL,
    "quote" TEXT,
    "quote_start_ms" INTEGER,
    "status" "CardStatus" NOT NULL DEFAULT 'ACTIVE',
    "dedup_key" CHAR(64) NOT NULL,
    "ai_run_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "study_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_states" (
    "user_id" UUID NOT NULL,
    "card_id" UUID NOT NULL,
    "due" TIMESTAMPTZ(3) NOT NULL,
    "stability" DOUBLE PRECISION NOT NULL,
    "difficulty" DOUBLE PRECISION NOT NULL,
    "scheduled_days" INTEGER NOT NULL,
    "learning_steps" INTEGER NOT NULL,
    "reps" INTEGER NOT NULL,
    "lapses" INTEGER NOT NULL,
    "state" INTEGER NOT NULL,
    "last_review" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "card_states_pkey" PRIMARY KEY ("user_id","card_id")
);

-- CreateTable
CREATE TABLE "review_logs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "card_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_ms" INTEGER,
    "device" VARCHAR(16) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "study_cards_dedup_key_key" ON "study_cards"("dedup_key");

-- CreateIndex
CREATE INDEX "study_cards_session_id_idx" ON "study_cards"("session_id");

-- CreateIndex
CREATE INDEX "study_cards_concept_id_idx" ON "study_cards"("concept_id");

-- CreateIndex
CREATE INDEX "card_states_user_id_due_idx" ON "card_states"("user_id", "due");

-- CreateIndex
CREATE INDEX "review_logs_user_id_card_id_reviewed_at_idx" ON "review_logs"("user_id", "card_id", "reviewed_at");

-- AddForeignKey
ALTER TABLE "card_states" ADD CONSTRAINT "card_states_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "study_cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_logs" ADD CONSTRAINT "review_logs_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "study_cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

