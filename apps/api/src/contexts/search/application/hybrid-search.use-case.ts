import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared-kernel/application/clock.port';
import { accessScope, type Principal } from '../../identity/application';
import { EMBEDDING_PROVIDER, extractTerms, foldText, RERANKER, type EmbeddingProvider, type Reranker } from '../../knowledge/application';
import { expandQuery, normalizeQuery, QUERY_MIN, QueryTooShort, reciprocalRankFusion, type MatchKind, type RankedList, type SearchHit } from '../domain/search';
import { GLOSSARY, SEARCH_INDEX, type Glossary, type SearchFilter, type SearchIndex } from './search-index.port';

export const SEARCH_SETTINGS = Symbol('SEARCH_SETTINGS');

export interface SearchSettings {
  readonly queryTimeoutMs: number;
  readonly rerank: boolean;
}

export interface SearchResult {
  readonly query: string;
  /** Normalized electronics terms found in the query (part numbers, rails, quantities). */
  readonly terms: readonly string[];
  readonly hits: readonly SearchHit[];
  /** Branches that could not run (e.g. `semantic` while the ml-worker is down). */
  readonly degraded: readonly MatchKind[];
}

const BRANCH_LIMIT = 50;
/**
 * bge-reranker-v2-m3 on CPU (8 threads, ~360-token pairs): p50 2.8 s for 10 passages, 8.4 s for
 * 30, 15 s for 50 (docs/phase3-benchmarks.md). Only the fused top 10 is reranked, and only when
 * SEARCH_RERANK is on; interactive search stays fast by default.
 */
const RERANK_TOP = 10;

/**
 * Hybrid search (PROJECT_PROPOSAL §5.5): term normalization + glossary expansion, then vector kNN,
 * FTS (simple + Spanish) and exact/fuzzy terms, each filtered by the caller's category scope in
 * SQL, fused with RRF (k = 60), optionally reranked on CPU. If the ml-worker is slow or down the
 * semantic branch is skipped and the answer says so (`degraded`), it never fails the search.
 */
@Injectable()
export class HybridSearch {
  private readonly log = new Logger('HybridSearch');

  constructor(
    @Inject(SEARCH_INDEX) private readonly index: SearchIndex,
    @Inject(GLOSSARY) private readonly glossary: Glossary,
    @Inject(EMBEDDING_PROVIDER) private readonly embedder: EmbeddingProvider,
    @Inject(RERANKER) private readonly reranker: Reranker,
    @Inject(SEARCH_SETTINGS) private readonly settings: SearchSettings,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, input: { q: string; topicId?: string; limit: number }): Promise<SearchResult> {
    const query = normalizeQuery(input.q);
    if (query.length < QUERY_MIN) throw new QueryTooShort();
    const terms = extractTerms(query);
    const scope = accessScope(actor, 'content:read', this.clock.now());
    if (scope.kind === 'NONE') return { query, terms, hits: [], degraded: [] };
    const filter: SearchFilter = { scope, topicId: input.topicId };

    const words = [...new Set(query.split(' ').map((w) => foldText(w)).filter((w) => w.length >= 3))];
    const synonyms = new Map(await Promise.all(words.map(async (w) => [w, await this.glossary.synonyms(w)] as const)));
    const expanded = expandQuery(query, (word) => synonyms.get(foldText(word)) ?? []);

    const degraded: MatchKind[] = [];
    const semantic = this.embedder
      .embed([query], 'query', { timeoutMs: this.settings.queryTimeoutMs })
      .then(({ vectors }) => this.index.semantic(vectors[0]!, filter, BRANCH_LIMIT))
      .catch((error: unknown) => {
        degraded.push('semantic');
        this.log.warn(`semantic branch skipped: ${(error as Error).message}`);
        return [] as string[];
      });
    const [semanticKeys, keywordKeys, termKeys, titleKeys] = await Promise.all([
      semantic,
      this.index.keyword(query, expanded, filter, BRANCH_LIMIT),
      terms.length > 0 ? this.index.terms(terms, filter, 20) : Promise.resolve([]),
      this.index.titlesAndUnindexed(query, filter, 20),
    ]);
    const lists: RankedList[] = [
      { kind: 'semantic', keys: semanticKeys },
      { kind: 'keyword', keys: keywordKeys },
      { kind: 'term', keys: termKeys },
      { kind: 'title', keys: titleKeys },
    ];
    let fused = reciprocalRankFusion(lists);

    const window = fused.slice(0, input.limit);
    const details = await this.index.hits(
      window.map((f) => f.key),
      expanded,
      filter,
    );
    fused = window.filter((f) => details.has(f.key));

    if (this.settings.rerank && fused.length > 1) {
      try {
        const ranked = await this.reranker.rerank(
          query,
          fused.slice(0, RERANK_TOP).map((f) => ({ id: f.key, text: details.get(f.key)!.text.slice(0, 2_000) })),
          RERANK_TOP,
          { timeoutMs: this.settings.queryTimeoutMs },
        );
        const byKey = new Map(fused.map((f) => [f.key, f]));
        const reranked = ranked.map((r) => ({ ...byKey.get(r.id)!, score: r.score }));
        fused = [...reranked, ...fused.slice(RERANK_TOP)];
      } catch (error) {
        this.log.warn(`rerank skipped: ${(error as Error).message}`);
      }
    }

    const hits = fused.slice(0, input.limit).map((f): SearchHit => {
      const { text, ...hit } = details.get(f.key)!;
      return { ...hit, rank: f.score, matchedBy: f.matchedBy, passage: text.slice(0, 1_500) };
    });
    return { query, terms, hits, degraded };
  }
}
