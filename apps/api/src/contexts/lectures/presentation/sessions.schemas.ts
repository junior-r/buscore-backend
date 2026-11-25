import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const job = z
  .object({ id: z.uuid(), state: z.string(), stateReason: z.string().nullable(), updatedAt: z.iso.datetime() })
  .meta({ id: 'SessionJob' });

export const sessionSummarySchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    status: z.enum(['DRAFT', 'PROCESSING', 'READY', 'PARTIAL']),
    language: z.string(),
    heldOn: z.iso.date().nullable(),
    durationSec: z.number().nullable(),
    createdAt: z.iso.datetime(),
    topic: z.object({ id: z.uuid(), name: z.string() }),
    categoryId: z.uuid(),
    transcriptReady: z.boolean(),
    latestJob: job.nullable().describe('Latest processing job; state WAITING_TRANSCRIPTION_API is normal'),
  })
  .meta({ id: 'SessionSummary' });

export const sessionPageSchema = z
  .object({ items: z.array(sessionSummarySchema), nextCursor: z.string().nullable() })
  .meta({ id: 'SessionPage' });
export class SessionPageDto extends createZodDto(sessionPageSchema) {}

export const sessionDetailSchema = sessionSummarySchema
  .extend({ categoryAncestorIds: z.array(z.uuid()), hasAudio: z.boolean() })
  .meta({ id: 'SessionDetail' });
export class SessionDetailDto extends createZodDto(sessionDetailSchema) {}

export const transcriptSchema = z
  .object({
    transcriptId: z.uuid(),
    language: z.string().nullable(),
    model: z.string().nullable(),
    durationSec: z.number().nullable(),
    createdAt: z.iso.datetime(),
    segments: z.array(
      z.object({ idx: z.number().int(), startMs: z.number().int(), endMs: z.number().int(), speaker: z.string().nullable(), text: z.string() }),
    ),
  })
  .meta({ id: 'Transcript' });
export class TranscriptDto extends createZodDto(transcriptSchema) {}

export class SessionListQueryDto extends createZodDto(
  z.object({
    topicId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().max(200).optional(),
  }),
) {}

export class SessionIdParamDto extends createZodDto(z.object({ id: z.uuid() })) {}
