import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { categoryScopeSql } from '../../../shared-kernel/infrastructure/prisma/category-scope.sql';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { Glossary, SearchFilter, SearchIndex } from '../application/search-index.port';
import { MARK_END, MARK_START, type SearchHit } from '../domain/search';

const HEADLINE = `StartSel=${MARK_START}, StopSel=${MARK_END}, MaxWords=35, MinWords=15, ShortWord=2, MaxFragments=1`;

type HitDetail = Omit<SearchHit, 'rank' | 'matchedBy' | 'passage'> & { text: string };

/**
 * Postgres implementation of the hybrid branches (PROJECT_PROPOSAL §5.5). Keys:
 * `c:<chunkId>` (chunk), `t:<sessionId>` (title), `s:<transcriptId>:<idx>` (segment of a
 * transcript that has no chunks yet). The RBAC predicate is inside every query (on the chunk's
 * denormalized `category_path`), and only current transcripts are searched.
 */
export class PostgresHybridIndex implements SearchIndex {
  constructor(
    private readonly prisma: PrismaService,
    /** bge-m3 cosine similarity below this is noise for lecture search (unrelated text ≈ 0.25–0.4). */
    private readonly minSimilarity: number,
  ) {}

  private chunkFilter(filter: SearchFilter): Prisma.Sql {
    const topic = filter.topicId ? Prisma.sql`ch.topic_id = ${filter.topicId}::uuid` : Prisma.sql`TRUE`;
    return Prisma.sql`${categoryScopeSql(Prisma.sql`ch.category_path`, filter.scope)} AND ${topic}`;
  }

  private sessionFilter(filter: SearchFilter): Prisma.Sql {
    const topic = filter.topicId ? Prisma.sql`s.topic_id = ${filter.topicId}::uuid` : Prisma.sql`TRUE`;
    return Prisma.sql`${categoryScopeSql(Prisma.sql`c.path`, filter.scope)} AND ${topic}`;
  }

  async semantic(vector: readonly number[], filter: SearchFilter, limit: number): Promise<string[]> {
    const literal = `[${vector.join(',')}]`;
    return this.prisma.inTransaction(async () => {
      // pgvector ≥ 0.8: keep scanning the HNSW graph when the RBAC filter removes candidates.
      await this.prisma.db.$executeRawUnsafe(`SET LOCAL hnsw.iterative_scan = 'relaxed_order'`);
      await this.prisma.db.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = 100`);
      const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
        SELECT id FROM (
          SELECT ch.id, ch.embedding::halfvec(1024) <=> ${literal}::halfvec(1024) AS distance
          FROM transcript_chunks ch
          JOIN session_timeline tl ON tl.transcript_id = ch.transcript_id
          JOIN class_sessions s ON s.id = tl.session_id
          WHERE ch.embedding IS NOT NULL AND ${this.chunkFilter(filter)}
          ORDER BY ch.embedding::halfvec(1024) <=> ${literal}::halfvec(1024)
          LIMIT ${limit}
        ) knn
        WHERE 1 - distance >= ${this.minSimilarity}
        ORDER BY distance`;
      return rows.map((r) => `c:${r.id}`);
    });
  }

