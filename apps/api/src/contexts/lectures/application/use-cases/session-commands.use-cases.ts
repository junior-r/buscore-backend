import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { OUTBOX, type Outbox } from '../../../../shared-kernel/application/outbox.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { CATALOG_QUERIES, type CatalogQueries } from '../../../catalog/application';
import { asSubject, buildAbility, type Principal } from '../../../identity/application';
import { AssetBusy, AssetNotFound, isSameAssetSet, SessionForbidden, SessionNotFound, TimelineConflict, TimelineMismatch } from '../../domain/session';
import { SESSION_TIMELINE_CHANGED } from '../lecture-registry.port';
import { SESSION_COMMANDS, type EditableSession, type SessionCommands } from '../ports/session-commands.port';
import { canChangeSession } from '../session-access';

/**
 * Class editing: an empty class to add audio to later, reorder its audio (optimistic version),
 * remove one. Every change writes `SessionTimelineChanged` so the class audio is rebuilt.
 * Hidden classes answer SESSION_NOT_FOUND, visible but not editable ones FORBIDDEN.
 */
@Injectable()
export class SessionCommandsUseCases {
  constructor(
    @Inject(SESSION_COMMANDS) private readonly sessions: SessionCommands,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
    @Inject(OUTBOX) private readonly outbox: Outbox,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(actor: Principal, input: { topicId: string; title: string; language: string; heldOn: Date | null }): Promise<string> {
    const scope = await this.catalog.topicScope(input.topicId);
    const ability = buildAbility(actor, this.clock.now());
    // asSubject tags the object it gets: one fresh object per subject type.
    const where = () => ({ categoryAncestorIds: [...(scope?.categoryAncestorIds ?? [])] });
    if (!scope || !ability.can('read', asSubject('Content', where()))) throw new SessionNotFound();
    if (!ability.can('create', asSubject('AudioUpload', where()))) throw new SessionForbidden();
    const id = this.ids.next();
    await this.sessions.createSession({ id, topicId: input.topicId, ownerId: actor.userId, title: input.title, language: input.language, heldOn: input.heldOn });
    return id;
  }

  async reorder(actor: Principal, sessionId: string, assetIds: readonly string[], version: number): Promise<void> {
    const session = await this.editable(actor, sessionId);
    if (session.timelineVersion !== version) throw new TimelineConflict();
    if (!isSameAssetSet(session.assetIds, assetIds)) throw new TimelineMismatch();
    await this.uow.run(async () => {
      if (!(await this.sessions.reorder(sessionId, assetIds, version))) throw new TimelineConflict();
      await this.changed(sessionId, 'reorder');
    });
  }

  async removeAsset(actor: Principal, sessionId: string, assetId: string): Promise<void> {
    await this.editable(actor, sessionId);
    await this.uow.run(async () => {
      const result = await this.sessions.removeAsset(sessionId, assetId);
      if (result === 'NOT_FOUND') throw new AssetNotFound();
      if (result === 'BUSY') throw new AssetBusy();
      await this.changed(sessionId, 'remove');
    });
  }

  private async editable(actor: Principal, sessionId: string): Promise<EditableSession> {
    const session = await this.sessions.editable(sessionId);
    const scope = session ? await this.catalog.topicScope(session.topicId) : null;
    const now = this.clock.now();
    if (!session || !scope || !buildAbility(actor, now).can('read', asSubject('Content', { categoryAncestorIds: [...scope.categoryAncestorIds] }))) {
      throw new SessionNotFound();
    }
    if (!canChangeSession(actor, session, scope.categoryAncestorIds, now)) throw new SessionForbidden();
    return session;
  }

  private changed(sessionId: string, reason: string): Promise<void> {
    return this.outbox.add({ aggregateType: 'ClassSession', aggregateId: sessionId, type: SESSION_TIMELINE_CHANGED, payload: { reason } });
  }
}
