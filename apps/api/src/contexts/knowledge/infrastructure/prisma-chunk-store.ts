import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { ChunkStore, NewChunk, StoredChunk, TranscriptForKnowledge } from '../application/ports/knowledge.ports';

interface ChunkRow {
  id: string;
  segment_from: number;
  segment_to: number;
  text: string;
  context_header: string;
  has_embedding: boolean;
}

const toStored = (r: ChunkRow): StoredChunk => ({ id: r.id, segmentFrom: r.segment_from, segmentTo: r.segment_to, text: r.text, contextHeader: r.context_header, hasEmbedding: r.has_embedding });

/** pgvector literal; values are finite numbers validated by the ml-worker client. */
export const vectorLiteral = (v: readonly number[]): string => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(',')}]`;

/**
 * transcript_chunks writer. tsvectors use the same expressions as the search queries:
 * `simple` keeps technical tokens intact (IRF3205, slp_s3), `spanish` stems natural language;
 * both over `buscore_unaccent` (accent-insensitive). Header + terms are indexed with the text.
 */
@Injectable()
export class PrismaChunkStore implements ChunkStore {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async replace(t: Pick<TranscriptForKnowledge, 'transcriptId' | 'sessionId' | 'topicId' | 'categoryPath'>, chunks: readonly NewChunk[]): Promise<StoredChunk[]> {
    return this.prisma.inTransaction(async () => {
      const keep: Prisma.Sql[] = [];
      for (const c of chunks) {
        const terms = [...c.terms];
        const doc = `${c.contextHeader} ${c.text} ${terms.join(' ')}`;
        await this.prisma.db.$executeRaw`
          INSERT INTO transcript_chunks (id, transcript_id, session_id, topic_id, category_path, segment_from, segment_to,
                                         start_ms, end_ms, speaker, text, context_header, token_count, terms, terms_text,
                                         measurements, tsv, tsv_es)
          VALUES (${this.ids.next()}::uuid, ${t.transcriptId}::uuid, ${t.sessionId}::uuid, ${t.topicId}::uuid, ${t.categoryPath}::ltree,
                  ${c.segmentFrom}, ${c.segmentTo}, ${c.startMs}, ${c.endMs}, ${c.speaker}, ${c.text}, ${c.contextHeader}, ${c.tokenCount},
                  ${terms}::text[], ${terms.join(' ')}, ${JSON.stringify(c.measurements)}::jsonb,
                  to_tsvector('simple', buscore_unaccent(${doc})), to_tsvector('spanish', buscore_unaccent(${doc})))
          ON CONFLICT (transcript_id, segment_from, segment_to) DO UPDATE SET
            session_id = EXCLUDED.session_id, topic_id = EXCLUDED.topic_id, category_path = EXCLUDED.category_path,
            start_ms = EXCLUDED.start_ms, end_ms = EXCLUDED.end_ms, speaker = EXCLUDED.speaker,
            token_count = EXCLUDED.token_count, terms = EXCLUDED.terms, terms_text = EXCLUDED.terms_text,
            measurements = EXCLUDED.measurements, tsv = EXCLUDED.tsv, tsv_es = EXCLUDED.tsv_es,
            -- A changed text or header needs a new embedding.
            embedding = CASE WHEN transcript_chunks.text = EXCLUDED.text AND transcript_chunks.context_header = EXCLUDED.context_header
                             THEN transcript_chunks.embedding END,
            text = EXCLUDED.text, context_header = EXCLUDED.context_header`;
        keep.push(Prisma.sql`(${c.segmentFrom}, ${c.segmentTo})`);
      }
      if (keep.length > 0) {
        await this.prisma.db.$executeRaw`
          DELETE FROM transcript_chunks WHERE transcript_id = ${t.transcriptId}::uuid
            AND (segment_from, segment_to) NOT IN (${Prisma.join(keep)})`;
      } else {
        await this.prisma.db.$executeRaw`DELETE FROM transcript_chunks WHERE transcript_id = ${t.transcriptId}::uuid`;
      }
      return this.list(t.transcriptId);
    });
  }

  async setEmbeddings(items: readonly { id: string; vector: readonly number[] }[], model: string): Promise<void> {
    await this.prisma.inTransaction(async () => {
      for (const item of items) {
        // The cast to halfvec(1024) rejects any other dimension.
        await this.prisma.db.$executeRaw`
          UPDATE transcript_chunks SET embedding = ${vectorLiteral(item.vector)}::halfvec(1024), embedding_model = ${model}
          WHERE id = ${item.id}::uuid`;
      }
    });
  }

  async list(transcriptId: string): Promise<StoredChunk[]> {
    const rows = await this.prisma.db.$queryRaw<ChunkRow[]>`
      SELECT id, segment_from, segment_to, text, context_header, embedding IS NOT NULL AS has_embedding
      FROM transcript_chunks WHERE transcript_id = ${transcriptId}::uuid ORDER BY segment_from`;
    return rows.map(toStored);
  }
}
