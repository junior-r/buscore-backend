import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { OUTBOX, type Outbox } from '../../../../shared-kernel/application/outbox.port';
import { LECTURE_REGISTRY, SESSION_TIMELINE_CHANGED, type LectureRegistry } from '../../../lectures/application';
import { JobTransitions } from '../job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../ports/audio-job.repository';
import { MEDIA_PROCESSOR, MediaRejected, type MediaProcessor } from '../ports/media.port';

/**
 * UPLOADED → PREPARING → READY_FOR_TRANSCRIPTION (or FAILED_PERMANENT for unreadable media).
 * Media-worker outages throw, so the queue retries with backoff; a retry finds PREPARING and
 * simply runs again (the worker is idempotent).
 */
@Injectable()
export class PrepareAudio {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(MEDIA_PROCESSOR) private readonly media: MediaProcessor,
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(OUTBOX) private readonly outbox: Outbox,
    private readonly transitions: JobTransitions,
  ) {}

  async execute(audioJobId: string): Promise<void> {
    let job = await this.jobs.findById(audioJobId);
    if (job?.state === 'UPLOADED') job = await this.transitions.move(job, 'PREPARING');
    if (job?.state !== 'PREPARING') return;

    let prepared;
    try {
      prepared = await this.media.prepare({ uploadId: job.id, audioJobId: job.id });
    } catch (error) {
      if (error instanceof MediaRejected) {
        await this.transitions.move(job, 'FAILED_PERMANENT', 'The file has no readable audio', {
          lastErrorCode: 'INVALID_MEDIA',
          lastErrorMessage: error.message,
        });
        return;
      }
      throw error;
    }

    const ready = job;
    await this.uow.run(async () => {
      const sessionId = await this.lectures.recordPreparedMedia(ready.assetId, {
        sha256: prepared.sha256,
        durationSec: prepared.durationSec,
        transcriptionPath: prepared.transcription.path,
        transcriptionSizeBytes: prepared.transcription.sizeBytes,
        playbackPath: prepared.playback.path,
        peaksPath: prepared.peaks.path,
      });
      // The class audio now has one more prepared part: rebuild it.
      await this.outbox.add({ aggregateType: 'ClassSession', aggregateId: sessionId, type: SESSION_TIMELINE_CHANGED, payload: { reason: 'prepared' } });
      await this.transitions.move(ready, 'READY_FOR_TRANSCRIPTION');
    });
  }
}
