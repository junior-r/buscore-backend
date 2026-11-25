import { Inject, Injectable, Logger } from '@nestjs/common';
import { extractTerms } from '../../domain/electronics-terms';
import { extractQuantities } from '../../domain/quantities';
import { CHUNK_STORE, EMBEDDING_PROVIDER, TEXT_CHUNKER, TRANSCRIPT_SOURCE, type ChunkStore, type EmbeddingProvider, type TextChunker, type TranscriptForKnowledge, type TranscriptSource } from '../ports/knowledge.ports';

/** Embedding batch per ml-worker call (the worker batches 16 internally). */
const EMBED_BATCH = 32;

export class TranscriptNotFound extends Error {
  constructor(audioJobId: string, attempt: number) {
    super(`no transcript for audio job ${audioJobId} attempt ${attempt}`);
    this.name = 'TranscriptNotFound';
  }
}

/** "[Electrónica > Placas > Fuentes > Clase VRM, 2026-11-20]" (PROJECT_PROPOSAL §5.5 step 2). */
export function contextHeader(t: Pick<TranscriptForKnowledge, 'categoryNames' | 'topicName' | 'sessionTitle' | 'heldOn'>): string {
  const date = t.heldOn ? `, ${t.heldOn.toISOString().slice(0, 10)}` : '';
  return `[${[...t.categoryNames, t.topicName, t.sessionTitle].join(' > ')}${date}]`;
}

/**
 * Indexing step (PROJECT_PROPOSAL §5.5): segment-aligned chunks (ml-worker tokenizer), contextual
 * header, electronics terms and quantities, tsvectors (in SQL), then CPU bge-m3 embeddings.
 * Idempotent: chunks are upserted by segment range and embeddings are only computed when missing,
 * so a retry after an ml-worker outage continues where it stopped. Chunks are stored before the
 * embeddings, so the lecture is keyword-searchable even while embedding is still pending.
 */
@Injectable()
export class IndexTranscript {
  private readonly log = new Logger('IndexTranscript');

  constructor(
    @Inject(TRANSCRIPT_SOURCE) private readonly source: TranscriptSource,
    @Inject(TEXT_CHUNKER) private readonly chunker: TextChunker,
    @Inject(EMBEDDING_PROVIDER) private readonly embedder: EmbeddingProvider,
    @Inject(CHUNK_STORE) private readonly chunks: ChunkStore,
  ) {}

  async execute(audioJobId: string, attempt: number): Promise<{ transcriptId: string; chunks: number; embedded: number }> {
    const t = await this.source.forJob(audioJobId, attempt);
    if (!t) throw new TranscriptNotFound(audioJobId, attempt);

    const header = contextHeader(t);
    const drafts = await this.chunker.chunk(t.segments);
    const stored = await this.chunks.replace(
      t,
      drafts.map((d) => ({ ...d, contextHeader: header, terms: extractTerms(d.text), measurements: extractQuantities(d.text) })),
    );

    const pending = stored.filter((c) => !c.hasEmbedding);
    for (let i = 0; i < pending.length; i += EMBED_BATCH) {
      const batch = pending.slice(i, i + EMBED_BATCH);
      const { model, vectors } = await this.embedder.embed(
        batch.map((c) => `${c.contextHeader} ${c.text}`),
        'document',
      );
      await this.chunks.setEmbeddings(
        batch.map((c, j) => ({ id: c.id, vector: vectors[j]! })),
        model,
      );
    }
    this.log.log(`indexed transcript ${t.transcriptId}: ${stored.length} chunks, ${pending.length} embedded`);
    return { transcriptId: t.transcriptId, chunks: stored.length, embedded: pending.length };
  }
}
