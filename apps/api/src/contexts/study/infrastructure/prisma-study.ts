import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { categoryScopeSql } from '../../../shared-kernel/infrastructure/prisma/category-scope.sql';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { AccessScope } from '../../../shared-kernel/domain/access-scope';
import type { CardStore, QueueCard, ReviewInput, StoredCardInput, StudySource, TranscriptForCards } from '../application/ports/study.ports';
import type { CardType, ConceptForCards } from '../domain/cards';
import type { MemoryState, RatingValue } from '../domain/scheduling';

const GROUNDED = 0.8;

interface TranscriptRow {
  transcript_id: string;
  session_id: string;
  title: string;
  owner_id: string;
  owner_is_owner: boolean;
  external_ai_allowed: boolean;
}

/** Read model over transcripts, sessions, catalog and concepts (study's anti-corruption layer). */
@Injectable()
export class PrismaStudySource implements StudySource {
  constructor(private readonly prisma: PrismaService) {}

  private async load(where: Prisma.Sql): Promise<TranscriptForCards | null> {
    const [row] = await this.prisma.db.$queryRaw<TranscriptRow[]>`
      SELECT tr.id AS transcript_id, s.id AS session_id, s.title, s.owner_id,
             EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = s.owner_id AND r.key = 'OWNER') AS owner_is_owner,
             COALESCE((SELECT a.external_ai_allowed FROM categories a WHERE a.path @> c.path AND a.external_ai_allowed IS NOT NULL
                       ORDER BY nlevel(a.path) DESC LIMIT 1), TRUE) AS external_ai_allowed
      FROM transcripts tr JOIN class_sessions s ON s.id = tr.session_id
      JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
      WHERE ${where}
      LIMIT 1`;
    if (!row) return null;
    const segments = await this.prisma.db.transcriptSegment.findMany({ where: { transcriptId: row.transcript_id }, orderBy: { idx: 'asc' }, select: { idx: true, startMs: true, text: true } });
    return {
      transcriptId: row.transcript_id,
      sessionId: row.session_id,
      title: row.title,
      ownerId: row.owner_id,
      ownedBySystemOwner: row.owner_is_owner,
      externalAiAllowed: row.external_ai_allowed,
      segments,
    };
  }

  transcriptForJob(audioJobId: string, attempt: number): Promise<TranscriptForCards | null> {
    return this.load(Prisma.sql`tr.audio_job_id = ${audioJobId}::uuid AND tr.attempt = ${attempt}`);
  }

  async currentTranscriptIds(sessionId: string): Promise<string[]> {
    const rows = await this.prisma.db.audioAsset.findMany({
      where: { sessionId, currentTranscriptId: { not: null } },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: { currentTranscriptId: true },
    });
    return rows.map((r) => r.currentTranscriptId!);
  }

  transcriptById(transcriptId: string): Promise<TranscriptForCards | null> {
    return this.load(Prisma.sql`tr.id = ${transcriptId}::uuid`);
  }

  async concepts(transcriptId: string): Promise<ConceptForCards[]> {
    const rows = await this.prisma.db.concept.findMany({
      where: { status: 'VERIFIED', mentions: { some: { transcriptId, groundingScore: { gte: GROUNDED } } } },
      select: {
        id: true,
        canonicalName: true,
        definition: true,
        aliases: { select: { alias: true } },
        mentions: { where: { transcriptId, groundingScore: { gte: GROUNDED } }, orderBy: [{ groundingScore: 'desc' }, { startMs: 'asc' }], select: { startMs: true, quote: true } },
      },
    });
    const sessionId = (await this.prisma.db.transcript.findUniqueOrThrow({ where: { id: transcriptId }, select: { sessionId: true } })).sessionId;
    return rows.map((c) => ({
      id: c.id,
      name: c.canonicalName,
      aliases: c.aliases.map((a) => a.alias),
      definition: c.definition,
      mentions: c.mentions.map((m) => ({ sessionId, startMs: m.startMs, quote: m.quote })),
    }));
  }
}

