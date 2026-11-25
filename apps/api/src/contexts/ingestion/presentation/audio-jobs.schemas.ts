import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AUDIO_JOB_STATES } from '../domain/audio-job-state';

const state = z.enum(AUDIO_JOB_STATES).describe('WAITING_TRANSCRIPTION_API is normal: show "waiting, resumes automatically"');

export const audioJobSchema = z
  .object({
    id: z.uuid(),
    state,
    stateReason: z.string().nullable(),
    attempt: z.number().int(),
    remoteStatus: z.string().nullable(),
    remoteProgress: z.number().nullable(),
    lastErrorCode: z.string().nullable(),
    submittedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AudioJob' });
export class AudioJobDto extends createZodDto(audioJobSchema) {}

export const audioJobListSchema = z.object({ items: z.array(audioJobSchema) }).meta({ id: 'AudioJobList' });
export class AudioJobListDto extends createZodDto(audioJobListSchema) {}

export const audioJobDetailSchema = audioJobSchema
  .extend({
    sessionId: z.uuid().nullable().describe('Class session this upload created (link to /sessions/{id})'),
    events: z.array(z.object({ fromState: state.nullable(), toState: state, reason: z.string().nullable(), at: z.iso.datetime() })),
  })
  .meta({ id: 'AudioJobDetail' });
export class AudioJobDetailDto extends createZodDto(audioJobDetailSchema) {}

export const providerStatusSchema = z
  .object({
    breaker: z.object({
      status: z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']),
      reason: z.string().nullable(),
      openedAt: z.iso.datetime().nullable(),
      cooldownMs: z.number().int(),
      lastProbeAt: z.iso.datetime().nullable(),
      lastProbeOk: z.boolean().nullable(),
    }),
    jobs: z.partialRecord(z.enum(AUDIO_JOB_STATES), z.number().int()).describe('Job count per state (states with no jobs omitted)'),
  })
  .meta({ id: 'TranscriptionProviderStatus' });
export class ProviderStatusDto extends createZodDto(providerStatusSchema) {}

export class AudioJobIdParamDto extends createZodDto(z.object({ id: z.uuid() })) {}
