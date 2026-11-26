import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { DomainError } from '../../../../shared-kernel/domain/domain-error';
import { AiUnavailable, STRUCTURED_GENERATOR, type StructuredGenerator } from '../../../ai-gateway/application';
import { accessScope, type Principal } from '../../../identity/application';
import { groundEvidence } from '../../../knowledge/application';
import { dedupKey, deterministicCards, type CardDraft } from '../../domain/cards';
import { isRating, replay, type MemoryState, type RatingValue } from '../../domain/scheduling';
import { CARD_JOBS, CARD_STORE, STUDY_SOURCE, type CardJobs, type CardStore, type QueueCard, type StoredCardInput, type StudySource, type TranscriptForCards } from '../ports/study.ports';

export const CARD_PROMPT = { id: 'card-generation', version: 'v1' } as const;

/** AI output: question/answer cards, each with the quote that proves the answer. */
export const cardGenerationSchema = z
  .object({
    cards: z
      .array(
        z.object({
          conceptName: z.string().min(1).max(160),
          front: z.string().min(5).max(300).describe('Question in Spanish; never contains the answer'),
          back: z.string().min(1).max(400),
          evidence: z.object({ segmentFrom: z.number().int().min(0), segmentTo: z.number().int().min(0), quote: z.string().min(1).max(400) }),
        }),
      )
      .max(15),
  })
  .meta({ title: 'card-generation.v1' });

export class NothingToStudy extends DomainError {
  readonly code = 'TRANSCRIPT_NOT_READY';
  readonly kind = 'CONFLICT' as const;
  constructor() {
    super('The session has no transcript yet');
  }
}

export class StudyNotAllowed extends DomainError {
  readonly code = 'STUDY_NOT_ALLOWED';
  readonly kind = 'FORBIDDEN' as const;
  constructor(what: string) {
    super(what);
  }
}

/**
 * Flashcards for one transcript (PROJECT_PROPOSAL §5.3 "cards" in the ENRICHMENT route):
 * deterministic cards always (definition + cloze from grounded quotes, no AI), then QA cards from
 * the gateway (claude-cli for the owner's lectures, OpenRouter :free otherwise), kept only when
 * their evidence quote passes the grounding check. Out of quota: the deterministic cards stay and
 * the AI part is retried at the reset.
 */
@Injectable()
export class GenerateCards {
  private readonly log = new Logger('GenerateCards');