interface QueueRow {
  id: string;
  concept_id: string;
  concept_name: string;
  type: CardType;
  front: string;
  back: string;
  session_id: string;
  session_title: string;
  quote: string | null;
  quote_start_ms: number | null;
  due: Date | null;
  stability: number | null;
  difficulty: number | null;
  scheduled_days: number | null;
  learning_steps: number | null;
  reps: number | null;
  lapses: number | null;
  state: number | null;
  last_review: Date | null;
}

const toQueueCard = (r: QueueRow): QueueCard => ({
  id: r.id,
  conceptId: r.concept_id,
  conceptName: r.concept_name,
  type: r.type,
  front: r.front,
  back: r.back,
  sessionId: r.session_id,
  sessionTitle: r.session_title,
  quote: r.quote,
  quoteStartMs: r.quote_start_ms,
  state:
    r.due === null
      ? null
      : {
          due: r.due,
          stability: r.stability!,
          difficulty: r.difficulty!,
          scheduledDays: r.scheduled_days!,
          learningSteps: r.learning_steps!,
          reps: r.reps!,
          lapses: r.lapses!,
          state: r.state!,
          lastReview: r.last_review,
        },
});

@Injectable()
export class PrismaCardStore implements CardStore {
  constructor(private readonly prisma: PrismaService) {}

  /** Cards a scope may study: active, of a VERIFIED concept, from a session in the scope. */
  private studyable(scope: AccessScope, topicId?: string): Prisma.Sql {
    const topic = topicId ? Prisma.sql`s.topic_id = ${topicId}::uuid` : Prisma.sql`TRUE`;
    return Prisma.sql`
      FROM study_cards sc
      JOIN concepts k ON k.id = sc.concept_id AND k.status = 'VERIFIED'
      JOIN class_sessions s ON s.id = sc.session_id
      JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
      WHERE sc.status = 'ACTIVE' AND ${categoryScopeSql(Prisma.sql`c.path`, scope)} AND ${topic}`;
  }

  async add(cards: readonly (StoredCardInput & { id: string; dedupKey: string })[]): Promise<number> {
    const result = await this.prisma.db.studyCard.createMany({
      data: cards.map((c) => ({
        id: c.id,
        conceptId: c.conceptId,
        sessionId: c.sessionId,
        type: c.type,
        origin: c.origin,
        front: c.front,
        back: c.back,
        quote: c.quote,
        quoteStartMs: c.quoteStartMs,
        quoteTranscriptId: c.quoteTranscriptId,
        dedupKey: c.dedupKey,
        aiRunId: c.aiRunId,
      })),
      skipDuplicates: true,
    });
    return result.count;
  }

