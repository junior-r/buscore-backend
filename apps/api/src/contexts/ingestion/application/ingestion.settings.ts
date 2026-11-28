export const INGESTION_SETTINGS = Symbol('INGESTION_SETTINGS');

export interface IngestionSettings {
  readonly uploadMaxBytes: number;
  readonly chunkBytes: number;
  readonly maxAttempts: number;
  /** Poll the provider when a job has had no webhook/poll signal for this long. */
  readonly remotePollAfterMs: number;
  /** Poll interval while the provider is transcribing, for progress bars (it sends no progress webhook). */
  readonly remoteProgressPollMs: number;
  /** How often a job waiting behind older uploads re-checks its turn. */
  readonly queueRecheckMs: number;
  /** WAITING jobs resumed per recovery tick, oldest first. */
  readonly resumeBatch: number;
}
