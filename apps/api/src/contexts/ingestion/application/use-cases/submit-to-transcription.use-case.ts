import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { LECTURE_REGISTRY, type LectureRegistry } from '../../../lectures/application';
import {
  ProviderCircuit,
  TRANSCRIPTION_PROVIDER,
  TranscriptionProviderError,
  type TranscriptionProvider,
} from '../../../transcription/application';
import { hasAttemptsLeft, WAIT_REASONS, type AudioJob } from '../../domain/audio-job';
import { SUBMITTABLE_STATES } from '../../domain/audio-job-state';
import { INGESTION_SETTINGS, type IngestionSettings } from '../ingestion.settings';
import { JobTransitions } from '../job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../ports/audio-job.repository';
import { MEDIA_FILES, type MediaFiles } from '../ports/media.port';
import { PIPELINE, type Pipeline } from '../ports/pipeline.port';
import { FRESH_REMOTE, ProviderFailures } from './provider-failures';

/**
 * Sends the prepared audio to the provider with persist-before-send (PROJECT_PROPOSAL §6.4):
 *   0. an older upload is still waiting to be sent → re-check later (FIFO by upload time);
 *   1. breaker not CLOSED → WAITING_TRANSCRIPTION_API (resumed by the recovery sweeper);
 *   2. no remote upload yet → create it and store its id/URL before any byte is sent;
 *   3. remote job already past UPLOADING (crash after the last chunk) → just mark it remote;
 *   4. otherwise resume from the provider's offset (HEAD) and send the rest in chunks.
 * A crash anywhere resumes from step 2–4 without creating a second transcription.
 */
@Injectable()
export class SubmitToTranscription {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(TRANSCRIPTION_PROVIDER) private readonly provider: TranscriptionProvider,
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(MEDIA_FILES) private readonly files: MediaFiles,
    @Inject(PIPELINE) private readonly pipeline: Pipeline,
    @Inject(INGESTION_SETTINGS) private readonly settings: IngestionSettings,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly circuit: ProviderCircuit,
    private readonly transitions: JobTransitions,
    private readonly failures: ProviderFailures,
  ) {}

  async execute(audioJobId: string, attempt: number): Promise<void> {
    let job = await this.jobs.findById(audioJobId);
    // Stale or duplicate queue entry: another run already moved the job on.
    if (!job || !SUBMITTABLE_STATES.includes(job.state) || job.attempt !== attempt) return;

    if (!(await this.circuit.isClosed())) {
      if (job.state !== 'WAITING_TRANSCRIPTION_API') await this.transitions.move(job, 'WAITING_TRANSCRIPTION_API', WAIT_REASONS.BREAKER_OPEN);
      return;
    }
    // A job that already started sending bytes keeps going; a new one waits for its turn.
    if (!job.remoteUploadUrl && (await this.jobs.countAheadForSubmission(job)) > 0) {
      await this.pipeline.submitLater(job.id, job.attempt, this.settings.queueRecheckMs);
      return;
    }
    if (job.state !== 'SUBMITTING') job = await this.transitions.move(job, 'SUBMITTING', null, { lastErrorCode: null, lastErrorMessage: null });
    if (!job) return;

    try {
      await this.upload(job);
    } catch (error) {
      if (!(error instanceof TranscriptionProviderError)) throw error;
      const current = await this.jobs.findById(audioJobId);
      if (current?.state === 'SUBMITTING') await this.failures.handle(current, error);
    }
  }

  private async upload(initial: AudioJob): Promise<void> {
    let job = initial;
    const asset = await this.lectures.assetForTranscription(job.assetId);
    if (!asset?.transcriptionPath || !asset.transcriptionSizeBytes) throw new Error(`audio job ${job.id} has no prepared audio`);
    const size = asset.transcriptionSizeBytes;

    for (;;) {
      if (!job.remoteUploadUrl) {
        const remote = await this.provider.startUpload({
          audioJobId: job.id,
          title: `BC-${job.id} · ${asset.sessionTitle}`.slice(0, 200),
          filename: `BC-${job.id}.ogg`,
          mimeType: 'audio/ogg',
          sizeBytes: size,
        });
        // Persist before send: after a crash we resume this upload instead of creating another.
        const saved = await this.transitions.patch(job, { remoteJobId: remote.remoteJobId, remoteUploadUrl: remote.uploadUrl });
        if (!saved) return; // another worker owns the job now
        job = saved;
      } else if (job.remoteJobId) {
        const remote = await this.provider.getJob(job.remoteJobId);
        if (remote && remote.status !== 'UPLOADING') return this.markRemote(job); // all bytes arrived before a crash
      }

      let offset: number;
      try {
        offset = await this.provider.uploadOffset(job.remoteUploadUrl!);
      } catch (error) {
        if (!(error instanceof TranscriptionProviderError) || error.category !== 'UPLOAD_GONE') throw error;
        // The provider purged the unfinished upload: start a new one (new attempt).
        if (!hasAttemptsLeft(job, this.settings.maxAttempts)) {
          await this.transitions.move(job, 'FAILED_PERMANENT', 'Upload to the transcription service kept disappearing', {
            lastErrorCode: 'UPLOAD_GONE',
            lastErrorMessage: error.message,
          });
          return;
        }
        const reset = await this.transitions.patch(job, { ...FRESH_REMOTE, attempt: job.attempt + 1 });
        if (!reset) return;
        job = reset;
        continue;
      }

      while (offset < size) {
        const chunk = await this.files.readChunk(asset.transcriptionPath, offset, Math.min(this.settings.chunkBytes, size - offset));
        offset = await this.provider.uploadChunk(job.remoteUploadUrl!, offset, chunk);
      }
      return this.markRemote(job);
    }
  }

  private async markRemote(job: AudioJob): Promise<void> {
    const now = this.clock.now();
    const moved = await this.transitions.move(job, 'TRANSCRIBING_REMOTE', null, {
      submittedAt: now,
      lastRemoteSignal: now,
      remoteStatus: 'QUEUED',
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    if (!moved) return;
    await this.circuit.recordSuccess();
    // Safety net if the webhook never arrives; the reconciler covers lost schedules too.
    // First poll soon, so the progress bar starts moving when the provider picks the job up.
    await this.pipeline.checkRemote(moved.id, moved.attempt, Math.min(this.settings.remotePollAfterMs, 4 * this.settings.remoteProgressPollMs));
  }
}
