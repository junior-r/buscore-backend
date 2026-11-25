import { foldText } from './text-normalization';

/**
 * Glossary extension from verified concepts (PROJECT_PROPOSAL §5.5 step 4: "extended
 * automatically by concept aliases"). Search expands one query word at a time, so only names that
 * fold to a single safe token become synonyms: "Inductor" + aliases "bobina", "choke" gives
 * inductor ↔ bobina ↔ choke. Multi-word names, numbers, stop words and very short tokens are
 * ignored, so a noisy alias cannot hijack common words.
 */
const TOKEN = /^[a-z][a-z0-9#-]{2,39}$/;
const STOP_WORDS = new Set([
  'que', 'los', 'las', 'del', 'con', 'por', 'para', 'una', 'uno', 'como', 'esta', 'este', 'eso', 'ese', 'muy', 'mas', 'sin', 'son',
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'not', 'are', 'its', 'into', 'out', 'off', 'one', 'two',
]);
/** A concept with many single-word aliases is suspicious: keep the first few only. */
const MAX_TOKENS = 6;

export interface GlossaryPair {
  /** Folded word as typed in a query. */
  readonly termKey: string;
  /** Folded synonym added to the query with OR. */
  readonly canonical: string;
}

export function singleToken(name: string): string | null {
  const folded = foldText(name);
  if (folded.includes(' ') || !TOKEN.test(folded) || STOP_WORDS.has(folded)) return null;
  return folded;
}

/** Every ordered pair of distinct safe tokens among the concept's name and aliases. */
export function glossaryPairs(canonicalName: string, aliases: readonly string[]): GlossaryPair[] {
  const tokens = [...new Set([canonicalName, ...aliases].map(singleToken).filter((t): t is string => t !== null))].slice(0, MAX_TOKENS);
  const pairs: GlossaryPair[] = [];
  for (const a of tokens) for (const b of tokens) if (a !== b) pairs.push({ termKey: a, canonical: b });
  return pairs;
}

/** Pairs of all concepts, deduplicated. */
export function glossaryFromConcepts(concepts: readonly { canonicalName: string; aliases: readonly string[] }[]): GlossaryPair[] {
  const seen = new Map<string, GlossaryPair>();
  for (const c of concepts) for (const p of glossaryPairs(c.canonicalName, c.aliases)) seen.set(`${p.termKey}|${p.canonical}`, p);
  return [...seen.values()];
}
