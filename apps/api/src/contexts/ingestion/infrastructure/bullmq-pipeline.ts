import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { OutboxRelay } from '../../../platform/outbox/outbox-relay.service';
import { QueuesService } from '../../../platform/queues/queues.service';
import { AUDIO_JOB_STATE_CHANGED, type StateChangedPayload } from '../application/job-transitions';
import type { Pipeline } from '../application/ports/pipeline.port';
import { ProcessInboxMessage } from '../application/use-cases/provider-events.use-cases';
import { PrepareAudio } from '../application/use-cases/prepare-audio.use-case';
import { RebuildSessionMedia } from '../application/use-cases/session-media.use-case';
import { SESSION_TIMELINE_CHANGED } from '../../lectures/application';
import { ReconcileJobs, ResumeTranscriptions } from '../application/use-cases/recovery.use-cases';
import { SubmitToTranscription } from '../application/use-cases/submit-to-transcription.use-case';
import { RunEnrichment, RunIndexing } from '../application/use-cases/knowledge-steps.use-cases';
import { TrackRemoteJob } from '../application/use-cases/track-remote-job.use-case';
import { JobEventsPublisher } from './job-events.publisher';
import { SessionTimelinePublisher } from './session-timeline.publisher';
import { LECTURE_REGISTRY, type LectureRegistry } from '../../lectures/application';

export const QUEUE = {
  prepare: 'prepare',
  submit: 'submit',
  checkRemote: 'check-remote',
  inbox: 'inbox',
  providerHealth: 'transcription-health',
  reconcile: 'reconcile',
  index: 'index',
  enrich: 'enrich',
  sessionMedia: 'session-media',
} as const;

/** BullMQ forbids ':' in custom ids; keep ids readable and deterministic. */
const safe = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * Slot of the time window in which a delayed step will run. A step that reschedules itself from
 * inside its own run always lands in a later slot (never its own, still-active id), and two
 * chains for the same job converge on one id.
 */
const runSlot = (delayMs: number) => {
  const window = Math.max(delayMs, 1);
  return Math.floor((Date.now() + delayMs) / window);
};

@Injectable()
export class BullmqPipeline implements Pipeline {
  constructor(private readonly queues: QueuesService) {}

  prepare(audioJobId: string): Promise<void> {
    return this.queues.enqueue(QUEUE.prepare, `prepare.${audioJobId}`, { audioJobId }, { attempts: 5 });
  }

  submit(audioJobId: string, attempt: number): Promise<void> {
    return this.queues.enqueue(QUEUE.submit, `submit.${audioJobId}.${attempt}`, { audioJobId, attempt }, { attempts: 3 });
  }

  submitLater(audioJobId: string, attempt: number, delayMs: number): Promise<void> {
    return this.queues.enqueue(QUEUE.submit, `submit.${audioJobId}.${attempt}.later.${runSlot(delayMs)}`, { audioJobId, attempt }, { delayMs, attempts: 3 });
  }

  checkRemote(audioJobId: string, attempt: number, delayMs: number): Promise<void> {
    // One pending check per job+attempt; a check that reschedules runs under a new slot id.
    return this.queues.enqueue(QUEUE.checkRemote, `check.${audioJobId}.${attempt}.${runSlot(delayMs)}`, { audioJobId, attempt }, { delayMs, attempts: 3 });
  }

  processInbox(source: string, messageId: string): Promise<void> {
    return this.queues.enqueue(QUEUE.inbox, `inbox.${safe(source)}.${safe(messageId)}`, { source, messageId }, { attempts: 8 });
  }

  index(audioJobId: string, attempt: number): Promise<void> {
    // ml-worker outages: 6 tries with exponential backoff (~10 min), then the reconciler.
    return this.queues.enqueue(QUEUE.index, `index.${audioJobId}.${attempt}`, { audioJobId, attempt }, { attempts: 6 });
  }

  enrich(audioJobId: string, attempt: number, delayMs: number, run: string): Promise<void> {
    return this.queues.enqueue(QUEUE.enrich, `enrich.${audioJobId}.${attempt}.${safe(run)}`, { audioJobId, attempt }, { delayMs, attempts: 4 });
  }

  sessionMedia(sessionId: string, version: number): Promise<void> {
    return this.queues.enqueue(QUEUE.sessionMedia, `media.${sessionId}.${version}`, { sessionId, version }, { attempts: 5 });
  }
}