  async queue(userId: string, scope: AccessScope, until: Date, newLimit: number, limit: number, topicId?: string): Promise<{ items: QueueCard[]; dueCount: number; newCount: number }> {
    // Every card the scope may study, with this user's FSRS state (NULL = never reviewed).
    const cards = Prisma.sql`
      FROM study_cards sc
      LEFT JOIN card_states cs ON cs.card_id = sc.id AND cs.user_id = ${userId}::uuid
      JOIN concepts k ON k.id = sc.concept_id AND k.status = 'VERIFIED'
      JOIN class_sessions s ON s.id = sc.session_id
      JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
      LEFT JOIN session_timeline tl ON tl.transcript_id = sc.quote_transcript_id
      WHERE sc.status = 'ACTIVE' AND ${categoryScopeSql(Prisma.sql`c.path`, scope)}
        AND ${topicId ? Prisma.sql`s.topic_id = ${topicId}::uuid` : Prisma.sql`TRUE`}`;
    const select = Prisma.sql`
      SELECT sc.id, sc.concept_id, k.canonical_name AS concept_name, sc.type, sc.front, sc.back, sc.session_id, s.title AS session_title,
             sc.quote, sc.quote_start_ms + COALESCE(tl.offset_ms, 0) AS quote_start_ms, cs.due, cs.stability, cs.difficulty, cs.scheduled_days, cs.learning_steps, cs.reps, cs.lapses, cs.state, cs.last_review`;
    const dueRows = await this.prisma.db.$queryRaw<QueueRow[]>`${select} ${cards} AND cs.due <= ${until} ORDER BY cs.due LIMIT ${limit}`;
    const newRows = await this.prisma.db.$queryRaw<QueueRow[]>`
      ${select} ${cards} AND cs.card_id IS NULL
      ORDER BY sc.session_id, sc.quote_start_ms + COALESCE(tl.offset_ms, 0) NULLS LAST, sc.type, sc.created_at
      LIMIT ${Math.max(0, Math.min(newLimit, limit - dueRows.length))}`;
    const [counts] = await this.prisma.db.$queryRaw<{ due_count: number; new_count: number }[]>`
      SELECT count(*) FILTER (WHERE cs.due <= ${until})::int AS due_count, count(*) FILTER (WHERE cs.card_id IS NULL)::int AS new_count ${cards}`;
    return { items: [...dueRows, ...newRows].map(toQueueCard), dueCount: counts?.due_count ?? 0, newCount: counts?.new_count ?? 0 };
  }

  async visible(cardIds: readonly string[], scope: AccessScope): Promise<Set<string>> {
    if (cardIds.length === 0) return new Set();
    const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`SELECT sc.id ${this.studyable(scope)} AND sc.id = ANY (${[...cardIds]}::uuid[])`;
    return new Set(rows.map((r) => r.id));
  }

  async addReviews(userId: string, device: string, reviews: readonly ReviewInput[]): Promise<Set<string>> {
    if (reviews.length === 0) return new Set();
    const existing = new Set((await this.prisma.db.reviewLog.findMany({ where: { id: { in: reviews.map((r) => r.id) } }, select: { id: true } })).map((r) => r.id));
    const fresh = reviews.filter((r) => !existing.has(r.id));
    await this.prisma.db.reviewLog.createMany({
      data: fresh.map((r) => ({ id: r.id, userId, cardId: r.cardId, rating: r.rating, reviewedAt: r.reviewedAt, durationMs: r.durationMs, device })),
      skipDuplicates: true,
    });
    return new Set(fresh.map((r) => r.id));
  }

  async reviewsOf(userId: string, cardIds: readonly string[]): Promise<Map<string, { rating: RatingValue; reviewedAt: Date }[]>> {
    const rows = await this.prisma.db.reviewLog.findMany({ where: { userId, cardId: { in: [...cardIds] } }, orderBy: [{ reviewedAt: 'asc' }, { id: 'asc' }], select: { cardId: true, rating: true, reviewedAt: true } });
    const out = new Map<string, { rating: RatingValue; reviewedAt: Date }[]>();
    for (const r of rows) out.set(r.cardId, [...(out.get(r.cardId) ?? []), { rating: r.rating as RatingValue, reviewedAt: r.reviewedAt }]);
    return out;
  }

  async saveStates(userId: string, states: ReadonlyMap<string, MemoryState>): Promise<void> {
    await this.prisma.inTransaction(async () => {
      for (const [cardId, s] of states) {
        const data = { due: s.due, stability: s.stability, difficulty: s.difficulty, scheduledDays: s.scheduledDays, learningSteps: s.learningSteps, reps: s.reps, lapses: s.lapses, state: s.state, lastReview: s.lastReview };
        await this.prisma.db.cardState.upsert({ where: { userId_cardId: { userId, cardId } }, create: { userId, cardId, ...data }, update: data });
      }
    });
  }

  reviewedToday(userId: string, since: Date): Promise<number> {
    return this.prisma.db.reviewLog.count({ where: { userId, reviewedAt: { gte: since } } });
  }
}
