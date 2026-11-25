-- Phase 3: knowledge (chunks, concepts, relations, measurements, glossary) and the AI gateway
-- audit tables (PROJECT_PROPOSAL §5.5, §5.6, §5.11, §7.2).


-- CreateEnum
CREATE TYPE "ConceptKind" AS ENUM ('COMPONENT', 'RAIL', 'SIGNAL', 'CIRCUIT_STAGE', 'TOPOLOGY', 'PROCEDURE', 'MEASUREMENT_POINT', 'FAILURE_MODE', 'TOOL', 'PRINCIPLE');

-- CreateEnum
CREATE TYPE "ConceptStatus" AS ENUM ('VERIFIED', 'UNVERIFIED', 'REJECTED', 'MERGED');

-- CreateEnum
CREATE TYPE "RelationType" AS ENUM ('PART_OF', 'POWERS', 'ENABLES', 'DRIVES', 'CONTROLS', 'FEEDS_BACK', 'PRECEDES', 'MEASURED_AT', 'FAILS_AS', 'DIAGNOSED_BY', 'SIMILAR_TO', 'IS_A');

-- CreateEnum
CREATE TYPE "ExtractionWindowStatus" AS ENUM ('DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "AiRunStatus" AS ENUM ('SUCCEEDED', 'INVALID_OUTPUT', 'FAILED');

-- CreateTable
CREATE TABLE "transcript_chunks" (
    "id" UUID NOT NULL,
    "transcript_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "topic_id" UUID NOT NULL,
    "category_path" ltree NOT NULL,
    "segment_from" INTEGER NOT NULL,
    "segment_to" INTEGER NOT NULL,
    "start_ms" INTEGER NOT NULL,
    "end_ms" INTEGER NOT NULL,
    "speaker" VARCHAR(32),
    "text" TEXT NOT NULL,
    "context_header" TEXT NOT NULL,
    "token_count" INTEGER NOT NULL,
    "terms" TEXT[],
    "terms_text" TEXT NOT NULL DEFAULT '',
    "measurements" JSONB NOT NULL DEFAULT '[]',
    "tsv" tsvector NOT NULL,
    "tsv_es" tsvector NOT NULL,
    "embedding" halfvec,
    "embedding_model" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "transcript_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concepts" (
    "id" UUID NOT NULL,
    "canonical_name" VARCHAR(160) NOT NULL,
    "name_key" VARCHAR(160) NOT NULL,
    "kind" "ConceptKind" NOT NULL,
    "definition" TEXT NOT NULL,
    "part_numbers" TEXT[],
    "status" "ConceptStatus" NOT NULL,
    "merged_into_id" UUID,
    "suggested_merge_id" UUID,
    "embedding" halfvec,
    "embedding_model" VARCHAR(64),
    "ai_run_id" UUID,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "concepts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concept_aliases" (
    "concept_id" UUID NOT NULL,
    "alias_key" VARCHAR(160) NOT NULL,
    "alias" VARCHAR(160) NOT NULL,
    CONSTRAINT "concept_aliases_pkey" PRIMARY KEY ("concept_id","alias_key")
);

-- CreateTable
CREATE TABLE "concept_mentions" (
    "id" UUID NOT NULL,
    "concept_id" UUID NOT NULL,
    "transcript_id" UUID NOT NULL,
    "chunk_id" UUID,
    "segment_from" INTEGER NOT NULL,
    "segment_to" INTEGER NOT NULL,
    "start_ms" INTEGER NOT NULL,
    "quote" TEXT NOT NULL,
    "grounding_score" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "concept_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concept_relations" (
    "id" UUID NOT NULL,
    "from_concept_id" UUID NOT NULL,
    "to_concept_id" UUID NOT NULL,
    "type" "RelationType" NOT NULL,
    "transcript_id" UUID NOT NULL,
    "evidence" JSONB NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "status" "ConceptStatus" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "concept_relations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "measurements" (
    "id" UUID NOT NULL,
    "concept_id" UUID,
    "transcript_id" UUID NOT NULL,
    "subject" VARCHAR(160) NOT NULL,
    "quantity" VARCHAR(32) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" VARCHAR(16) NOT NULL,
    "condition" VARCHAR(200),
    "segment_idx" INTEGER NOT NULL,
    "start_ms" INTEGER NOT NULL,
    CONSTRAINT "measurements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_windows" (
    "transcript_id" UUID NOT NULL,
    "window_idx" INTEGER NOT NULL,
    "prompt_version" VARCHAR(64) NOT NULL,
    "segment_from" INTEGER NOT NULL,
    "segment_to" INTEGER NOT NULL,
    "status" "ExtractionWindowStatus" NOT NULL,
    "output" JSONB,
    "ai_run_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "extraction_windows_pkey" PRIMARY KEY ("transcript_id","window_idx","prompt_version")
);

-- CreateTable
CREATE TABLE "glossary_terms" (
    "term_key" VARCHAR(80) NOT NULL,
    "canonical" VARCHAR(80) NOT NULL,
    "lang" VARCHAR(5) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    CONSTRAINT "glossary_terms_pkey" PRIMARY KEY ("term_key","canonical")
);

-- CreateTable
CREATE TABLE "ai_runs" (
    "id" UUID NOT NULL,
    "task" VARCHAR(32) NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "model_id" VARCHAR(120),
    "prompt_id" VARCHAR(80) NOT NULL,
    "prompt_version" VARCHAR(32) NOT NULL,
    "input_hash" CHAR(64) NOT NULL,
    "origin" VARCHAR(16) NOT NULL,
    "origin_user_id" UUID,
    "fallback_from" VARCHAR(32),
    "attempt" INTEGER NOT NULL,
    "repair" BOOLEAN NOT NULL DEFAULT false,
    "status" "AiRunStatus" NOT NULL,
    "error_class" VARCHAR(32),
    "latency_ms" INTEGER NOT NULL,
    "tokens_in" INTEGER,
    "tokens_out" INTEGER,
    "cost_usd" DOUBLE PRECISION,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_provider_usage_daily" (
    "provider" VARCHAR(32) NOT NULL,
    "day" DATE NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "rate_limited" INTEGER NOT NULL DEFAULT 0,
    "tokens_in" INTEGER NOT NULL DEFAULT 0,
    "tokens_out" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    CONSTRAINT "ai_provider_usage_daily_pkey" PRIMARY KEY ("provider","day")
);

-- CreateIndex
CREATE INDEX "transcript_chunks_session_id_idx" ON "transcript_chunks"("session_id");

-- CreateIndex
CREATE INDEX "transcript_chunks_category_path_idx" ON "transcript_chunks" USING GIST ("category_path");

-- CreateIndex
CREATE INDEX "transcript_chunks_tsv_idx" ON "transcript_chunks" USING GIN ("tsv");

-- CreateIndex
CREATE INDEX "transcript_chunks_tsv_es_idx" ON "transcript_chunks" USING GIN ("tsv_es");

-- CreateIndex
CREATE INDEX "transcript_chunks_terms_idx" ON "transcript_chunks" USING GIN ("terms");

-- CreateIndex
CREATE INDEX "transcript_chunks_terms_text_idx" ON "transcript_chunks" USING GIN ("terms_text" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "transcript_chunks_transcript_id_segment_from_segment_to_key" ON "transcript_chunks"("transcript_id", "segment_from", "segment_to");

-- CreateIndex
CREATE INDEX "concepts_status_idx" ON "concepts"("status");

-- CreateIndex
CREATE INDEX "concepts_name_key_kind_idx" ON "concepts"("name_key", "kind");

-- CreateIndex
CREATE INDEX "concept_aliases_alias_key_idx" ON "concept_aliases"("alias_key");

-- CreateIndex
CREATE INDEX "concept_mentions_concept_id_idx" ON "concept_mentions"("concept_id");

-- CreateIndex
CREATE INDEX "concept_mentions_transcript_id_idx" ON "concept_mentions"("transcript_id");

-- CreateIndex
CREATE INDEX "concept_relations_to_concept_id_idx" ON "concept_relations"("to_concept_id");

-- CreateIndex
CREATE INDEX "concept_relations_transcript_id_idx" ON "concept_relations"("transcript_id");

-- CreateIndex
CREATE UNIQUE INDEX "concept_relations_from_concept_id_to_concept_id_type_transc_key" ON "concept_relations"("from_concept_id", "to_concept_id", "type", "transcript_id");

-- CreateIndex
CREATE INDEX "measurements_concept_id_idx" ON "measurements"("concept_id");

-- CreateIndex
CREATE INDEX "measurements_transcript_id_idx" ON "measurements"("transcript_id");

-- CreateIndex
CREATE INDEX "glossary_terms_canonical_idx" ON "glossary_terms"("canonical");

-- CreateIndex
CREATE INDEX "ai_runs_created_at_idx" ON "ai_runs"("created_at");

-- CreateIndex
CREATE INDEX "ai_runs_provider_created_at_idx" ON "ai_runs"("provider", "created_at");

-- AddForeignKey
ALTER TABLE "transcript_chunks" ADD CONSTRAINT "transcript_chunks_transcript_id_fkey" FOREIGN KEY ("transcript_id") REFERENCES "transcripts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_aliases" ADD CONSTRAINT "concept_aliases_concept_id_fkey" FOREIGN KEY ("concept_id") REFERENCES "concepts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_mentions" ADD CONSTRAINT "concept_mentions_concept_id_fkey" FOREIGN KEY ("concept_id") REFERENCES "concepts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_mentions" ADD CONSTRAINT "concept_mentions_chunk_id_fkey" FOREIGN KEY ("chunk_id") REFERENCES "transcript_chunks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_relations" ADD CONSTRAINT "concept_relations_from_concept_id_fkey" FOREIGN KEY ("from_concept_id") REFERENCES "concepts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_relations" ADD CONSTRAINT "concept_relations_to_concept_id_fkey" FOREIGN KEY ("to_concept_id") REFERENCES "concepts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "measurements" ADD CONSTRAINT "measurements_concept_id_fkey" FOREIGN KEY ("concept_id") REFERENCES "concepts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_windows" ADD CONSTRAINT "extraction_windows_transcript_id_fkey" FOREIGN KEY ("transcript_id") REFERENCES "transcripts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Vector indexes (not expressible in schema.prisma). The columns are untyped `halfvec` and the
-- HNSW indexes use the expression `embedding::halfvec(1024)`: Prisma ignores expression indexes
-- (no false drift), and the cast rejects vectors of any other dimension on insert. Queries must
-- order by `embedding::halfvec(1024) <=> $q::halfvec(1024)` to use them. halfvec halves storage with
-- negligible recall loss; cosine distance on L2-normalized bge-m3 vectors.
CREATE INDEX "transcript_chunks_embedding_hnsw_idx" ON "transcript_chunks"
  USING hnsw (("embedding"::halfvec(1024)) halfvec_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX "concepts_embedding_hnsw_idx" ON "concepts"
  USING hnsw (("embedding"::halfvec(1024)) halfvec_cosine_ops) WITH (m = 16, ef_construction = 64);

-- Glossary seed: Spanish classroom words ↔ English datasheet words (FTS query expansion).
-- term_key is lower(unaccent(term)); both directions are stored.
INSERT INTO "glossary_terms" ("term_key", "canonical", "lang", "source") VALUES
  ('bobina', 'inductor', 'es', 'SEED'), ('inductor', 'bobina', 'en', 'SEED'),
  ('choke', 'bobina', 'en', 'SEED'), ('bobina', 'choke', 'es', 'SEED'),
  ('condensador', 'capacitor', 'es', 'SEED'), ('capacitor', 'condensador', 'en', 'SEED'),
  ('fase', 'phase', 'es', 'SEED'), ('phase', 'fase', 'en', 'SEED'),
  ('compuerta', 'gate', 'es', 'SEED'), ('gate', 'compuerta', 'en', 'SEED'),
  ('resistencia', 'resistor', 'es', 'SEED'), ('resistor', 'resistencia', 'en', 'SEED'),
  ('transistor', 'mosfet', 'es', 'SEED'),
  ('placa', 'motherboard', 'es', 'SEED'), ('motherboard', 'placa', 'en', 'SEED'),
  ('tarjeta', 'placa', 'es', 'SEED'),
  ('pista', 'trace', 'es', 'SEED'), ('trace', 'pista', 'en', 'SEED'),
  ('linea', 'rail', 'es', 'SEED'), ('rail', 'linea', 'en', 'SEED'),
  ('tension', 'voltaje', 'es', 'SEED'), ('voltaje', 'tension', 'es', 'SEED'),
  ('voltage', 'voltaje', 'en', 'SEED'), ('voltaje', 'voltage', 'es', 'SEED'),
  ('corriente', 'current', 'es', 'SEED'), ('current', 'corriente', 'en', 'SEED'),
  ('corto', 'short', 'es', 'SEED'), ('short', 'corto', 'en', 'SEED'),
  ('cortocircuito', 'corto', 'es', 'SEED'),
  ('tierra', 'ground', 'es', 'SEED'), ('ground', 'tierra', 'en', 'SEED'), ('gnd', 'tierra', 'en', 'SEED'),
  ('fuente', 'psu', 'es', 'SEED'), ('psu', 'fuente', 'en', 'SEED'),
  ('regulador', 'regulator', 'es', 'SEED'), ('regulator', 'regulador', 'en', 'SEED'),
  ('controlador', 'controller', 'es', 'SEED'), ('controller', 'controlador', 'en', 'SEED'),
  ('diodo', 'diode', 'es', 'SEED'), ('diode', 'diodo', 'en', 'SEED'),
  ('multimetro', 'multimeter', 'es', 'SEED'), ('multimeter', 'multimetro', 'en', 'SEED'),
  ('osciloscopio', 'oscilloscope', 'es', 'SEED'), ('oscilloscope', 'osciloscopio', 'en', 'SEED'),
  ('encendido', 'power-on', 'es', 'SEED'),
  ('secuencia', 'sequence', 'es', 'SEED'), ('sequence', 'secuencia', 'en', 'SEED');
