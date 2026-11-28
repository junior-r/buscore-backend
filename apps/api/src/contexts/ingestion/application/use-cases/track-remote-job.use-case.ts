import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { LECTURE_REGISTRY, type LectureRegistry } from '../../../lectures/application';
import {
  TRANSCRIPT_STORE,
  TRANSCRIPTION_PROVIDER,
  TranscriptionProviderError,
  type TranscriptionProvider,
  type TranscriptStore,
} from '../../../transcription/application';
import { WAIT_REASONS, type AudioJob } from '../../domain/audio-job';
import { INGESTION_SETTINGS, type IngestionSettings } from '../ingestion.settings';
import { JobTransitions } from '../job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../ports/audio-job.repository';
import { JOB_PROGRESS_NOTIFIER, type JobProgressNotifier } from '../ports/job-progress.port';
import { PIPELINE, type Pipeline } from '../ports/pipeline.port';
import { FRESH_REMOTE, ProviderFailures } from './provider-failures';

/** The job is not remote yet (e.g. a fast webhook beat our own state change): retry later. */
export class NotRemoteYet extends Error {
  constructor(id: string) {
    super(`audio job ${id} is not TRANSCRIBING_REMOTE yet`);
  }
}

/**
 * Applies the provider's job status (from a webhook or a poll). DONE copies the transcript at once
 * (the provider may purge it) and moves to TRANSCRIPT_RECEIVED; the conditional transition makes
 * a webhook/poll race harmless.
 */
@Injectable()
export class TrackRemoteJob {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(TRANSCRIPTION_PROVIDER) private readonly provider: TranscriptionProvider,
    @Inject(TRANSCRIPT_STORE) private readonly transcripts: TranscriptStore,
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(PIPELINE) private readonly pipeline: Pipeline,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(INGESTION_SETTINGS) private readonly settings: IngestionSettings,
    @Inject(JOB_PROGRESS_NOTIFIER) private readonly progress: JobProgressNotifier,
    private readonly transitions: JobTransitions,
    private readonly failures: ProviderFailures,
  ) {}

  /** Scheduled poll. `attempt` guards against polls left over from an older submission. */
  async poll(audioJobId: string, attempt: number): Promise<void> {
    const job = await this.jobs.findById(audioJobId);
    if (job?.state === 'TRANSCRIBING_REMOTE' && job.attempt === attempt) await this.check(job);
  }

  /** Webhook: the provider says this job changed. */
  async onProviderEvent(remoteJobId: string): Promise<void> {
    const job = await this.jobs.findByRemoteJobId(remoteJobId);
    if (!job) return; // not ours (or an older attempt): nothing to do
    if (job.state === 'SUBMITTING') throw new NotRemoteYet(job.id);
    if (job.state === 'TRANSCRIBING_REMOTE') await this.check(job);
  }

  private async check(job: AudioJob): Promise<void> {
    let remote;
    try {
      remote = await this.provider.getJob(job.remoteJobId!);
    } catch (error) {
      if (!(error instanceof TranscriptionProviderError)) throw error;
      // Unreachable while it works for us: park it; resume re-checks before uploading anything.
      return this.failures.handle(job, error, true);
    }

    if (!remote) return this.failures.resubmitOrFail(job, 'PROVIDER_LOST_JOB', 'The transcription service no longer knows this job');

    switch (remote.status) {
      case 'DONE':
        return this.ingest(job);
      case 'FAILED':
        if (remote.failure === 'PROVIDER_JOB_FAILED') return this.failures.resubmitOrFail(job, 'TRANSCRIPTION_FAILED', 'Transcription failed on the provider');
        if (remote.failure === 'PROVIDER_QUOTA') {
          await this.transitions.move(job, 'WAITING_TRANSCRIPTION_API', WAIT_REASONS.PROVIDER_QUOTA, {
            ...FRESH_REMOTE,
            attempt: job.attempt + 1,
            lastErrorCode: 'QUOTA_EXCEEDED',
            lastErrorMessage: 'Provider quota exceeded',
          });
          return;
        }
        await this.transitions.move(job, 'FAILED_PERMANENT', remote.failure === 'PROVIDER_CANCELLED' ? 'Cancelled on the transcription service' : 'The audio could not be transcribed', {
          lastErrorCode: remote.failure ?? 'FAILED',
          lastErrorMessage: `Provider job ${remote.id} failed`,
        });
        return;
      default: {
        // Still queued/working. Long QUEUED is normal (provider GPU busy): no timeout to failure.
        const updated = await this.transitions.patch(job, { remoteStatus: remote.status, remoteProgress: remote.progress, lastRemoteSignal: this.clock.now() });
        if (!updated) return;
        if (remote.progress !== job.remoteProgress) await this.progress.progressChanged(updated);
        // Transcribing: poll often for the progress bar. Queued behind other GPU work: less often.
        const delay = remote.status === 'TRANSCRIBING' ? this.settings.remoteProgressPollMs : Math.min(this.settings.remotePollAfterMs, 4 * this.settings.remoteProgressPollMs);
        await this.pipeline.checkRemote(job.id, job.attempt, delay);
      }
    }
  }

  private async ingest(job: AudioJob): Promise<void> {
    const transcript = await this.provider.getTranscript(job.remoteJobId!);
    const asset = await this.lectures.assetForTranscription(job.assetId);
    if (!asset) throw new Error(`audio job ${job.id} has no asset`);
    await this.uow.run(async () => {
      const stored = await this.transcripts.save({ audioJobId: job.id, sessionId: asset.sessionId, attempt: job.attempt, provider: job.provider, transcript });
      await this.lectures.attachTranscript(asset.assetId, stored.transcriptId);
      const moved = await this.transitions.move(job, 'TRANSCRIPT_RECEIVED', null, {
        remoteStatus: 'DONE',
        remoteProgress: 1,
        lastRemoteSignal: this.clock.now(),
        completedAt: this.clock.now(),
      });
      // Lost the race to another webhook/poll: roll back our copy, theirs is committed.
      if (!moved) throw new AlreadyIngested();
    }).catch((error: unknown) => {
      if (!(error instanceof AlreadyIngested)) throw error;
    });
  }
}

class AlreadyIngested extends Error {}
