import { createHash } from 'node:crypto';

/**
 * Flashcards built without AI from what is already verified (PROJECT_PROPOSAL §1.3: retrieval
 * practice): a definition card per concept and a cloze card from a grounded quote that names it.
 * Every card keeps the lecture moment it comes from, so the answer can be heard in class.
 */
export type CardType = 'DEFINITION' | 'CLOZE' | 'QA';

export interface CardDraft {
  readonly conceptId: string;
  readonly sessionId: string;
  readonly type: CardType;
  readonly front: string;
  readonly back: string;
  readonly quote: string | null;
  readonly quoteStartMs: number | null;
}

export interface ConceptForCards {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly definition: string;
  /** Grounded mentions in one session, best first. */
  readonly mentions: readonly { readonly sessionId: string; readonly startMs: number; readonly quote: string }[];
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Same card regardless of accents, case and spacing. */
export const dedupKey = (conceptId: string, type: CardType, front: string): string => createHash('sha256').update(`${conceptId}|${type}|${fold(front)}`).digest('hex');

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces the first whole-word occurrence of any name with a blank (accent/case-insensitive). */
export function cloze(quote: string, names: readonly string[]): { front: string; answer: string } | null {
  const folded = fold(quote);
  // Longest names first: "fase del VRM" before "fase".
  for (const name of [...names].filter((n) => n.trim().length >= 2).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escapeRegex(fold(name))})(?=$|[^\\p{L}\\p{N}])`, 'u');
    const m = re.exec(folded);
    if (!m) continue;
    const start = m.index + m[1]!.length;
    const end = start + m[2]!.length;
    // fold() keeps length for precomposed text; guard if it did not.
    if (fold(quote.slice(start, end)) !== m[2]) continue;
    return { front: `${quote.slice(0, start)}_____${quote.slice(end)}`, answer: quote.slice(start, end) };
  }
  return null;
}

export function deterministicCards(concept: ConceptForCards): CardDraft[] {
  const best = concept.mentions[0];
  if (!best) return [];
  const cards: CardDraft[] = [
    {
      conceptId: concept.id,
      sessionId: best.sessionId,
      type: 'DEFINITION',
      front: `¿Qué es «${concept.name}»?`,
      back: concept.definition,
      quote: best.quote,
      quoteStartMs: best.startMs,
    },
  ];
  for (const m of concept.mentions) {
    const c = cloze(m.quote, [concept.name, ...concept.aliases]);
    if (!c || c.front.split(/\s+/).length < 5) continue;
    cards.push({ conceptId: concept.id, sessionId: m.sessionId, type: 'CLOZE', front: `Completa: «${c.front}»`, back: c.answer, quote: m.quote, quoteStartMs: m.startMs });
    break;
  }
  return cards;
}
