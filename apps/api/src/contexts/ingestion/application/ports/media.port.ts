export const MEDIA_PROCESSOR = Symbol('MEDIA_PROCESSOR');
export const MEDIA_FILES = Symbol('MEDIA_FILES');

export interface PreparedAudio {
  readonly sha256: string;
  readonly durationSec: number;
  readonly transcription: { readonly path: string; readonly sizeBytes: number };
  readonly playback: { readonly path: string; readonly sizeBytes: number };
  readonly peaks: { readonly path: string };
}

/** The file is unreadable or has no audio: retrying cannot help. */
export class MediaRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaRejected';
  }
}

/** Go media-worker: probe, transcode (Opus 16 kHz mono + playback), hash, peaks. */
export interface MediaProcessor {
  /** Throws MediaRejected (permanent) or any other error (retry later). */
  prepare(input: { uploadId: string; audioJobId: string }): Promise<PreparedAudio>;
}

/** Read access to prepared media (relative paths on the media volume). */
export interface MediaFiles {
  readChunk(relativePath: string, offset: number, length: number): Promise<Buffer>;
}
