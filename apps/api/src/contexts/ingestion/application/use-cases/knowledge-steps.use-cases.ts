import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { JobTransitions } from '../job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../ports/audio-job.repository';
import { KNOWLEDGE_STEPS, type KnowledgeSteps } from '../ports/knowledge-steps.port';
import { PIPELINE, type Pipeline } from '../ports/pipeline.port';

/** `last_error_code` while enrichment waits for AI quota (UI: "resumes at …", not an error). */
export const AI_QUOTA_WAIT = 'AI_QUOTA_WAIT';

/**
 * TRANSCRIPT_RECEIVED → INDEXING → ENRICHING. A retry finds INDEXING and runs the (idempotent)
 * indexer again; ml-worker outages throw so the queue backs off and the reconciler picks up
 * whatever was lost.
 */
@Injectable()
export class RunIndexing {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(KNOWLEDGE_STEPS) private readonly knowledge: KnowledgeSteps,
    private readonly transitions: JobTransitions,
  ) {}

  async execute(audioJobId: string): Promise<void> {
    let job = await this.jobs.findById(audioJobId);
    if (job?.state === 'TRANSCRIPT_RECEIVED') job = await this.transitions.move(job, 'INDEXING');
    if (job?.state !== 'INDEXING') return;
    await this.knowledge.index(job.id, job.attempt);
    await this.transitions.move(job, 'ENRICHING');
  }
}

/**
 * ENRICHING → COMPLETED / COMPLETED_PARTIAL. When every AI provider is exhausted the job stays
 * ENRICHING (the transcript is already searchable) and the step is re-delayed until the earliest
 * provider reset: batch work never fails because of quota (PROJECT_PROPOSAL §5.11).
 */
@Injectable()
export class RunEnrichment {
  private readonly log = new Logger('RunEnrichment');

  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(KNOWLEDGE_STEPS) private readonly knowledge: KnowledgeSteps,
    @Inject(PIPELINE) private readonly pipeline: Pipeline,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly transitions: JobTransitions,
  ) {}

  async execute(audioJobId: string): Promise<void> {
    const job = await this.jobs.findById(audioJobId);
    if (job?.state !== 'ENRICHING') return;
    const out = await this.knowledge.enrich(job.id, job.attempt);
    if (out.result === 'DEFERRED') {
      const delayMs = Math.max(1_000, out.retryAt.getTime() - this.clock.now().getTime());
      const waiting = await this.transitions.patch(job, { lastErrorCode: AI_QUOTA_WAIT, lastErrorMessage: `Waiting for AI quota; resumes at ${out.retryAt.toISOString()}` });
      if (!waiting) return; // another run changed the job meanwhile; it owns the next step
      // Keyed by the new version: unique per deferral, and the reconciler (same version) converges.
      await this.pipeline.enrich(job.id, job.attempt, delayMs, `v${waiting.version}`);
      this.log.log(`enrichment of ${job.id} deferred until ${out.retryAt.toISOString()}`);
      return;
    }
    await this.transitions.move(job, out.result === 'COMPLETED' ? 'COMPLETED' : 'COMPLETED_PARTIAL', out.reason, { lastErrorCode: null, lastErrorMessage: null });
  }
}
