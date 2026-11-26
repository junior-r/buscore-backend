export const LECTURE_REGISTRY = Symbol('LECTURE_REGISTRY');

export type AudioSource = 'MOBILE_RECORDING' | 'MOBILE_IMPORT' | 'WEB_UPLOAD';

/** Outbox event: the ordered audio of a class changed (append, prepared, reorder, delete). */
export const SESSION_TIMELINE_CHANGED = 'SessionTimelineChanged';

export interface NewAsset {
  readonly id: string;
  /** tus upload id (= audio job id): the file name on the uploads volume. */
  readonly originalPath: string;
  readonly mimeType: string;
  readonly originalFilename: string;
  readonly sizeBytes: number;
  readonly declaredSha256: string | null;
  readonly recordedAt: Date | null;
  readonly source: AudioSource;
}

export interface NewLectureUpload {
  readonly sessionId: string;
  readonly topicId: string;
  readonly ownerId: string;
  readonly title: string;
  readonly language: string;
  readonly heldOn: Date | null;
  readonly asset: NewAsset;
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

/** Where new audio may be appended: the class's topic and owner (for authorization). */
export interface SessionForAppend {
  readonly sessionId: string;
  readonly topicId: string;
  readonly ownerId: string;
}

/** The class's prepared audio in order, for building the concatenated class audio. */
export interface TimelineMedia {
  readonly sessionId: string;
  readonly playbackPaths: readonly string[];
  readonly peaksPaths: readonly string[];
}

/** What ingestion needs from the lectures context. Call writes inside a unit of work. */
export interface LectureRegistry {
  createUpload(input: NewLectureUpload): Promise<void>;
  sessionForAppend(sessionId: string): Promise<SessionForAppend | null>;
  /** Appends at the end of the class (position = last + 1) and bumps the timeline version. */
  appendAsset(sessionId: string, ownerId: string, asset: NewAsset): Promise<void>;
  /** Stores the prepared files and the class duration (sum of its audio). Returns the session id. */
  recordPreparedMedia(assetId: string, media: PreparedMedia): Promise<string>;
  assetForTranscription(assetId: string): Promise<AssetForTranscription | null>;
  attachTranscript(assetId: string, transcriptId: string): Promise<void>;
  /** Reserves the next class-audio rebuild number (monotonic per session). */
  requestMedia(sessionId: string): Promise<number>;
  /** Latest requested rebuild number, to skip stale jobs. */
  mediaRequested(sessionId: string): Promise<number | null>;
  timelineMedia(sessionId: string): Promise<TimelineMedia | null>;
  /** Applies a rebuild only if it is newer than the one in place. Returns false when stale. */
  recordSessionMedia(sessionId: string, version: number, media: { playbackPath: string | null; peaksPath: string | null }): Promise<boolean>;
}
