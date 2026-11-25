import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import { ConceptQueries, ReviewConcept } from '../application/use-cases/concept.use-cases';
import { CONCEPT_KINDS, CONCEPT_STATUSES, RELATION_TYPES } from '../domain/concept';

const kind = z.enum(CONCEPT_KINDS);
const status = z.enum(CONCEPT_STATUSES);

const summarySchema = z.object({
  id: z.uuid(),
  canonicalName: z.string(),
  kind,
  definition: z.string(),
  status: status.describe('Students only ever see VERIFIED (grounded or approved) concepts'),
  mentionCount: z.number().int(),
  sessionCount: z.number().int(),
  suggestedMerge: z.object({ id: z.uuid(), canonicalName: z.string() }).nullable().describe('Possible duplicate waiting for owner review'),
});

export class ConceptListDto extends createZodDto(z.object({ items: z.array(summarySchema) }).meta({ id: 'ConceptList' })) {}

export class ConceptDetailDto extends createZodDto(
  summarySchema
    .extend({
      partNumbers: z.array(z.string()),
      aliases: z.array(z.string()),
      reviewed: z.boolean(),
      mentions: z.array(
        z.object({
          sessionId: z.uuid(),
          sessionTitle: z.string(),
          topic: z.object({ id: z.uuid(), name: z.string() }),
          segmentFrom: z.number().int(),
          startMs: z.number().int().describe('Play the lecture from here'),
          quote: z.string().describe('What the teacher said (checked against the transcript)'),
          groundingScore: z.number().min(0).max(1),
        }),
      ),
      relations: z.array(
        z.object({
          type: z.enum(RELATION_TYPES),
          direction: z.enum(['OUT', 'IN']).describe('OUT: this concept → other ("VRM POWERS VCORE")'),
          status,
          concept: z.object({ id: z.uuid(), canonicalName: z.string(), kind }),
        }),
      ),
      measurements: z.array(
        z.object({
          subject: z.string(),
          quantity: z.string(),
          value: z.number(),
          unit: z.string(),
          condition: z.string().nullable(),
          sessionId: z.uuid(),
          startMs: z.number().int(),
        }),
      ),
    })
    .meta({ id: 'ConceptDetail' }),
) {}

export class ConceptListQueryDto extends createZodDto(
  z.object({
    q: z.string().max(200).optional().describe('Name, alias or part number (accent/case-insensitive, fuzzy)'),
    kind: kind.optional(),
    topicId: z.uuid().optional(),
    sessionId: z.uuid().optional(),
    status: status.optional().describe('Reviewers only; others always get VERIFIED'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }),
) {}

export class ReviewConceptDto extends createZodDto(
  z
    .object({
      action: z.enum(['APPROVE', 'REJECT', 'MERGE']),
      intoId: z.uuid().optional().describe('Required for MERGE: the concept that absorbs this one'),
    })
    .refine((v) => v.action !== 'MERGE' || v.intoId !== undefined, { message: 'intoId is required for MERGE', path: ['intoId'] })
    .meta({ id: 'ReviewConcept' }),
) {}

@ApiTags('knowledge')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('concepts')
export class ConceptsController {
  constructor(private readonly concepts: ConceptQueries) {}

  @Get()
  @ZodResponse({ status: 200, type: ConceptListDto, description: 'Concepts mentioned in lectures you may read' })
  async list(@CurrentPrincipal() actor: Principal, @Query() query: ConceptListQueryDto): Promise<ConceptListDto> {
    return { items: await this.concepts.list(actor, query) };
  }

  @Get(':id')
  @ZodResponse({ status: 200, type: ConceptDetailDto, description: 'Definition, aliases, cited lecture moments, relations and measurements' })
  async get(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<ConceptDetailDto> {
    const c = await this.concepts.get(actor, id);
    return { ...c, partNumbers: [...c.partNumbers], aliases: [...c.aliases], mentions: [...c.mentions], relations: [...c.relations], measurements: [...c.measurements] };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('admin/concepts')
export class AdminConceptsController {
  constructor(
    private readonly concepts: ConceptQueries,
    private readonly review: ReviewConcept,
  ) {}

  @Get('review')
  @ZodResponse({ status: 200, type: ConceptListDto, description: 'Owner review queue: ungrounded concepts and possible duplicates' })
  async queue(@CurrentPrincipal() actor: Principal, @Query() query: ConceptListQueryDto): Promise<ConceptListDto> {
    return { items: await this.concepts.reviewQueue(actor, query.limit) };
  }

  @Post(':id/review')
  @HttpCode(204)
  async decide(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReviewConceptDto): Promise<void> {
    await this.review.execute(actor, id, body.action === 'MERGE' ? { action: 'MERGE', intoId: body.intoId! } : { action: body.action });
  }
}