/**
 * Wires queues to use cases: outbox events → steps, step workers, and the repeatable health
 * probe/resume sweeper and reconciler. Workers run only where WORKERS_ENABLED.
 */
@Injectable()
export class IngestionWorkers implements OnApplicationBootstrap {
  private readonly log = new Logger('IngestionWorkers');

  constructor(
    private readonly queues: QueuesService,
    private readonly relay: OutboxRelay,
    private readonly pipeline: BullmqPipeline,
    private readonly prepare: PrepareAudio,
    private readonly submit: SubmitToTranscription,
    private readonly track: TrackRemoteJob,
    private readonly inbox: ProcessInboxMessage,
    private readonly resume: ResumeTranscriptions,
    private readonly reconcile: ReconcileJobs,
    private readonly indexing: RunIndexing,
    private readonly enrichment: RunEnrichment,
    private readonly events: JobEventsPublisher,
    private readonly sessionMedia: RebuildSessionMedia,
    private readonly timelineEvents: SessionTimelinePublisher,
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.relay.subscribe(AUDIO_JOB_STATE_CHANGED, async ({ aggregateId, payload }) => {
      const { to, attempt } = payload as unknown as StateChangedPayload;
      if (to === 'UPLOADED') await this.pipeline.prepare(aggregateId);
      if (to === 'READY_FOR_TRANSCRIPTION' || to === 'SUBMITTING') await this.pipeline.submit(aggregateId, attempt);
      if (to === 'TRANSCRIPT_RECEIVED') await this.pipeline.index(aggregateId, attempt);
      if (to === 'ENRICHING') await this.pipeline.enrich(aggregateId, attempt, 0, 'start');
    });
    // Live status for web/mobile (SSE). Runs after the pipeline step was enqueued.
    this.relay.subscribe(AUDIO_JOB_STATE_CHANGED, (event) => this.events.publish(event));
    // Audio added, prepared, reordered or removed: rebuild the class audio (newest request wins).
    this.relay.subscribe(SESSION_TIMELINE_CHANGED, async ({ aggregateId }) => {
      const version = await this.lectures.requestMedia(aggregateId);
      await this.pipeline.sessionMedia(aggregateId, version);
      await this.timelineEvents.publish(aggregateId, 'order');
    });
    if (!this.queues.workersEnabled) return;

    this.queues.process<{ audioJobId: string }>(QUEUE.prepare, ({ audioJobId }) => this.prepare.execute(audioJobId), { concurrency: 2 });
    // One upload to the provider at a time, so its queue receives jobs in upload order (FIFO).
    this.queues.process<{ audioJobId: string; attempt: number }>(QUEUE.submit, (d) => this.submit.execute(d.audioJobId, d.attempt), { concurrency: 1 });
    this.queues.process<{ audioJobId: string; attempt: number }>(QUEUE.checkRemote, (d) => this.track.poll(d.audioJobId, d.attempt), { concurrency: 4 });
    this.queues.process<{ source: string; messageId: string }>(QUEUE.inbox, (d) => this.inbox.execute(d.source, d.messageId), { concurrency: 4 });
    // CPU-bound embeddings on the ml-worker and 2 CLI slots on the bridge: keep both low.
    this.queues.process<{ audioJobId: string }>(QUEUE.index, (d) => this.indexing.execute(d.audioJobId), { concurrency: 1 });
    this.queues.process<{ audioJobId: string }>(QUEUE.enrich, (d) => this.enrichment.execute(d.audioJobId), { concurrency: 1 });
    this.queues.process<{ sessionId: string; version: number }>(
      QUEUE.sessionMedia,
      async (d) => {
        if (await this.sessionMedia.execute(d.sessionId, d.version)) await this.timelineEvents.publish(d.sessionId, 'media');
      },
      { concurrency: 1 },
    );
    await this.queues.every(QUEUE.providerHealth, this.config.env.PROVIDER_PROBE_INTERVAL_MS, async () => {
      await this.resume.tick();
    });
    await this.queues.every(QUEUE.reconcile, this.config.env.RECONCILE_INTERVAL_MS, async () => {
      const counts = await this.reconcile.run();
      if (Object.values(counts).some((n) => n > 0)) this.log.log(`reconciler: ${JSON.stringify(counts)}`);
    });
  }
}
