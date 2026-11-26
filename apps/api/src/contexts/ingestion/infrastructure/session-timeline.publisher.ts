import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { ClientEventBus } from '../../../platform/events/client-event-bus';
import { CATALOG_QUERIES, type CatalogQueries } from '../../catalog/application';
import { LECTURE_REGISTRY, type LectureRegistry } from '../../lectures/application';

/**
 * SSE `session.timeline.updated`: the audio list of a class changed (`order`) or its class audio
 * was rebuilt (`media`). Clients refetch the session, its transcript and the player source.
 */
@Injectable()
export class SessionTimelinePublisher {
  constructor(
    private readonly bus: ClientEventBus,
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async publish(sessionId: string, reason: 'order' | 'media'): Promise<void> {
    const session = await this.lectures.sessionForAppend(sessionId);
    if (!session) return;
    const scope = await this.catalog.topicScope(session.topicId);
    await this.bus.publish({
      id: this.ids.next(),
      type: 'session.timeline.updated',
      occurredAt: new Date().toISOString(),
      audience: { ownerId: session.ownerId, categoryAncestorIds: scope?.categoryAncestorIds ?? [] },
      data: { sessionId, reason },
    });
  }
}
