import { z } from 'zod';

/**
 * Grounded answers (PROJECT_PROPOSAL §5.5 "Ask BusCore"): the model may only use the numbered
 * excerpts it was given and must cite them. The backend checks every citation; an answer without
 * a valid citation is not shown (the excerpts are shown instead).
 */
export const groundedAnswerSchema = z
  .object({
    notCovered: z.boolean().describe('true when the excerpts do not answer the question'),
    answer: z.string().max(2_000).describe('Spanish, from the excerpts only, citing them as [1], [2]…'),
    short: z.string().max(400).describe('≤ 60 words, plain text without citation marks, to be read aloud'),
    citations: z.array(z.number().int().min(1).max(20)).max(10).describe('Excerpt numbers the answer relies on'),
  })
  .meta({ title: 'grounded-answer.v1' });

export type GroundedAnswer = z.infer<typeof groundedAnswerSchema>;

export type AnswerMode = 'ANSWER' | 'NOT_COVERED' | 'EXCERPTS_ONLY';

/** Citations that point at real excerpts (1-based), deduplicated, in first-use order. */
export function validCitations(answer: GroundedAnswer, excerpts: number): number[] {
  const inText = [...answer.answer.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]));
  return [...new Set([...answer.citations, ...inText])].filter((n) => n >= 1 && n <= excerpts);
}

/**
 * What to show: the answer when it is backed by at least one real excerpt, "not covered" when the
 * model says so, otherwise only the excerpts (never an unsupported answer).
 */
export function decide(answer: GroundedAnswer, excerpts: number): { mode: AnswerMode; citations: number[] } {
  if (answer.notCovered) return { mode: 'NOT_COVERED', citations: [] };
  const citations = validCitations(answer, excerpts);
  return citations.length > 0 ? { mode: 'ANSWER', citations } : { mode: 'EXCERPTS_ONLY', citations: [] };
}

/** Removes [n] marks and collapses spaces (text to be read aloud). */
export const stripCitations = (text: string): string => text.replace(/\s*\[\d{1,2}\]/g, '').replace(/\s+/g, ' ').trim();
