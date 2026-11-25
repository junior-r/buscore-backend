import { foldText, stripWrappingQuotes } from './text-normalization';

/**
 * Grounding threshold (PROJECT_PROPOSAL §5.3, ≥ 0.8). The score is a token-set containment of the
 * quote in the cited segments: order-insensitive, accents/case/punctuation ignored, with fuzzy
 * credit for near-miss words (Whisper spelling, plural/singular). Unlike a symmetric token-set
 * ratio it is not inflated by the many extra words a segment window always contains, and it drops
 * when the quote adds words the teacher never said.
 */
export const GROUNDING_THRESHOLD = 0.8;
/** Models are often off by one segment when citing; the window is widened by this much. */
const SEGMENT_SLACK = 1;
/** Very short quotes ("sí", "eso") prove nothing. */
const MIN_QUOTE_TOKENS = 3;

export interface Evidence {
  readonly segmentFrom: number;
  readonly segmentTo: number;
  readonly quote: string;
}

export interface GroundedEvidence extends Evidence {
  /** Cleaned quote (wrapping quotes removed). */
  readonly quote: string;
  readonly score: number;
  readonly grounded: boolean;
}

/** Indel similarity of two strings in [0, 1] (same definition as rapidfuzz `ratio`). */
export function ratio(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  // LCS length with a rolling row: O(|a|·|b|) time, O(|b|) memory.
  let prev = new Uint16Array(b.length + 1);
  let curr = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      curr[j] = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? prev[j - 1]! + 1 : Math.max(prev[j]!, curr[j - 1]!);
    }
    [prev, curr] = [curr, prev];
    curr.fill(0);
  }
  const lcs = prev[b.length]!;
  return (2 * lcs) / (a.length + b.length);
}

/** Digits and Spanish/English number words (folded). */
const NUMBER_WORDS = new Set([
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'quince', 'veinte',
  'treinta', 'cuarenta', 'cincuenta', 'cien', 'ciento', 'mil', 'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
  'nine', 'ten', 'eleven', 'twelve', 'fifteen', 'twenty', 'thirty', 'forty', 'fifty', 'hundred', 'thousand',
]);
const isNumeric = (token: string): boolean => /\d/.test(token) || NUMBER_WORDS.has(token);

const tokens = (text: string): string[] => foldText(text).split(' ').filter(Boolean);

/**
 * Checks one evidence quote against the transcript segments it cites (± one segment).
 * `segments` maps segment idx → text.
 */
export function groundEvidence(evidence: Evidence, segments: ReadonlyMap<number, string>): GroundedEvidence {
  const quote = stripWrappingQuotes(evidence.quote);
  const from = Math.min(evidence.segmentFrom, evidence.segmentTo) - SEGMENT_SLACK;
  const to = Math.max(evidence.segmentFrom, evidence.segmentTo) + SEGMENT_SLACK;
  const windowText: string[] = [];
  for (let idx = from; idx <= to; idx += 1) {
    const text = segments.get(idx);
    if (text !== undefined) windowText.push(text);
  }
  const quoteTokens = tokens(quote);
  // A cited range must exist and must not be absurdly wide (the model citing the whole lecture).
  const valid = windowText.length > 0 && to - from <= 12 && quoteTokens.length >= MIN_QUOTE_TOKENS;
  const score = valid ? quoteCoverage(quoteTokens, windowText.join(' ')) : 0;
  return { segmentFrom: evidence.segmentFrom, segmentTo: evidence.segmentTo, quote, score, grounded: score >= GROUNDING_THRESHOLD };
}

/** Share of the quote's distinct words found in the window (near-misses get partial credit). */
function quoteCoverage(quoteTokens: string[], window: string): number {
  const windowSet = new Set(tokens(window));
  const quoteSet = new Set(quoteTokens);
  const missing = [...quoteSet].filter((t) => !windowSet.has(t));
  if (missing.length === 0) return 1;
  // Values are the facts that matter in electronics: a quote that changes a number ("cinco
  // voltios" for "doce voltios") is not grounded, however similar the rest is.
  if (missing.some(isNumeric)) return Math.min(0.5, (quoteSet.size - missing.length) / quoteSet.size);
  // Fuzzy credit for near-misses (Whisper spelling, plural/singular): compare the missing words
  // with the window's words one by one.
  let credit = quoteSet.size - missing.length;
  for (const word of missing) {
    let best = 0;
    for (const candidate of windowSet) best = Math.max(best, ratio(word, candidate));
    if (best >= 0.8) credit += best;
  }
  return Math.min(1, credit / quoteSet.size);
}

/** Best grounding of a list of evidence (a concept is grounded when any evidence is). */
export function groundAll(evidence: readonly Evidence[], segments: ReadonlyMap<number, string>): { items: GroundedEvidence[]; grounded: boolean; best: number } {
  const items = evidence.map((e) => groundEvidence(e, segments));
  const best = items.reduce((max, e) => Math.max(max, e.score), 0);
  return { items, grounded: items.some((e) => e.grounded), best };
}
