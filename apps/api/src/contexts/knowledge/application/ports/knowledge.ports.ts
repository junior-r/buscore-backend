import type { ConceptKind, ConceptStatus, RelationType } from '../../domain/concept';
import type { Quantity } from '../../domain/quantities';

// ---- ml-worker (CPU) ------------------------------------------------------------------------

export const TEXT_CHUNKER = Symbol('TEXT_CHUNKER');
export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');
export const RERANKER = Symbol('RERANKER');

export interface SegmentInput {
  readonly idx: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly speaker: string | null;
  readonly text: string;
}

export interface ChunkDraft {
  readonly segmentFrom: number;
  readonly segmentTo: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly speaker: string | null;
  readonly text: string;
  readonly tokenCount: number;
}

/** Segment-aligned, tokenizer-aware chunking (ml-worker `/v1/chunk`, bge-m3 tokenizer). */
export interface TextChunker {
  chunk(segments: readonly SegmentInput[]): Promise<ChunkDraft[]>;
}

/** bge-m3 on CPU (PROJECT_PROPOSAL §5.1). Vectors are L2-normalized. */
export interface EmbeddingProvider {
  readonly dimensions: number;
  embed(texts: readonly string[], purpose: 'document' | 'query', options?: { timeoutMs?: number }): Promise<{ model: string; vectors: number[][] }>;
}

export interface Reranker {
  rerank(query: string, docs: readonly { id: string; text: string }[], topK: number, options?: { timeoutMs?: number }): Promise<{ id: string; score: number }[]>;
}

/** ml-worker unreachable or failing: indexing retries later; search drops the vector branch. */
export class MlWorkerUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MlWorkerUnavailable';
  }
}

// ---- Transcripts as knowledge sees them ------------------------------------------------------

export const TRANSCRIPT_SOURCE = Symbol('TRANSCRIPT_SOURCE');

export interface TranscriptForKnowledge {
  readonly transcriptId: string;
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly heldOn: Date | null;
  readonly topicId: string;
  readonly topicName: string;
  /** ltree path of the session's category (denormalized into chunks for RBAC filters). */
  readonly categoryPath: string;
  /** Category names from the root, for the contextual header. */
  readonly categoryNames: readonly string[];
  /** The session belongs to the system owner: pipeline runs as SYSTEM (claude-cli allowed). */
  readonly ownedBySystemOwner: boolean;
  readonly ownerId: string;
  /** `categories.external_ai_allowed` resolved through the tree (null = inherit, root = true). */
  readonly externalAiAllowed: boolean;
  readonly segments: readonly SegmentInput[];
}

export interface TranscriptSource {
  /** The transcript stored for (audioJob, attempt), or null when it does not exist (yet). */
  forJob(audioJobId: string, attempt: number): Promise<TranscriptForKnowledge | null>;
}

// ---- Chunks ----------------------------------------------------------------------------------

export const CHUNK_STORE = Symbol('CHUNK_STORE');

export interface NewChunk extends ChunkDraft {
  readonly contextHeader: string;
  readonly terms: readonly string[];
  readonly measurements: readonly Quantity[];
}

export interface StoredChunk {
  readonly id: string;
  readonly segmentFrom: number;
  readonly segmentTo: number;
  readonly text: string;
  readonly contextHeader: string;
  readonly hasEmbedding: boolean;
}

export interface ChunkStore {
  /**
   * Upserts the chunks of a transcript by (transcript, segment range), so ids stay stable when
   * re-indexing; removes chunks that are no longer produced. tsvectors are computed in SQL.
   */
  replace(transcript: Pick<TranscriptForKnowledge, 'transcriptId' | 'sessionId' | 'topicId' | 'categoryPath'>, chunks: readonly NewChunk[]): Promise<StoredChunk[]>;
  setEmbeddings(items: readonly { id: string; vector: readonly number[] }[], model: string): Promise<void>;
  list(transcriptId: string): Promise<StoredChunk[]>;
}

// ---- Extraction windows ----------------------------------------------------------------------

export const EXTRACTION_WINDOWS = Symbol('EXTRACTION_WINDOWS');

export interface StoredWindow {
  readonly windowIdx: number;
  readonly segmentFrom: number;
  readonly segmentTo: number;
  readonly status: 'DONE' | 'FAILED';
  readonly output: unknown;
  readonly aiRunId: string | null;
}

export interface ExtractionWindows {
  list(transcriptId: string, promptVersion: string): Promise<StoredWindow[]>;
  save(transcriptId: string, promptVersion: string, window: StoredWindow): Promise<void>;
}

// ---- Concepts --------------------------------------------------------------------------------

export const CONCEPT_STORE = Symbol('CONCEPT_STORE');

export interface ConceptRef {
  readonly id: string;
  readonly status: ConceptStatus;
  readonly reviewed: boolean;
}

export interface ConceptWrite {
  /** Existing id (attach) or a new UUIDv7. */
  readonly id: string;
  readonly isNew: boolean;
  readonly canonicalName: string;
  readonly nameKey: string;
  readonly kind: ConceptKind;
  readonly definition: string;
  readonly partNumbers: readonly string[];
  readonly aliases: readonly { readonly alias: string; readonly aliasKey: string }[];
  readonly status: ConceptStatus;
  readonly suggestedMergeId: string | null;
  readonly embedding: readonly number[] | null;
  readonly embeddingModel: string | null;
  readonly aiRunId: string | null;
}

export interface MentionWrite {
  readonly id: string;
  readonly conceptId: string;
  readonly chunkId: string | null;
  readonly segmentFrom: number;
  readonly segmentTo: number;
  readonly startMs: number;
  readonly quote: string;
  readonly groundingScore: number;
}

export interface RelationWrite {
  readonly id: string;
  readonly fromConceptId: string;
  readonly toConceptId: string;
  readonly type: RelationType;
  readonly evidence: readonly { segmentFrom: number; segmentTo: number; quote: string; score: number }[];
  readonly confidence: number;
  readonly status: ConceptStatus;
}

export interface MeasurementWrite {
  readonly id: string;
  readonly conceptId: string | null;
  readonly subject: string;
  readonly quantity: string;
  readonly value: number;
  readonly unit: string;
  readonly condition: string | null;
  readonly segmentIdx: number;
  readonly startMs: number;
}

export interface ConceptStore {
  /** Live concept (not MERGED) with this name key and kind; follows merges. */
  byName(nameKey: string, kind: ConceptKind): Promise<ConceptRef | null>;
  byAlias(aliasKeys: readonly string[], kind: ConceptKind): Promise<ConceptRef | null>;
  /** Most similar live concept of the same kind (cosine similarity). */
  nearest(embedding: readonly number[], kind: ConceptKind): Promise<{ id: string; similarity: number } | null>;
  get(id: string): Promise<ConceptRef | null>;
  /**
   * One transaction: replaces everything this transcript contributed (mentions, relations,
   * measurements), upserts the concepts, and deletes concepts left without any mention that the
   * owner never reviewed. Re-running enrichment is therefore idempotent.
   */
  applyTranscript(transcriptId: string, plan: { concepts: ConceptWrite[]; mentions: MentionWrite[]; relations: RelationWrite[]; measurements: MeasurementWrite[] }): Promise<void>;
}
