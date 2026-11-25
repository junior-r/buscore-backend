import type { RemoteTranscript } from '../../domain/remote-job';

export const TRANSCRIPT_STORE = Symbol('TRANSCRIPT_STORE');

export interface StoredTranscriptRef {
  readonly transcriptId: string;
  /** False when this (audioJob, attempt) was already stored: ingestion is idempotent. */
  readonly created: boolean;
}

/** BusCore's own copy of transcripts (the provider may purge them). Call inside a unit of work. */
export interface TranscriptStore {
  save(input: { audioJobId: string; sessionId: string; attempt: number; provider: string; transcript: RemoteTranscript }): Promise<StoredTranscriptRef>;
}
