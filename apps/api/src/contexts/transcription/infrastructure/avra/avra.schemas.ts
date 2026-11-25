import { z } from 'zod';

/** Subset of Avra's JobDto / JobDetailDto (~/dev/avra packages/shared/src/dto.ts) that BusCore reads. */
export const avraJobSchema = z.object({
  id: z.string(),
  status: z.enum(['UPLOADING', 'QUEUED', 'TRANSCRIBING', 'DONE', 'FAILED']),
  progress: z.number().nullable().optional(),
  errorCode: z.enum(['QUOTA_EXCEEDED', 'INVALID_MEDIA', 'TRANSCRIPTION_FAILED', 'CANCELLED']).nullable().optional(),
  durationSec: z.number().nullable().optional(),
  detectedLanguage: z.string().nullable().optional(),
  requestedLanguage: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
});

export const avraJobDetailSchema = avraJobSchema.extend({
  transcriptText: z.string().nullable().optional(),
  segments: z
    .array(z.object({ start: z.number(), end: z.number(), text: z.string(), speaker: z.string().nullable().optional() }))
    .nullable()
    .optional(),
  speakerNames: z.record(z.string(), z.string()).optional(),
});
export type AvraJobDetail = z.infer<typeof avraJobDetailSchema>;

/** `{ statusCode, code, message }`: Avra's error shape, also in tus hook rejections. */
export const avraErrorSchema = z.object({ code: z.string().optional(), message: z.string().optional() });

export const avraWebhookSchema = z.object({
  event: z.enum(['job.done', 'job.failed']),
  deliveryId: z.string().min(1).max(128),
  job: avraJobSchema,
});
