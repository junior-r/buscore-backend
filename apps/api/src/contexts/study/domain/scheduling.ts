import { createEmptyCard, fsrs, type Card, type Grade } from 'ts-fsrs';

/**
 * FSRS scheduling (PROJECT_PROPOSAL §1.3: spacing) with ts-fsrs defaults (retention 0.9). The
 * state of a card is always rebuilt by replaying its review logs in `reviewedAt` order, so reviews
 * recorded offline and synced late (or twice) give the same result as live ones.
 */
export const RATINGS = [1, 2, 3, 4] as const; // Again, Hard, Good, Easy
export type RatingValue = (typeof RATINGS)[number];

export interface MemoryState {
  readonly due: Date;
  readonly stability: number;
  readonly difficulty: number;
  readonly scheduledDays: number;
  readonly learningSteps: number;
  readonly reps: number;
  readonly lapses: number;
  /** 0 New, 1 Learning, 2 Review, 3 Relearning. */
  readonly state: number;
  readonly lastReview: Date | null;
}

const scheduler = fsrs({ enable_fuzz: false });

const fromCard = (c: Card): MemoryState => ({
  due: new Date(c.due),
  stability: c.stability,
  difficulty: c.difficulty,
  scheduledDays: c.scheduled_days,
  learningSteps: c.learning_steps,
  reps: c.reps,
  lapses: c.lapses,
  state: c.state,
  lastReview: c.last_review ? new Date(c.last_review) : null,
});

/** Replays reviews (any order in, sorted by time; same-time ties keep input order). */
export function replay(reviews: readonly { readonly rating: RatingValue; readonly reviewedAt: Date }[]): MemoryState | null {
  if (reviews.length === 0) return null;
  const ordered = [...reviews].map((r, i) => ({ ...r, i })).sort((a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime() || a.i - b.i);
  let card: Card = createEmptyCard(ordered[0]!.reviewedAt);
  for (const r of ordered) card = scheduler.next(card, r.reviewedAt, r.rating as Grade).card;
  return fromCard(card);
}

export const isRating = (n: number): n is RatingValue => (RATINGS as readonly number[]).includes(n);
