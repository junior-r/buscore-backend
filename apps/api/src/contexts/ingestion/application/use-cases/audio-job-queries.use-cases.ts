import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { CATALOG_QUERIES, type CatalogQueries } from '../../../catalog/application';
import { asSubject, buildAbility, type Action, type Principal } from '../../../identity/application';
import { LECTURE_REGISTRY, type LectureRegistry } from '../../../lectures/application';
import { ProviderCircuit, type BreakerState } from '../../../transcription/application';
import type { AudioJob } from '../../domain/audio-job';
import type { AudioJobState } from '../../domain/audio-job-state';
import { AudioJobNotFound, AudioJobNotRetryable, IngestionForbidden } from '../../domain/ingestion-errors';
import { JobTransitions } from '../job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobEventView, type AudioJobRepository } from '../ports/audio-job.repository';
import { FRESH_REMOTE } from './provider-failures';

export interface AudioJobDetail {
  readonly job: AudioJob;
  readonly sessionId: string | null;
  readonly events: AudioJobEventView[];
}

/** Reads for the job status UI, plus the admin retry. */
@Injectable()
export class AudioJobQueries {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly circuit: ProviderCircuit,
    private readonly transitions: JobTransitions,
  ) {}

  listMine(actor: Principal, limit = 50): Promise<AudioJob[]> {
    return this.jobs.listByOwner(actor.userId, limit);
  }

  async get(actor: Principal, id: string): Promise<AudioJobDetail> {
    const job = await this.authorized(actor, id, 'read');
    const [events, context] = await Promise.all([this.jobs.events(id), this.jobs.eventContext(id)]);
    return { job, sessionId: context?.sessionId ?? null, events };
  }

  /**
   * FAILED_PERMANENT → READY_FOR_TRANSCRIPTION (fresh provider attempt), or → UPLOADED when the
   * audio was never prepared (media failure). Needs content:write where the session is.
   */
  async retry(actor: Principal, id: string): Promise<AudioJob> {
    const job = await this.authorized(actor, id, 'update');
    if (job.state !== 'FAILED_PERMANENT') throw new AudioJobNotRetryable();
    const asset = await this.lectures.assetForTranscription(job.assetId);
    const target = asset?.transcriptionPath ? 'READY_FOR_TRANSCRIPTION' : 'UPLOADED';
    const moved = await this.transitions.move(job, target, `Retried by ${actor.displayName}`, {
      ...FRESH_REMOTE,
      attempt: job.attempt + 1,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    if (!moved) throw new AudioJobNotRetryable();
    return moved;
  }

  async providerStatus(): Promise<{ breaker: BreakerState; jobs: Partial<Record<AudioJobState, number>> }> {
    return { breaker: await this.circuit.state(), jobs: await this.jobs.countByState() };
  }

  /** Owners always see their jobs; others need the CASL action on the session's category. */
  private async authorized(actor: Principal, id: string, action: Action): Promise<AudioJob> {
    const job = await this.jobs.findById(id);
    if (!job) throw new AudioJobNotFound();
    const isOwner = job.ownerId === actor.userId;
    if (isOwner && action === 'read') return job;
    const topicId = await this.jobs.topicOf(id);
    const scope = topicId ? await this.catalog.topicScope(topicId) : null;
    const ability = buildAbility(actor, this.clock.now());
    const subject = asSubject('Content', { categoryAncestorIds: [...(scope?.categoryAncestorIds ?? [])] });
    if (!ability.can(action, subject)) {
      if (isOwner || ability.can('read', subject)) throw new IngestionForbidden();
      throw new AudioJobNotFound();
    }
    return job;
  }
}