  constructor(
    @Inject(STUDY_SOURCE) private readonly source: StudySource,
    @Inject(CARD_STORE) private readonly cards: CardStore,
    @Inject(CARD_JOBS) private readonly jobs: CardJobs,
    @Inject(STRUCTURED_GENERATOR) private readonly generator: StructuredGenerator,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async forJob(audioJobId: string, attempt: number): Promise<void> {
    const t = await this.source.transcriptForJob(audioJobId, attempt);
    if (t) await this.jobs.enqueue(t.transcriptId, 0, `job${attempt}`);
  }

  async execute(transcriptId: string): Promise<{ added: number; deferredUntil: Date | null }> {
    const concepts = await this.source.concepts(transcriptId);
    const deterministic = concepts.flatMap(deterministicCards);
    let added = await this.store(deterministic, 'DETERMINISTIC', null, transcriptId);
    if (concepts.length === 0) return { added, deferredUntil: null };

    const t = await this.source.transcriptById(transcriptId);
    if (!t) return { added, deferredUntil: null };
    try {
      const { drafts, aiRunId } = await this.aiCards(t, concepts);
      added += await this.store(drafts, 'AI', aiRunId, transcriptId);
    } catch (error) {
      if (!(error instanceof AiUnavailable)) throw error;
      if (error.retryAt) {
        await this.jobs.enqueue(transcriptId, Math.max(1_000, error.retryAt.getTime() - this.clock.now().getTime()), `w${error.retryAt.getTime()}`);
        return { added, deferredUntil: error.retryAt };
      }
    }
    this.log.log(`cards for transcript ${transcriptId}: ${added} new`);
    return { added, deferredUntil: null };
  }

  private async aiCards(t: TranscriptForCards, concepts: Awaited<ReturnType<StudySource['concepts']>>): Promise<{ drafts: CardDraft[]; aiRunId: string }> {
    const byName = new Map(concepts.map((c) => [c.name.toLowerCase(), c]));
    const segments = new Map(t.segments.map((s) => [s.idx, s.text]));
    let lines = '';
    for (const s of t.segments) {
      const line = `[${s.idx}] ${s.text.trim()}\n`;
      if (lines.length + line.length > 40_000) break;
      lines += line;
    }
    const result = await this.generator.generate(
      {
        promptId: CARD_PROMPT.id,
        promptVersion: CARD_PROMPT.version,
        input: {
          title: t.title,
          concepts: concepts.map((c) => `- ${c.name}: ${c.definition}`).join('\n'),
          transcript: lines,
        },
        schema: cardGenerationSchema,
        schemaName: 'card_generation_v1',
      },
      { task: 'ENRICHMENT', origin: t.ownedBySystemOwner ? 'SYSTEM' : 'MEMBER', originUserId: t.ownerId, externalAiAllowed: t.externalAiAllowed, deadline: new Date(this.clock.now().getTime() + 10 * 60_000) },
    );
    const drafts: CardDraft[] = [];
    for (const card of result.value.cards) {
      const concept = byName.get(card.conceptName.toLowerCase());
      if (!concept) continue;
      // Only cards whose answer the teacher actually said (same check as concepts).
      const g = groundEvidence(card.evidence, segments);
      if (!g.grounded) continue;
      const start = t.segments.find((s) => s.idx === card.evidence.segmentFrom)?.startMs ?? null;
      drafts.push({ conceptId: concept.id, sessionId: t.sessionId, type: 'QA', front: card.front.trim(), back: card.back.trim(), quote: g.quote, quoteStartMs: start });
    }
    return { drafts, aiRunId: result.aiRunId };
  }

  private async store(drafts: readonly CardDraft[], origin: StoredCardInput['origin'], aiRunId: string | null, transcriptId: string): Promise<number> {
    if (drafts.length === 0) return 0;
    return this.cards.add(
      drafts.map((d) => ({ ...d, origin, aiRunId, quoteTranscriptId: transcriptId, id: this.ids.next(), dedupKey: dedupKey(d.conceptId, d.type, d.front) })),
    );
  }
}

/** Owner/admin: (re)generate the cards of one session now (idempotent: dedup keys). */
@Injectable()
export class RequestCards {
  constructor(
    @Inject(STUDY_SOURCE) private readonly source: StudySource,
    @Inject(CARD_JOBS) private readonly jobs: CardJobs,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, sessionId: string): Promise<void> {
    if (accessScope(actor, 'content:write', this.clock.now()).kind !== 'ALL') throw new StudyNotAllowed('Only reviewers with write access to all content can generate cards');
    const ids = await this.source.currentTranscriptIds(sessionId);
    if (ids.length === 0) throw new NothingToStudy();
    const run = `m${Math.floor(this.clock.now().getTime() / 60_000)}`;
    for (const id of ids) await this.jobs.enqueue(id, 0, run);
  }
}

const NEW_PER_REQUEST = 20;

/** Due cards first, then a few new ones, inside the user's `study:use` scope. */
@Injectable()
export class StudyQueue {
  constructor(
    @Inject(CARD_STORE) private readonly cards: CardStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, input: { limit: number; horizonHours: number; topicId?: string }): Promise<{ now: Date; items: QueueCard[]; dueCount: number; newCount: number; reviewedToday: number }> {
    const now = this.clock.now();
    const scope = accessScope(actor, 'study:use', now);
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    if (scope.kind === 'NONE') return { now, items: [], dueCount: 0, newCount: 0, reviewedToday: 0 };
    const until = new Date(now.getTime() + input.horizonHours * 3_600_000);
    const q = await this.cards.queue(actor.userId, scope, until, NEW_PER_REQUEST, input.limit, input.topicId);
    return { now, ...q, reviewedToday: await this.cards.reviewedToday(actor.userId, startOfDay) };
  }
}

export interface ReviewSubmission {
  readonly id: string;
  readonly cardId: string;
  readonly rating: number;
  readonly reviewedAt: Date;
  readonly durationMs: number | null;
}

/**
 * Review sync (web live, Android offline batches): idempotent by the client's review id. Unknown
 * or no-longer-visible cards are reported, not fatal, so one stale card never blocks a batch.
 * Each touched card's FSRS state is rebuilt from all its logs (order-independent).
 */
@Injectable()
export class SubmitReviews {
  constructor(
    @Inject(CARD_STORE) private readonly cards: CardStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, device: string, reviews: readonly ReviewSubmission[]): Promise<{ accepted: number; duplicates: number; rejected: string[]; states: Map<string, MemoryState> }> {
    const now = this.clock.now();
    const scope = accessScope(actor, 'study:use', now);
    if (scope.kind === 'NONE') throw new StudyNotAllowed('No study access');
    const visible = await this.cards.visible([...new Set(reviews.map((r) => r.cardId))], scope);
    const rejected: string[] = [];
    const valid = reviews.filter((r) => {
      // Clock skew tolerance: 5 min in the future; nothing older than a year.
      const ok = visible.has(r.cardId) && isRating(r.rating) && r.reviewedAt.getTime() <= now.getTime() + 300_000 && r.reviewedAt.getTime() >= now.getTime() - 365 * 86_400_000;
      if (!ok) rejected.push(r.id);
      return ok;
    }) as (ReviewSubmission & { rating: RatingValue })[];
    const inserted = await this.cards.addReviews(actor.userId, device, valid);
    const touched = [...new Set(valid.map((r) => r.cardId))];
    const logs = await this.cards.reviewsOf(actor.userId, touched);
    const states = new Map<string, MemoryState>();
    for (const cardId of touched) {
      const state = replay(logs.get(cardId) ?? []);
      if (state) states.set(cardId, state);
    }
    await this.cards.saveStates(actor.userId, states);
    return { accepted: inserted.size, duplicates: valid.length - inserted.size, rejected, states };
  }
}
