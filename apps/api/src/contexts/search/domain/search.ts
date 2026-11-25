import { DomainError } from '../../../shared-kernel/domain/domain-error';

/** Highlight markers inside snippets (Unicode private-use, never in transcript text). */
export const MARK_START = '\uE000';
export const MARK_END = '\uE001';

/** Which retrieval branch found a hit (PROJECT_PROPOSAL §5.5 query pipeline). */
export type MatchKind = 'semantic' | 'keyword' | 'term' | 'title';

export interface SearchHit {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly topic: { readonly id: string; readonly name: string };
  /** The chunk that matched; null for a title match or a not-yet-indexed transcript segment. */
  readonly chunkId: string | null;
  /** null for a match on the session title. */
  readonly segment: { readonly idx: number; readonly startMs: number; readonly endMs: number; readonly speaker: string | null } | null;
  readonly segmentTo: number | null;
  readonly snippet: string;
  /** Fused score (RRF, or the reranker's when enabled): higher is better. */
  readonly rank: number;
  readonly matchedBy: readonly MatchKind[];
  /** Full passage text (≤ 1 500 chars) for grounded answers; not part of the search API response. */
  readonly passage: string;
}

export const QUERY_MIN = 2;
export const QUERY_MAX = 200;

/** Trims, collapses whitespace and strips the private-use markers so they cannot be injected. */
export function normalizeQuery(raw: string): string {
  return raw.replace(/[\uE000\uE001]/g, '').replace(/\s+/g, ' ').trim().slice(0, QUERY_MAX);
}

export class QueryTooShort extends DomainError {
  readonly code = 'QUERY_TOO_SHORT';
  readonly kind = 'INVALID' as const;
  constructor() {
    super(`Search needs at least ${QUERY_MIN} characters`);
  }
}

/** RRF constant (PROJECT_PROPOSAL §5.5): k = 60. */
export const RRF_K = 60;

export interface RankedList {
  readonly kind: MatchKind;
  /** Best first. Keys identify a result across lists (chunk id, or a title/segment key). */
  readonly keys: readonly string[];
}

export interface Fused {
  readonly key: string;
  readonly score: number;
  readonly matchedBy: MatchKind[];
}

/**
 * Reciprocal Rank Fusion: score(d) = Σ 1 / (k + rank_i(d)) over the lists that contain d (rank
 * from 1). Robust to the different score scales of cosine distance, ts_rank and trigram
 * similarity, which is why it fuses the three branches. Ties keep first-seen order.
 */
export function reciprocalRankFusion(lists: readonly RankedList[], k = RRF_K): Fused[] {
  const fused = new Map<string, { score: number; matchedBy: Set<MatchKind>; first: number }>();
  let seen = 0;
  for (const list of lists) {
    list.keys.forEach((key, i) => {
      const entry = fused.get(key) ?? { score: 0, matchedBy: new Set<MatchKind>(), first: seen++ };
      entry.score += 1 / (k + i + 1);
      entry.matchedBy.add(list.kind);
      fused.set(key, entry);
    });
  }
  return [...fused.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[1].first - b[1].first)
    .map(([key, e]) => ({ key, score: e.score, matchedBy: [...e.matchedBy] }));
}

/**
 * Glossary expansion for web-search syntax: each word with known synonyms becomes
 * "(word OR synonym…)", so "bobina caliente" also finds "inductor". Quoted phrases and operators
 * are left untouched.
 */
export function expandQuery(query: string, synonyms: (word: string) => readonly string[]): string {
  if (query.includes('"')) return query;
  return query
    .split(' ')
    .map((word) => {
      if (word === 'OR' || word.startsWith('-')) return word;
      const alternatives = [...new Set(synonyms(word))].filter((s) => s !== word.toLowerCase());
      return alternatives.length > 0 ? [word, ...alternatives].join(' OR ') : word;
    })
    .join(' ');
}
