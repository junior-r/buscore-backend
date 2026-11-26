import type { AccessScope } from '../../../../shared-kernel/domain/access-scope';
import type { CardDraft, CardType, ConceptForCards } from '../../domain/cards';
import type { MemoryState, RatingValue } from '../../domain/scheduling';

export const STUDY_SOURCE = Symbol('STUDY_SOURCE');

export interface TranscriptForCards {
  readonly transcriptId: string;
  readonly sessionId: string;
  readonly title: string;
  readonly ownerId: string;
  readonly ownedBySystemOwner: boolean;
  readonly externalAiAllowed: boolean;
  readonly segments: readonly { readonly idx: number; readonly startMs: number; readonly text: string }[];
}

/** Read model over transcripts and concepts (ACL: study never imports other contexts' infra). */
export interface StudySource {
  transcriptForJob(audioJobId: string, attempt: number): Promise<TranscriptForCards | null>;
  /** Current transcript of every audio of the class, in timeline order. */
  currentTranscriptIds(sessionId: string): Promise<string[]>;
  transcriptById(transcriptId: string): Promise<TranscriptForCards | null>;
  /** VERIFIED concepts with grounded mentions (≥ 0.8) in this transcript, best mentions first. */
  concepts(transcriptId: string): Promise<ConceptForCards[]>;
}

export interface StoredCardInput extends CardDraft {
  readonly origin: 'DETERMINISTIC' | 'AI';
  readonly aiRunId: string | null;
  /** Transcript the quote time is relative to (the class offset is added on read). */
  readonly quoteTranscriptId: string | null;
}

export interface QueueCard {
  readonly id: string;
  readonly conceptId: string;
  readonly conceptName: string;
  readonly type: CardType;
  readonly front: string;
  readonly back: string;
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly quote: string | null;
  readonly quoteStartMs: number | null;
  /** null for a card never reviewed by this user. */
  readonly state: MemoryState | null;
}

export interface ReviewInput {
  readonly id: string;
  readonly cardId: string;
  readonly rating: RatingValue;
  readonly reviewedAt: Date;
  readonly durationMs: number | null;
}

export const CARD_STORE = Symbol('CARD_STORE');

export interface CardStore {
  /** Inserts new cards; existing dedup keys are skipped. Returns how many were new. */
  add(cards: readonly (StoredCardInput & { id: string; dedupKey: string })[]): Promise<number>;
  /** Due (state.due ≤ until) + up to `newLimit` never-reviewed cards, inside `scope`. */
  queue(userId: string, scope: AccessScope, until: Date, newLimit: number, limit: number, topicId?: string): Promise<{ items: QueueCard[]; dueCount: number; newCount: number }>;
  /** The subset of `cardIds` this scope may study (active cards of verified concepts). */
  visible(cardIds: readonly string[], scope: AccessScope): Promise<Set<string>>;
  /** Inserts logs; returns the ids that were new (duplicates are ignored). */
  addReviews(userId: string, device: string, reviews: readonly ReviewInput[]): Promise<Set<string>>;
  reviewsOf(userId: string, cardIds: readonly string[]): Promise<Map<string, { rating: RatingValue; reviewedAt: Date }[]>>;
  saveStates(userId: string, states: ReadonlyMap<string, MemoryState>): Promise<void>;
  reviewedToday(userId: string, since: Date): Promise<number>;
}

export const CARD_JOBS = Symbol('CARD_JOBS');

export interface CardJobs {
  /** Card generation for one transcript; `run` keeps job ids unique per attempt. */
  enqueue(transcriptId: string, delayMs: number, run: string): Promise<void>;
}
