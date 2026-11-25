import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import type { QueueCard } from '../application/ports/study.ports';
import { RequestCards, StudyQueue, SubmitReviews } from '../application/use-cases/study.use-cases';
import type { MemoryState } from '../domain/scheduling';

const stateSchema = z
  .object({
    due: z.iso.datetime(),
    state: z.enum(['NEW', 'LEARNING', 'REVIEW', 'RELEARNING']),
    reps: z.number().int(),
    lapses: z.number().int(),
    stability: z.number(),
    scheduledDays: z.number().int(),
  })
  .nullable()
  .describe('null = never reviewed by you');

const cardSchema = z.object({
  id: z.uuid(),
  conceptId: z.uuid(),
  conceptName: z.string(),
  type: z.enum(['DEFINITION', 'CLOZE', 'QA']),
  front: z.string(),
  back: z.string(),
  source: z.object({ sessionId: z.uuid(), sessionTitle: z.string(), quote: z.string().nullable(), startMs: z.number().int().nullable() }).describe('The lecture moment that proves the answer'),
  state: stateSchema,
});

export class StudyQueueDto extends createZodDto(
  z
    .object({
      now: z.iso.datetime(),
      dueCount: z.number().int(),
      newCount: z.number().int(),
      reviewedToday: z.number().int(),
      items: z.array(cardSchema).describe('Due cards first (oldest due), then new ones'),
    })
    .meta({ id: 'StudyQueue' }),
) {}

export class StudyQueueQueryDto extends createZodDto(
  z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    horizonHours: z.coerce.number().int().min(0).max(24 * 14).default(0).describe('Also include cards due within this many hours (offline cache on Android)'),
    topicId: z.uuid().optional(),
  }),
) {}

export class SubmitReviewsDto extends createZodDto(
  z
    .object({
      device: z.enum(['web', 'android']),
      reviews: z
        .array(
          z.object({
            id: z.uuid().describe('Client-generated UUIDv7: resending the same review is harmless'),
            cardId: z.uuid(),
            rating: z.number().int().min(1).max(4).describe('1 Again, 2 Hard, 3 Good, 4 Easy'),
            reviewedAt: z.iso.datetime(),
            durationMs: z.number().int().min(0).max(3_600_000).nullable().default(null),
          }),
        )
        .min(1)
        .max(500),
    })
    .meta({ id: 'SubmitReviews' }),
) {}

export class ReviewResultDto extends createZodDto(
  z
    .object({
      accepted: z.number().int(),
      duplicates: z.number().int(),
      rejected: z.array(z.uuid()).describe('Review ids for cards you can no longer study (drop them locally)'),
      states: z.array(z.object({ cardId: z.uuid(), state: stateSchema.unwrap() })),
    })
    .meta({ id: 'ReviewResult' }),
) {}

const STATE_NAMES = ['NEW', 'LEARNING', 'REVIEW', 'RELEARNING'] as const;
const toState = (s: MemoryState) => ({ due: s.due.toISOString(), state: STATE_NAMES[s.state] ?? 'NEW', reps: s.reps, lapses: s.lapses, stability: s.stability, scheduledDays: s.scheduledDays });
const toCard = (c: QueueCard) => ({
  id: c.id,
  conceptId: c.conceptId,
  conceptName: c.conceptName,
  type: c.type,
  front: c.front,
  back: c.back,
  source: { sessionId: c.sessionId, sessionTitle: c.sessionTitle, quote: c.quote, startMs: c.quoteStartMs },
  state: c.state ? toState(c.state) : null,
});

@ApiTags('study')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller()
export class StudyController {
  constructor(
    private readonly queue: StudyQueue,
    private readonly reviews: SubmitReviews,
    private readonly request: RequestCards,
  ) {}

  @Get('study/queue')
  @ZodResponse({ status: 200, type: StudyQueueDto, description: 'Cards to review now (FSRS), from lectures you may study' })
  async getQueue(@CurrentPrincipal() actor: Principal, @Query() query: StudyQueueQueryDto): Promise<StudyQueueDto> {
    const q = await this.queue.execute(actor, query);
    return { now: q.now.toISOString(), dueCount: q.dueCount, newCount: q.newCount, reviewedToday: q.reviewedToday, items: q.items.map(toCard) };
  }

  @Post('study/reviews')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: ReviewResultDto, description: 'Reviews recorded (idempotent by id) and the new schedule of each card' })
  async submit(@CurrentPrincipal() actor: Principal, @Body() body: SubmitReviewsDto): Promise<ReviewResultDto> {
    const r = await this.reviews.execute(
      actor,
      body.device,
      body.reviews.map((x) => ({ ...x, reviewedAt: new Date(x.reviewedAt) })),
    );
    return { accepted: r.accepted, duplicates: r.duplicates, rejected: r.rejected, states: [...r.states].map(([cardId, s]) => ({ cardId, state: toState(s) })) };
  }

  @Post('sessions/:id/cards')
  @HttpCode(202)
  async generate(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.request.execute(actor, id);
  }
}
