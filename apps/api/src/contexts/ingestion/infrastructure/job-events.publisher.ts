import { Inject, Injectable } from '@nestjs/common';
import { ClientEventBus } from '../../../platform/events/client-event-bus';
import type { PublishedEvent } from '../../../platform/outbox/outbox-relay.service';
import { CATALOG_QUERIES, type CatalogQueries } from '../../catalog/application';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { jobProgress, stageProgress } from '../../../shared-kernel/domain/job-progress';
import type { StateChangedPayload } from '../application/job-transitions';
import type { JobProgressNotifier } from '../application/ports/job-progress.port';
import type { AudioJob } from '../domain/audio-job';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../application/ports/audio-job.repository';

/**
 * Outbox `AudioJobStateChanged` → SSE `audio-job.updated`, with its RBAC audience resolved once here.
 * Also sends progress-only updates (same state) while the provider transcribes.
 */
@Injectable()
export class JobEventsPublisher implements JobProgressNotifier {
  constructor(
    private readonly bus: ClientEventBus,
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async publish(event: PublishedEvent): Promise<void> {
    const change = event.payload as unknown as StateChangedPayload;
    const context = await this.jobs.eventContext(event.aggregateId);
    if (!context) return;
    const job = await this.jobs.findById(event.aggregateId);
    const remote = job?.state === change.to ? job.remoteProgress : null;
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
        progress: jobProgress(change.to, remote),
        stageProgress: stageProgress(change.to, remote),
      },
    });
  }

  async progressChanged(job: AudioJob): Promise<void> {
    const context = await this.jobs.eventContext(job.id);
    if (!context) return;
    const scope = await this.catalog.topicScope(context.topicId);
    await this.bus.publish({
      id: this.ids.next(),
      type: 'audio-job.updated',
      occurredAt: new Date().toISOString(),
      audience: { ownerId: context.ownerId, categoryAncestorIds: scope?.categoryAncestorIds ?? [] },
      data: {
        audioJobId: job.id,
        sessionId: context.sessionId,
        state: job.state,
        previousState: job.state,
        attempt: job.attempt,
        reason: job.stateReason,
        transcriptReady: context.transcriptReady,
        progress: jobProgress(job.state, job.remoteProgress),
        stageProgress: stageProgress(job.state, job.remoteProgress),
      },
    });
  }
}
