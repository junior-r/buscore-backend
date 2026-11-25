/** Public API of the knowledge context (used by ingestion and search). */
export { IndexTranscript, TranscriptNotFound } from './use-cases/index-transcript.use-case';
export { EnrichTranscript, EnrichmentDeferred, type EnrichmentOutcome } from './use-cases/enrich-transcript.use-case';
export { EMBEDDING_PROVIDER, RERANKER, MlWorkerUnavailable, type EmbeddingProvider, type Reranker } from './ports/knowledge.ports';
export { extractTerms } from '../domain/electronics-terms';
export { foldText } from '../domain/text-normalization';
export { groundEvidence, GROUNDING_THRESHOLD } from '../domain/grounding';
export { ConceptQueries } from './use-cases/concept.use-cases';
export type { ConceptSummary } from './ports/concept-read.port';
export { conceptExtractionSchema } from './extraction/concept-extraction.schema';