  async keyword(query: string, expanded: string, filter: SearchFilter, limit: number): Promise<string[]> {
    const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
      WITH q AS (
        SELECT websearch_to_tsquery('simple', buscore_unaccent(${expanded})) AS qs,
               websearch_to_tsquery('spanish', buscore_unaccent(${expanded})) AS qe,
               websearch_to_tsquery('simple', buscore_unaccent(${query})) AS exact
      )
      SELECT ch.id FROM q, transcript_chunks ch
      JOIN session_timeline tl ON tl.transcript_id = ch.transcript_id
      JOIN class_sessions s ON s.id = tl.session_id
      WHERE (ch.tsv @@ q.qs OR ch.tsv_es @@ q.qe) AND ${this.chunkFilter(filter)}
      -- The user's own words weigh more than glossary synonyms.
      ORDER BY 2 * ts_rank_cd(ch.tsv, q.exact) + ts_rank_cd(ch.tsv, q.qs) + ts_rank_cd(ch.tsv_es, q.qe) DESC, ch.id
      LIMIT ${limit}`;
    return rows.map((r) => `c:${r.id}`);
  }

  async terms(terms: readonly string[], filter: SearchFilter, limit: number): Promise<string[]> {
    const list = [...terms];
    return this.prisma.inTransaction(async () => {
      // Fuzzy part numbers: IRF3250 still finds IRF3205 (word similarity on the terms text).
      await this.prisma.db.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = 0.5`);
      const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
        SELECT ch.id FROM transcript_chunks ch
        JOIN session_timeline tl ON tl.transcript_id = ch.transcript_id
        JOIN class_sessions s ON s.id = tl.session_id
        WHERE (ch.terms && ${list}::text[] OR EXISTS (SELECT 1 FROM unnest(${list}::text[]) qt WHERE length(qt) >= 4 AND qt <% ch.terms_text))
          AND ${this.chunkFilter(filter)}
        ORDER BY cardinality(ARRAY(SELECT unnest(ch.terms) INTERSECT SELECT unnest(${list}::text[]))) DESC,
                 (SELECT max(word_similarity(qt, ch.terms_text)) FROM unnest(${list}::text[]) qt) DESC, ch.id
        LIMIT ${limit}`;
      return rows.map((r) => `c:${r.id}`);
    });
  }

  async titlesAndUnindexed(query: string, filter: SearchFilter, limit: number): Promise<string[]> {
    const rows = await this.prisma.db.$queryRaw<{ key: string }[]>`
      WITH q AS (SELECT websearch_to_tsquery('spanish', buscore_unaccent(${query})) AS query)
      SELECT key FROM (
        SELECT 't:' || s.id AS key, ts_rank_cd(to_tsvector('spanish', buscore_unaccent(s.title)), q.query) * 2 AS rank
        FROM q, class_sessions s JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
        WHERE to_tsvector('spanish', buscore_unaccent(s.title)) @@ q.query AND ${this.sessionFilter(filter)}
        UNION ALL
        SELECT 's:' || g.transcript_id || ':' || g.idx, ts_rank_cd(to_tsvector('spanish', buscore_unaccent(g.text)), q.query)
        FROM q, class_sessions s JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
        JOIN session_timeline tl ON tl.session_id = s.id
        JOIN transcript_segments g ON g.transcript_id = tl.transcript_id
        WHERE NOT EXISTS (SELECT 1 FROM transcript_chunks ch WHERE ch.transcript_id = tl.transcript_id)
          AND to_tsvector('spanish', buscore_unaccent(g.text)) @@ q.query AND ${this.sessionFilter(filter)}
      ) hits
      ORDER BY rank DESC, key
      LIMIT ${limit}`;
    return rows.map((r) => r.key);
  }

  async hits(keys: readonly string[], highlight: string, filter: SearchFilter): Promise<Map<string, HitDetail>> {
    const chunkIds = keys.filter((k) => k.startsWith('c:')).map((k) => k.slice(2));
    const sessionIds = keys.filter((k) => k.startsWith('t:')).map((k) => k.slice(2));
    const segments = keys.filter((k) => k.startsWith('s:')).map((k) => k.slice(2).split(':') as [string, string]);
    const out = new Map<string, HitDetail>();
    const q = Prisma.sql`websearch_to_tsquery('simple', buscore_unaccent(${highlight}))`;

    if (chunkIds.length > 0) {
      const rows = await this.prisma.db.$queryRaw<{ id: string; session_id: string; title: string; topic_id: string; topic_name: string; segment_from: number; segment_to: number; start_ms: number; end_ms: number; speaker: string | null; text: string; snippet: string }[]>`
        SELECT ch.id, s.id AS session_id, s.title, t.id AS topic_id, t.name AS topic_name, ch.segment_from, ch.segment_to,
               ch.start_ms + tl.offset_ms AS start_ms, ch.end_ms + tl.offset_ms AS end_ms, ch.speaker, ch.text, ts_headline('simple', ch.text, ${q}, ${HEADLINE}) AS snippet
        FROM transcript_chunks ch
        JOIN session_timeline tl ON tl.transcript_id = ch.transcript_id
        JOIN class_sessions s ON s.id = tl.session_id
        JOIN topics t ON t.id = s.topic_id
        WHERE ch.id = ANY (${chunkIds}::uuid[]) AND ${this.chunkFilter(filter)}`;
      for (const r of rows) {
        out.set(`c:${r.id}`, {
          sessionId: r.session_id,
          sessionTitle: r.title,
          topic: { id: r.topic_id, name: r.topic_name },
          chunkId: r.id,
          segment: { idx: r.segment_from, startMs: r.start_ms, endMs: r.end_ms, speaker: r.speaker },
          segmentTo: r.segment_to,
          snippet: r.snippet,
          text: r.text,
        });
      }
    }
    if (sessionIds.length > 0) {
      const rows = await this.prisma.db.$queryRaw<{ id: string; title: string; topic_id: string; topic_name: string; snippet: string }[]>`
        SELECT s.id, s.title, t.id AS topic_id, t.name AS topic_name,
               ts_headline('spanish', s.title, websearch_to_tsquery('spanish', buscore_unaccent(${highlight})), ${HEADLINE}) AS snippet
        FROM class_sessions s JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
        WHERE s.id = ANY (${sessionIds}::uuid[]) AND ${this.sessionFilter(filter)}`;
      for (const r of rows) {
        out.set(`t:${r.id}`, { sessionId: r.id, sessionTitle: r.title, topic: { id: r.topic_id, name: r.topic_name }, chunkId: null, segment: null, segmentTo: null, snippet: r.snippet, text: r.title });
      }
    }
    for (const [transcriptId, idx] of segments) {
      const rows = await this.prisma.db.$queryRaw<{ session_id: string; title: string; topic_id: string; topic_name: string; idx: number; start_ms: number; end_ms: number; speaker: string | null; text: string; snippet: string }[]>`
        SELECT s.id AS session_id, s.title, t.id AS topic_id, t.name AS topic_name, g.idx, g.start_ms + tl.offset_ms AS start_ms, g.end_ms + tl.offset_ms AS end_ms, g.speaker, g.text,
               ts_headline('spanish', g.text, websearch_to_tsquery('spanish', buscore_unaccent(${highlight})), ${HEADLINE}) AS snippet
        FROM transcript_segments g
        JOIN session_timeline tl ON tl.transcript_id = g.transcript_id
        JOIN class_sessions s ON s.id = tl.session_id
        JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
        WHERE g.transcript_id = ${transcriptId}::uuid AND g.idx = ${Number(idx)} AND ${this.sessionFilter(filter)}`;
      const r = rows[0];
      if (r) {
        out.set(`s:${transcriptId}:${idx}`, {
          sessionId: r.session_id,
          sessionTitle: r.title,
          topic: { id: r.topic_id, name: r.topic_name },
          chunkId: null,
          segment: { idx: r.idx, startMs: r.start_ms, endMs: r.end_ms, speaker: r.speaker },
          segmentTo: r.idx,
          snippet: r.snippet,
          text: r.text,
        });
      }
    }
    return out;
  }
}

/** Glossary synonyms (`glossary_terms`: hand seed + verified concept aliases), cached for 1 minute. */
@Injectable()
export class PrismaGlossary implements Glossary {
  private cache: { at: number; map: Map<string, string[]> } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async synonyms(word: string): Promise<readonly string[]> {
    if (!this.cache || Date.now() - this.cache.at > 60_000) {
      const rows = await this.prisma.db.glossaryTerm.findMany({ select: { termKey: true, canonical: true } });
      const map = new Map<string, string[]>();
      for (const r of rows) map.set(r.termKey, [...(map.get(r.termKey) ?? []), r.canonical]);
      this.cache = { at: Date.now(), map };
    }
    return this.cache.map.get(word) ?? [];
  }
}
