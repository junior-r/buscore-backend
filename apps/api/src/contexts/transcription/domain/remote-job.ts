/** A transcription job on the provider, in BusCore terms (anti-corruption layer output). */
export type RemoteJobStatus = 'UPLOADING' | 'QUEUED' | 'TRANSCRIBING' | 'DONE' | 'FAILED';

export interface RemoteJob {
  readonly id: string;
  readonly status: RemoteJobStatus;
  readonly progress: number | null;
  /** Provider failure reason, already classified (only when FAILED). */
  readonly failure: RemoteFailure | null;
}

export type RemoteFailure = 'INPUT_REJECTED' | 'PROVIDER_JOB_FAILED' | 'PROVIDER_CANCELLED' | 'PROVIDER_QUOTA';

export interface TranscriptSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly speaker: string | null;
}

export interface RemoteTranscript {
  readonly remoteJobId: string;
  readonly text: string;
  readonly language: string | null;
  readonly model: string | null;
  readonly durationSec: number | null;
  readonly segments: readonly TranscriptSegment[];
}
