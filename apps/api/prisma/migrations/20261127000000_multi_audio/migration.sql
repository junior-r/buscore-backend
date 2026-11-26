-- Multi-audio class sessions (case 1): ordered audio assets, one current transcript per asset,
-- one concatenated class audio, and offsets computed on read (session_timeline) so reordering
-- never reindexes chunks, mentions, measurements or cards.

ALTER TABLE "audio_assets"
  ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "current_transcript_id" UUID;

ALTER TABLE "audio_assets"
  ADD CONSTRAINT "audio_assets_current_transcript_id_fkey"
  FOREIGN KEY ("current_transcript_id") REFERENCES "transcripts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Order existing assets by upload time.
UPDATE "audio_assets" a SET "position" = x.rn
FROM (SELECT id, (row_number() OVER (PARTITION BY session_id ORDER BY created_at, id) - 1)::int AS rn FROM "audio_assets") x
WHERE x.id = a.id;

-- Move the session's current transcript to the asset it was made from.
UPDATE "audio_assets" a SET "current_transcript_id" = s."current_transcript_id"
FROM "class_sessions" s, "transcripts" t, "audio_jobs" j
WHERE s.id = a.session_id AND t.id = s."current_transcript_id" AND j.id = t.audio_job_id AND j.asset_id = a.id;

CREATE INDEX "audio_assets_session_id_position_idx" ON "audio_assets"("session_id", "position");

ALTER TABLE "class_sessions"
  ADD COLUMN "timeline_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "playback_path" TEXT,
  ADD COLUMN "peaks_path" TEXT,
  ADD COLUMN "media_version" INTEGER NOT NULL DEFAULT -1,
  ADD COLUMN "media_requested" INTEGER NOT NULL DEFAULT 0;

-- Sessions so far have one audio: their class audio is that asset's playback file.
UPDATE "class_sessions" s SET "playback_path" = a."playback_path", "peaks_path" = a."peaks_path", "media_version" = 0
FROM "audio_assets" a
WHERE a.session_id = s.id AND a."playback_path" IS NOT NULL
  AND (SELECT count(*) FROM "audio_assets" b WHERE b.session_id = s.id) = 1;

ALTER TABLE "class_sessions" DROP COLUMN "current_transcript_id";

-- Cards keep their quote time relative to the transcript it came from.
ALTER TABLE "study_cards" ADD COLUMN "quote_transcript_id" UUID;
UPDATE "study_cards" c SET "quote_transcript_id" = a."current_transcript_id"
FROM "audio_assets" a
WHERE a.session_id = c.session_id AND a."current_transcript_id" IS NOT NULL
  AND (SELECT count(*) FROM "audio_assets" b WHERE b.session_id = c.session_id) = 1;
ALTER TABLE "study_cards"
  ADD CONSTRAINT "study_cards_quote_transcript_id_fkey"
  FOREIGN KEY ("quote_transcript_id") REFERENCES "transcripts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Global timeline: each asset's current transcript and where it starts in the class audio
-- (sum of the durations before it). Read paths add offset_ms to per-transcript times.
CREATE VIEW "session_timeline" AS
SELECT a.session_id,
       a.id AS asset_id,
       a.position,
       a.current_transcript_id AS transcript_id,
       COALESCE(round(1000 * sum(COALESCE(a.duration_sec, 0)) OVER (
         PARTITION BY a.session_id ORDER BY a.position, a.id
         ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)), 0)::int AS offset_ms,
       round(1000 * COALESCE(a.duration_sec, 0))::int AS duration_ms
FROM "audio_assets" a;
