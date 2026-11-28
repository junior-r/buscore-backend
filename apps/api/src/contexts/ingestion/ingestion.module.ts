import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { CatalogModule } from '../catalog/catalog.module';
import { IdentityModule } from '../identity/identity.module';
import { LecturesModule } from '../lectures/lectures.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { TranscriptionModule } from '../transcription/transcription.module';
import { INGESTION_SETTINGS, type IngestionSettings } from './application/ingestion.settings';
import { JobTransitions } from './application/job-transitions';
import { AUDIO_JOB_REPOSITORY } from './application/ports/audio-job.repository';
import { INBOX } from './application/ports/inbox.port';
import { MEDIA_FILES, MEDIA_PROCESSOR } from './application/ports/media.port';
import { KNOWLEDGE_STEPS } from './application/ports/knowledge-steps.port';
import { PIPELINE } from './application/ports/pipeline.port';
import { AudioJobQueries } from './application/use-cases/audio-job-queries.use-cases';
import { CancelAudioUpload, CompleteAudioUpload, StartAudioUpload } from './application/use-cases/audio-upload.use-cases';
import { PrepareAudio } from './application/use-cases/prepare-audio.use-case';
import { RebuildSessionMedia } from './application/use-cases/session-media.use-case';
import { RunEnrichment, RunIndexing } from './application/use-cases/knowledge-steps.use-cases';
import { ProcessInboxMessage, ReceiveProviderWebhook } from './application/use-cases/provider-events.use-cases';
import { ProviderFailures } from './application/use-cases/provider-failures';
import { ReconcileJobs, ResumeTranscriptions } from './application/use-cases/recovery.use-cases';
import { SubmitToTranscription } from './application/use-cases/submit-to-transcription.use-case';
import { TrackRemoteJob } from './application/use-cases/track-remote-job.use-case';
import { BullmqPipeline, IngestionWorkers } from './infrastructure/bullmq-pipeline';
import { FsMediaFiles } from './infrastructure/fs-media-files';
import { JOB_PROGRESS_NOTIFIER } from './application/ports/job-progress.port';
import { JobEventsPublisher } from './infrastructure/job-events.publisher';
import { SessionTimelinePublisher } from './infrastructure/session-timeline.publisher';
import { KnowledgeStepsAdapter } from './infrastructure/knowledge-steps.adapter';
import { MediaWorkerClient } from './infrastructure/media-worker.client';
import { PrismaAudioJobRepository } from './infrastructure/prisma-audio-job.repository';
import { PrismaInbox } from './infrastructure/prisma-inbox';
import { AudioJobsController } from './presentation/audio-jobs.controller';
import { AvraWebhookController } from './presentation/avra-webhook.controller';
import { TusdHooksController } from './presentation/tusd-hooks.controller';

@Module({
  imports: [IdentityModule, CatalogModule, LecturesModule, TranscriptionModule, KnowledgeModule],
  controllers: [AudioJobsController, TusdHooksController, AvraWebhookController],
  providers: [
    { provide: AUDIO_JOB_REPOSITORY, useClass: PrismaAudioJobRepository },
    { provide: INBOX, useClass: PrismaInbox },
    BullmqPipeline,
    { provide: PIPELINE, useExisting: BullmqPipeline },
    { provide: KNOWLEDGE_STEPS, useClass: KnowledgeStepsAdapter },
    {
      provide: MEDIA_PROCESSOR,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new MediaWorkerClient(config.env.MEDIA_WORKER_URL, config.secrets.internalToken),
    },
    { provide: MEDIA_FILES, inject: [APP_CONFIG], useFactory: (config: AppConfig) => new FsMediaFiles(config.env.MEDIA_DIR) },
    {
      provide: INGESTION_SETTINGS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): IngestionSettings => ({
        uploadMaxBytes: config.env.UPLOAD_MAX_BYTES,
        chunkBytes: config.env.AVRA_TUS_CHUNK_MB * 1024 * 1024,
        maxAttempts: config.env.AVRA_MAX_ATTEMPTS,
        remotePollAfterMs: config.env.REMOTE_POLL_AFTER_MS,
        remoteProgressPollMs: config.env.REMOTE_PROGRESS_POLL_MS,
        queueRecheckMs: config.env.QUEUE_RECHECK_MS,
        resumeBatch: 5,
      }),
    },
    JobTransitions,
    ProviderFailures,
    StartAudioUpload,
    CompleteAudioUpload,
    CancelAudioUpload,
    PrepareAudio,
    RebuildSessionMedia,
    SubmitToTranscription,
    TrackRemoteJob,
    ReceiveProviderWebhook,
    ProcessInboxMessage,
    ResumeTranscriptions,
    ReconcileJobs,
    RunIndexing,
    RunEnrichment,
    AudioJobQueries,
    JobEventsPublisher,
    { provide: JOB_PROGRESS_NOTIFIER, useExisting: JobEventsPublisher },
    SessionTimelinePublisher,
    IngestionWorkers,
  ],
})
export class IngestionModule {}
