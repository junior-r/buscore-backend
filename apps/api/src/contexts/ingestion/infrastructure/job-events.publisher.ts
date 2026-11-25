import { Inject, Injectable } from '@nestjs/common';
import { ClientEventBus } from '../../../platform/events/client-event-bus';
import type { PublishedEvent } from '../../../platform/outbox/outbox-relay.service';
import { CATALOG_QUERIES, type CatalogQueries } from '../../catalog/application';
import type { StateChangedPayload } from '../application/job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../application/ports/audio-job.repository';

/** Outbox `AudioJobStateChanged` → SSE `audio-job.updated`, with its RBAC audience resolved once here. */
@Injectable()
export class JobEventsPublisher {
  constructor(
    private readonly bus: ClientEventBus,
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
  ) {}

  async publish(event: PublishedEvent): Promise<void> {
    const change = event.payload as unknown as StateChangedPayload;
    const context = await this.jobs.eventContext(event.aggregateId);
    if (!context) return;
    const scope = await this.catalog.topicScope(context.topicId);
    await this.bus.publish({
      id: event.id,
      type: 'audio-job.updated',
      occurredAt: new Date().toISOString(),
      audience: { ownerId: context.ownerId, categoryAncestorIds: scope?.categoryAncestorIds ?? [] },
      data: {
        audioJobId: event.aggregateId,
        sessionId: context.sessionId,
        state: change.to,
        previousState: change.from,
        attempt: change.attempt,
        reason: change.reason,
        transcriptReady: context.transcriptReady,
      },
    });
  }
}
