import { z } from 'zod';

/**
 * Events pushed to web/mobile over SSE (`/api/v1/events`). The JSON Schemas in
 * contracts/events/ are generated from these Zod schemas. Clients treat events as hints to refetch
 * (TanStack Query invalidation); they never replace the REST reads.
 */
export const audioJobUpdatedSchema = z
  .object({
    audioJobId: z.uuid(),
    sessionId: z.uuid(),
    state: z.string().describe('AudioJob state after the change'),
    previousState: z.string(),
    attempt: z.number().int(),
    reason: z.string().nullable(),
    transcriptReady: z.boolean().describe('True once the session has a transcript'),
  })
  .meta({ id: 'AudioJobUpdatedEvent' });
export type AudioJobUpdated = z.infer<typeof audioJobUpdatedSchema>;

export const CLIENT_EVENT_SCHEMAS = { 'audio-job.updated': audioJobUpdatedSchema } as const;
export type ClientEventType = keyof typeof CLIENT_EVENT_SCHEMAS;

/** Who may receive an event: the owner, plus anyone who can read content in that category subtree. */
export interface EventAudience {
  readonly ownerId: string;
  readonly categoryAncestorIds: readonly string[];
}

export interface ClientEvent {
  /** Outbox event id (UUIDv7): unique and time-ordered. */
  readonly id: string;
  readonly type: ClientEventType;
  readonly occurredAt: string;
  readonly audience: EventAudience;
  readonly data: AudioJobUpdated;
}
