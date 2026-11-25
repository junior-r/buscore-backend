import { Inject, Injectable } from '@nestjs/common';
import { OUTBOX, type Outbox } from '../../../shared-kernel/application/outbox.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared-kernel/application/unit-of-work.port';
import type { AudioJob } from '../domain/audio-job';
import { canTransition, type AudioJobState } from '../domain/audio-job-state';
import { IllegalTransition } from '../domain/ingestion-errors';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository, type JobPatch } from './ports/audio-job.repository';

export const AUDIO_JOB_STATE_CHANGED = 'AudioJobStateChanged';

export interface StateChangedPayload {
  readonly from: AudioJobState;
  readonly to: AudioJobState;
  readonly attempt: number;
  readonly reason: string | null;
}

/**
 * The only way to change an AudioJob's state: checks the transition table, updates
 * conditionally (state + version) and writes the outbox event in the same transaction.
 */
@Injectable()
export class JobTransitions {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(OUTBOX) private readonly outbox: Outbox,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
  ) {}

  /** Returns the updated job, or null if another worker changed it first (then do nothing). */
  async move(job: AudioJob, to: AudioJobState, reason: string | null = null, patch: JobPatch = {}): Promise<AudioJob | null> {
    if (!canTransition(job.state, to)) throw new IllegalTransition(job.state, to);
    const next: AudioJob = { ...job, ...patch, state: to, stateReason: reason, version: job.version + 1 };
    const moved = await this.uow.run(async () => {
      if (!(await this.jobs.transition(job, to, reason, patch))) return false;
      const payload: StateChangedPayload = { from: job.state, to, attempt: next.attempt, reason };
      await this.outbox.add({ aggregateType: 'AudioJob', aggregateId: job.id, type: AUDIO_JOB_STATE_CHANGED, payload: { ...payload } });
      return true;
    });
    return moved ? next : null;
  }

  /** Conditional field update without a state change. */
  async patch(job: AudioJob, patch: JobPatch): Promise<AudioJob | null> {
    return (await this.jobs.patch(job, patch)) ? { ...job, ...patch, version: job.version + 1 } : null;
  }
}
