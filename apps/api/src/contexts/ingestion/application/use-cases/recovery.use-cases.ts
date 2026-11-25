import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ProviderCircuit, TRANSCRIPTION_PROVIDER, type BreakerState, type TranscriptionProvider } from '../../../transcription/application';
import { INGESTION_SETTINGS, type IngestionSettings } from '../ingestion.settings';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../ports/audio-job.repository';
import { INBOX, type Inbox } from '../ports/inbox.port';
import { PIPELINE, type Pipeline } from '../ports/pipeline.port';
import { CancelAudioUpload } from './audio-upload.use-cases';

const MINUTE = 60_000;

/**
 * Health prober + resume sweeper (PROJECT_PROPOSAL §6.6). Each tick probes the provider when due;
 * while the breaker is CLOSED it re-enqueues WAITING_TRANSCRIPTION_API jobs, oldest first, in
 * small batches. Deterministic queue ids make a double sweep harmless.
 */
@Injectable()
export class ResumeTranscriptions {
  private readonly log = new Logger('ResumeTranscriptions');

  constructor(
    private readonly circuit: ProviderCircuit,
    @Inject(TRANSCRIPTION_PROVIDER) private readonly provider: TranscriptionProvider,
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(PIPELINE) private readonly pipeline: Pipeline,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(INGESTION_SETTINGS) private readonly settings: IngestionSettings,
  ) {}

  async tick(): Promise<{ state: BreakerState; resumed: number }> {
    const { state } = await this.circuit.probe(() => this.provider.probe());
    if (state.status !== 'CLOSED') return { state, resumed: 0 };
    const waiting = await this.jobs.listStale('WAITING_TRANSCRIPTION_API', this.clock.now(), this.settings.resumeBatch);
    for (const job of waiting) await this.pipeline.submit(job.id, job.attempt);
    if (waiting.length > 0) this.log.log(`resumed ${waiting.length} waiting transcription job(s)`);
    return { state, resumed: waiting.length };
  }
}

/**
 * Safety net (PROJECT_PROPOSAL §6.7): re-enqueues work whose queue entry was lost and polls
 * remote jobs that stayed silent. Everything it enqueues is idempotent.
 */
@Injectable()
export class ReconcileJobs {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(INBOX) private readonly inbox: Inbox,
    @Inject(PIPELINE) private readonly pipeline: Pipeline,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(INGESTION_SETTINGS) private readonly settings: IngestionSettings,
    private readonly cancel: CancelAudioUpload,
  ) {}

  async run(): Promise<Record<string, number>> {
    const now = this.clock.now().getTime();
    const before = (ms: number) => new Date(now - ms);
    const counts: Record<string, number> = {};
    const each = async <T>(name: string, items: T[], action: (item: T) => Promise<void>) => {
      for (const item of items) await action(item);
      counts[name] = items.length;
    };

    await each('prepare', [...(await this.jobs.listStale('UPLOADED', before(MINUTE), 50)), ...(await this.jobs.listStale('PREPARING', before(30 * MINUTE), 50))], (j) =>
      this.pipeline.prepare(j.id),
    );
    await each(
      'submit',
      [...(await this.jobs.listStale('READY_FOR_TRANSCRIPTION', before(MINUTE), 50)), ...(await this.jobs.listStale('SUBMITTING', before(10 * MINUTE), 50))],
      (j) => this.pipeline.submit(j.id, j.attempt),
    );
    await each(
      'index',
      [...(await this.jobs.listStale('TRANSCRIPT_RECEIVED', before(MINUTE), 50)), ...(await this.jobs.listStale('INDEXING', before(30 * MINUTE), 50))],
      (j) => this.pipeline.index(j.id, j.attempt),
    );
    // ENRICHING jobs waiting for AI quota re-run cheaply: the gateway skips blocked providers
    // without calling them and the step defers again to the same reset slot.
    await each('enrich', await this.jobs.listStale('ENRICHING', before(30 * MINUTE), 50), (j) => this.pipeline.enrich(j.id, j.attempt, 0, `v${j.version}`));
    await each('poll', await this.jobs.listSilentRemote(before(this.settings.remotePollAfterMs), 50), (j) => this.pipeline.checkRemote(j.id, j.attempt, 0));
    await each('inbox', await this.inbox.listUnprocessed(before(MINUTE), 50), (m) => this.pipeline.processInbox(m.source, m.messageId));
    // tus uploads untouched for 24 h are abandoned (tusd keeps the partial file until cleanup).
    await each('cancelled', await this.jobs.listStale('UPLOADING', before(24 * 60 * MINUTE), 50), (j) =>
      this.cancel.execute(j.id, 'Upload abandoned for 24 hours'),
    );
    return counts;
  }
}
