import { DomainError, type DomainErrorKind } from '../../../shared-kernel/domain/domain-error';

export type SessionStatus = 'DRAFT' | 'PROCESSING' | 'READY' | 'PARTIAL';

/** Latest processing job of a session, for status badges (read model). */
export interface SessionJob {
  readonly id: string;
  readonly state: string;
  readonly stateReason: string | null;
  readonly updatedAt: Date;
  /** Overall 0..1 for a status bar; null when there is no bar (failed, cancelled). */
  readonly progress: number | null;
  /** Current step's own progress when it reports one (transcription). */
  readonly stageProgress: number | null;
  /** Older uploads that will be sent to transcription first (FIFO); null once it was sent. */
  readonly queueAhead: number | null;
  /** Provider-side status while it transcribes (QUEUED = waiting for the GPU). */
  readonly remoteStatus: string | null;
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

/** One audio part of a class, in timeline order. */
export interface SessionAsset {
  readonly id: string;
  readonly position: number;
  readonly originalFilename: string;
  readonly durationSec: number | null;
  /** Where this part starts in the class audio (sum of the parts before it). */
  readonly offsetMs: number;
  readonly transcriptReady: boolean;
  readonly job: SessionJob | null;
}

export interface SessionDetail extends SessionSummary {
  /** Root → session's category, inclusive (for CASL checks and breadcrumbs). */
  readonly categoryAncestorIds: readonly string[];
  readonly ownerId: string;
  readonly hasAudio: boolean;
  /** Bumped on every add / reorder / delete; sent back when reordering (409 if stale). */
  readonly timelineVersion: number;
  /** Version of the class audio being served; add it to the audio/peaks URL to bust caches. */
  readonly mediaVersion: number;
  readonly assets: readonly SessionAsset[];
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
export class TimelineConflict extends define('TIMELINE_CONFLICT', 'CONFLICT', 'The audio list changed since you loaded it; reload and try again') {}
export class TimelineMismatch extends define('TIMELINE_MISMATCH', 'INVALID', 'The new order must list every audio of the class exactly once') {}
export class AssetNotFound extends define('ASSET_NOT_FOUND', 'NOT_FOUND', 'Audio not found in this class') {}
export class AssetBusy extends define('ASSET_BUSY', 'CONFLICT', 'This audio is still being processed; remove it when it finishes') {}
export class SessionForbidden extends define('FORBIDDEN', 'FORBIDDEN', 'You may not change this class') {}

/** A new order is valid when it lists exactly the current audio ids, each once. */
export function isSameAssetSet(current: readonly string[], next: readonly string[]): boolean {
  if (current.length !== next.length || new Set(next).size !== next.length) return false;
  const have = new Set(current);
  return next.every((id) => have.has(id));
}

/** Global segment index and times: each part's segments shifted by its offset. */
export function mergeTimeline<T extends { startMs: number; endMs: number }>(parts: readonly { offsetMs: number; segments: readonly T[] }[]): (T & { idx: number })[] {
  let idx = 0;
  return parts.flatMap((p) => p.segments.map((s) => ({ ...s, idx: idx++, startMs: s.startMs + p.offsetMs, endMs: s.endMs + p.offsetMs })));
}
