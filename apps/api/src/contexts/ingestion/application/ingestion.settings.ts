export const INGESTION_SETTINGS = Symbol('INGESTION_SETTINGS');

export interface IngestionSettings {
  readonly uploadMaxBytes: number;
  readonly chunkBytes: number;
  readonly maxAttempts: number;
  /** Poll the provider when a job has had no webhook/poll signal for this long. */
  readonly remotePollAfterMs: number;
  /** WAITING jobs resumed per recovery tick, oldest first. */
  readonly resumeBatch: number;
}
