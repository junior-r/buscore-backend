import type { AccessScope } from '../../../../shared-kernel/domain/access-scope';
import type { MediaKind, SessionDetail, SessionSummary, TranscriptView } from '../../domain/session';

export const SESSION_QUERIES = Symbol('SESSION_QUERIES');

export interface SessionPage {
  readonly items: SessionSummary[];
  readonly nextCursor: string | null;
}

/** Read model for sessions. List queries filter by the caller's scope inside SQL. */
export interface SessionQueries {
  list(scope: AccessScope, filter: { topicId?: string; limit: number; cursor?: string }): Promise<SessionPage>;
  findById(id: string): Promise<SessionDetail | null>;
  currentTranscript(sessionId: string): Promise<TranscriptView | null>;
  /** Relative path on the media volume and MIME type, or null while not prepared. */
  mediaFile(sessionId: string, kind: MediaKind): Promise<{ path: string; mimeType: string } | null>;
}
