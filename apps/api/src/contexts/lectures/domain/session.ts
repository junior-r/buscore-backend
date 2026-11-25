import { DomainError, type DomainErrorKind } from '../../../shared-kernel/domain/domain-error';

export type SessionStatus = 'DRAFT' | 'PROCESSING' | 'READY' | 'PARTIAL';

/** Latest processing job of a session, for status badges (read model). */
export interface SessionJob {
  readonly id: string;
  readonly state: string;
  readonly stateReason: string | null;
  readonly updatedAt: Date;
}

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly status: SessionStatus;
  readonly language: string;
  readonly heldOn: Date | null;
  readonly durationSec: number | null;
  readonly createdAt: Date;
  readonly topic: { readonly id: string; readonly name: string };
  readonly categoryId: string;
  readonly transcriptReady: boolean;
  readonly latestJob: SessionJob | null;
}

export interface SessionDetail extends SessionSummary {
  /** Root → session's category, inclusive (for CASL checks and breadcrumbs). */
  readonly categoryAncestorIds: readonly string[];
  readonly ownerId: string;
  readonly hasAudio: boolean;
}

export interface TranscriptView {
  readonly transcriptId: string;
  readonly language: string | null;
  readonly model: string | null;
  readonly durationSec: number | null;
  readonly createdAt: Date;
  readonly segments: readonly { idx: number; startMs: number; endMs: number; speaker: string | null; text: string }[];
}

export type MediaKind = 'audio' | 'peaks';

const define = (code: string, kind: DomainErrorKind, message: string) =>
  class extends DomainError {
    readonly code = code;
    readonly kind = kind;
    constructor() {
      super(message);
    }
  };

/** Also used when the session exists but is outside the caller's grants (no id probing). */
export class SessionNotFound extends define('SESSION_NOT_FOUND', 'NOT_FOUND', 'Class session not found') {}
export class TranscriptNotReady extends define('TRANSCRIPT_NOT_READY', 'CONFLICT', 'The transcript is not ready yet') {}
export class MediaNotReady extends define('MEDIA_NOT_READY', 'CONFLICT', 'The audio is still being processed') {}
