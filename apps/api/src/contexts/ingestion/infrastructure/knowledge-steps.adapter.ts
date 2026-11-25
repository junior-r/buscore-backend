import { Injectable } from '@nestjs/common';
import { EnrichmentDeferred, EnrichTranscript, IndexTranscript } from '../../knowledge/application';
import type { EnrichStepResult, KnowledgeSteps } from '../application/ports/knowledge-steps.port';

/** Adapter from the pipeline port to the knowledge context's public use cases. */
@Injectable()
export class KnowledgeStepsAdapter implements KnowledgeSteps {
  constructor(
    private readonly indexer: IndexTranscript,
    private readonly enricher: EnrichTranscript,
  ) {}

  async index(audioJobId: string, attempt: number): Promise<void> {
    await this.indexer.execute(audioJobId, attempt);
  }

  async enrich(audioJobId: string, attempt: number): Promise<EnrichStepResult> {
    try {
      const out = await this.enricher.execute(audioJobId, attempt);
      return { result: out.result, reason: out.reason };
    } catch (error) {
      if (error instanceof EnrichmentDeferred) return { result: 'DEFERRED', retryAt: error.retryAt };
      throw error;
    }
  }
}
