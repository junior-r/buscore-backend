import type { RemoteJob, RemoteTranscript } from '../../domain/remote-job';

export const TRANSCRIPTION_PROVIDER = Symbol('TRANSCRIPTION_PROVIDER');

export interface StartUploadInput {
  readonly audioJobId: string;
  readonly title: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export interface RemoteUpload {
  readonly remoteJobId: string;
  readonly uploadUrl: string;
}

/**
 * Resumable submission + results (PROJECT_PROPOSAL §6.4). Methods throw
 * `TranscriptionProviderError` with a BusCore category; never provider-specific errors.
 */
export interface TranscriptionProvider {
  readonly name: string;
  /** Creates the remote job before any byte is sent (tus creation). Persist the result first. */
  startUpload(input: StartUploadInput): Promise<RemoteUpload>;
  /** Bytes the provider already has. Throws UPLOAD_GONE if the upload was purged. */
  uploadOffset(uploadUrl: string): Promise<number>;
  /** Sends one chunk at `offset`; returns the new offset. */
  uploadChunk(uploadUrl: string, offset: number, chunk: Buffer): Promise<number>;
  /** null when the provider no longer knows the job (purged or never finished). */
  getJob(remoteJobId: string): Promise<RemoteJob | null>;
  /** The finished transcript (status DONE). */
  getTranscript(remoteJobId: string): Promise<RemoteTranscript>;
  /** Cheap reachability check for the breaker (health + upload endpoint). */
  probe(): Promise<boolean>;
}
