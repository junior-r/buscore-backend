export const PIPELINE = Symbol('PIPELINE');

/**
 * Enqueues pipeline steps with deterministic ids (`<step>.<jobId>.<attempt>`), so enqueueing the
 * same step twice is harmless. Implemented with BullMQ.
 */
export interface Pipeline {
  prepare(audioJobId: string): Promise<void>;
  submit(audioJobId: string, attempt: number): Promise<void>;
  /** Re-check a submission later (an older job is still ahead in the queue). */
  submitLater(audioJobId: string, attempt: number, delayMs: number): Promise<void>;
  checkRemote(audioJobId: string, attempt: number, delayMs: number): Promise<void>;
  processInbox(source: string, messageId: string): Promise<void>;
  index(audioJobId: string, attempt: number): Promise<void>;
  /**
   * `delayMs` > 0 when waiting for AI quota (the job stays ENRICHING). `run` distinguishes runs of
   * the same attempt ('start', or the job version after a deferral) so a deferral never collides
   * with the job that is currently running.
   */
  enrich(audioJobId: string, attempt: number, delayMs: number, run: string): Promise<void>;
  /** Rebuild the concatenated class audio; `version` from LectureRegistry.requestMedia. */
  sessionMedia(sessionId: string, version: number): Promise<void>;
}
