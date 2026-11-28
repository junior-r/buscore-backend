import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const job = z
  .object({
    id: z.uuid(),
    state: z.string(),
    stateReason: z.string().nullable(),
    updatedAt: z.iso.datetime(),
    progress: z.number().min(0).max(1).nullable().describe('Overall progress 0..1 for a status bar (null: no bar, e.g. failed)'),
    stageProgress: z.number().min(0).max(1).nullable().describe('Progress of the current step when it reports one (transcription)'),
    queueAhead: z.number().int().min(0).nullable().describe('Older uploads sent to transcription first (FIFO); null once sent'),
    remoteStatus: z.string().nullable().describe('While TRANSCRIBING_REMOTE: QUEUED (waiting for the GPU) or TRANSCRIBING'),
  })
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

const sessionAssetSchema = z
  .object({
    id: z.uuid(),
    position: z.number().int().describe('0-based order inside the class'),
    originalFilename: z.string(),
    durationSec: z.number().nullable(),
    offsetMs: z.number().int().describe('Where this audio starts in the class audio and transcript'),
    transcriptReady: z.boolean(),
    job: job.nullable(),
  })
  .meta({ id: 'SessionAsset' });

export const sessionDetailSchema = sessionSummarySchema
  .extend({
    categoryAncestorIds: z.array(z.uuid()),
    hasAudio: z.boolean(),
    timelineVersion: z.number().int().describe('Send it back when reordering; 409 TIMELINE_CONFLICT if it changed'),
    mediaVersion: z.number().int().describe('Class audio version: append ?v=<mediaVersion> to /audio and /peaks (they are cached)'),
    assets: z.array(sessionAssetSchema).describe('Audio parts in order; times in the transcript are global'),
  })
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

export class CreateSessionDto extends createZodDto(
  z
    .object({
      topicId: z.uuid(),
      title: z.string().trim().min(1).max(200),
      language: z.string().regex(/^[a-z]{2}$|^auto$/).default('es'),
      heldOn: z.iso.date().nullable().optional(),
    })
    .meta({ id: 'CreateSessionRequest' }),
) {}

export class ReorderAssetsDto extends createZodDto(
  z
    .object({
      assetIds: z.array(z.uuid()).min(1).max(200).describe('Every audio of the class, in the new order'),
      version: z.number().int().min(0).describe('timelineVersion you loaded'),
    })
    .meta({ id: 'ReorderAssetsRequest' }),
) {}

export class SessionAssetParamDto extends createZodDto(z.object({ id: z.uuid(), assetId: z.uuid() })) {}
