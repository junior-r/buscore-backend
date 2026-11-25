-- Phase 1: full-text search over transcripts and session titles (PROJECT_PROPOSAL §5.5, lexical
-- part; vectors and part-number trigrams arrive in Phase 3).

-- unaccent() is STABLE, so it cannot appear in an index expression. This wrapper pins the
-- dictionary and is safe to mark IMMUTABLE ("diodo" matches "díodo", "señal" matches "senal").
CREATE OR REPLACE FUNCTION buscore_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- Spanish stemming (classes are in Spanish; English part names stay as plain tokens).
-- Queries must use the same expression to hit these indexes.
CREATE INDEX "transcript_segments_fts_idx" ON "transcript_segments"
  USING GIN (to_tsvector('spanish', buscore_unaccent("text")));
CREATE INDEX "class_sessions_title_fts_idx" ON "class_sessions"
  USING GIN (to_tsvector('spanish', buscore_unaccent("title")));
