import type { AudioJob } from '../../domain/audio-job';

export const JOB_PROGRESS_NOTIFIER = Symbol('JOB_PROGRESS_NOTIFIER');

/**
 * Best-effort live progress for clients (SSE hint to refetch). Not part of the outbox: a lost
 * progress event only delays a progress bar, never a state change.
 */
export interface JobProgressNotifier {
  progressChanged(job: AudioJob): Promise<void>;
}
