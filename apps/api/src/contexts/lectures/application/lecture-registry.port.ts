export const LECTURE_REGISTRY = Symbol('LECTURE_REGISTRY');

export type AudioSource = 'MOBILE_RECORDING' | 'MOBILE_IMPORT' | 'WEB_UPLOAD';

export interface NewLectureUpload {
  readonly sessionId: string;
  readonly topicId: string;
  readonly ownerId: string;
  readonly title: string;
  readonly language: string;
  readonly heldOn: Date | null;
  readonly asset: {
    readonly id: string;
    /** tus upload id (= audio job id): the file name on the uploads volume. */
    readonly originalPath: string;
    readonly mimeType: string;
    readonly originalFilename: string;
    readonly sizeBytes: number;
    readonly declaredSha256: string | null;
    readonly recordedAt: Date | null;
    readonly source: AudioSource;
  };
}

export interface PreparedMedia {
  readonly sha256: string;
  readonly durationSec: number;
  readonly transcriptionPath: string;
  readonly transcriptionSizeBytes: number;
  readonly playbackPath: string;
  readonly peaksPath: string;
}

export interface AssetForTranscription {
  readonly assetId: string;
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly transcriptionPath: string | null;
  readonly transcriptionSizeBytes: number | null;
}

/** What ingestion needs from the lectures context. Call writes inside a unit of work. */
export interface LectureRegistry {
  createUpload(input: NewLectureUpload): Promise<void>;
  recordPreparedMedia(assetId: string, media: PreparedMedia): Promise<void>;
  assetForTranscription(assetId: string): Promise<AssetForTranscription | null>;
  attachTranscript(sessionId: string, transcriptId: string): Promise<void>;
}
