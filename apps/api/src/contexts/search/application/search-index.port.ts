import type { AccessScope } from '../../../shared-kernel/domain/access-scope';
import type { SearchHit } from '../domain/search';

export const SEARCH_INDEX = Symbol('SEARCH_INDEX');

export interface SearchFilter {
  readonly scope: AccessScope;
  readonly topicId?: string;
}

/**
 * The retrieval branches (PROJECT_PROPOSAL §5.5). Every query filters by the caller's category
 * scope inside SQL and searches current transcripts only. Each returns keys best first.
 */
export interface SearchIndex {
  /** Vector kNN over chunk embeddings (cosine, HNSW), above a minimum similarity. */
  semantic(vector: readonly number[], filter: SearchFilter, limit: number): Promise<string[]>;
  /** FTS: `simple` (technical tokens) OR Spanish-stemmed, with glossary expansion. */
  keyword(query: string, expanded: string, filter: SearchFilter, limit: number): Promise<string[]>;
  /** Exact normalized terms, then fuzzy (trigram) part numbers. */
  terms(terms: readonly string[], filter: SearchFilter, limit: number): Promise<string[]>;
  /** Session titles, plus segments of transcripts that are not chunked yet (Phase 1 behaviour). */
  titlesAndUnindexed(query: string, filter: SearchFilter, limit: number): Promise<string[]>;
  /** Loads hits for fused keys (unknown or no-longer-visible keys are dropped). */
  hits(keys: readonly string[], highlight: string, filter: SearchFilter): Promise<Map<string, Omit<SearchHit, 'rank' | 'matchedBy' | 'passage'> & { text: string }>>;
}

export const GLOSSARY = Symbol('GLOSSARY');

export interface Glossary {
  /** Synonyms for one folded word (lower case, no accents). */
  synonyms(word: string): Promise<readonly string[]>;
}
