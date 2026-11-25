import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { accessScope, asSubject, buildAbility, type Principal } from '../../../identity/application';
import { MediaNotReady, SessionNotFound, TranscriptNotReady, type MediaKind, type SessionDetail, type TranscriptView } from '../../domain/session';
import { SESSION_QUERIES, type SessionPage, type SessionQueries } from '../ports/session-queries.port';

/**
 * Reads of class sessions (list, detail, transcript, media). Access = `content:read` on the
 * session's category subtree. Hidden and missing sessions answer the same SESSION_NOT_FOUND.
 */
@Injectable()
export class SessionReads {
  constructor(
    @Inject(SESSION_QUERIES) private readonly sessions: SessionQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  list(actor: Principal, filter: { topicId?: string; limit: number; cursor?: string }): Promise<SessionPage> {
    return this.sessions.list(accessScope(actor, 'content:read', this.clock.now()), filter);
  }

  async get(actor: Principal, id: string): Promise<SessionDetail> {
    const session = await this.sessions.findById(id);
    if (!session || !this.canRead(actor, session)) throw new SessionNotFound();
    return session;
  }

  async transcript(actor: Principal, id: string): Promise<TranscriptView> {
    await this.get(actor, id);
    const transcript = await this.sessions.currentTranscript(id);
    if (!transcript) throw new TranscriptNotReady();
    return transcript;
  }

  /** Authorizes, then returns where the file is (presentation streams it with Range support). */
  async media(actor: Principal, id: string, kind: MediaKind): Promise<{ path: string; mimeType: string }> {
    await this.get(actor, id);
    const file = await this.sessions.mediaFile(id, kind);
    if (!file) throw new MediaNotReady();
    return file;
  }

  private canRead(actor: Principal, session: SessionDetail): boolean {
    const subject = asSubject('Content', { categoryAncestorIds: [...session.categoryAncestorIds] });
    return buildAbility(actor, this.clock.now()).can('read', subject);
  }
}
