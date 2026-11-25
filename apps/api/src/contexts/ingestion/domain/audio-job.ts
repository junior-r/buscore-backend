import type { AudioJobState } from './audio-job-state';

export interface AudioJob {
  readonly id: string;
  readonly assetId: string;
  readonly ownerId: string;
  readonly clientUploadId: string;
  readonly state: AudioJobState;
  readonly stateReason: string | null;
  /** Provider submissions so far (0-based). A new remote upload means attempt + 1. */
  readonly attempt: number;
  /** Optimistic concurrency: every transition increments it. */
  readonly version: number;
  readonly provider: string;
  readonly remoteJobId: string | null;
  readonly remoteUploadUrl: string | null;
  readonly remoteStatus: string | null;
  readonly remoteProgress: number | null;
  readonly submittedAt: Date | null;
  readonly lastRemoteSignal: Date | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Waiting reasons shown to users/admins (the UI says "will resume automatically"). */
export const WAIT_REASONS = {
  BREAKER_OPEN: 'Transcription service unavailable; waiting for it to recover',
  PROVIDER_UNAVAILABLE: 'Transcription service did not respond',
  RATE_LIMITED: 'Transcription service is rate limiting; retrying soon',
  PROVIDER_QUOTA: 'Transcription quota exceeded (admin notified)',
  PROVIDER_AUTH: 'Transcription service rejected our credentials (admin notified)',
  STATUS_UNKNOWN: 'Lost contact with the transcription service while it was working',
} as const;

/** Whether a failed provider attempt may be retried with a new submission. */
export const hasAttemptsLeft = (job: Pick<AudioJob, 'attempt'>, maxAttempts: number): boolean => job.attempt + 1 < maxAttempts;
