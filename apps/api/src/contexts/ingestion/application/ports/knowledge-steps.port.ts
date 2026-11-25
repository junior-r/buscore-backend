export const KNOWLEDGE_STEPS = Symbol('KNOWLEDGE_STEPS');

export type EnrichStepResult = { readonly result: 'COMPLETED' | 'PARTIAL'; readonly reason: string | null } | { readonly result: 'DEFERRED'; readonly retryAt: Date };

/**
 * The knowledge context as the pipeline sees it (implemented by an adapter over its public API).
 * Both steps are idempotent. Outages (ml-worker) throw, so the queue retries with backoff.
 */
export interface KnowledgeSteps {
  /** Chunks + terms + embeddings for the transcript of (job, attempt). */
  index(audioJobId: string, attempt: number): Promise<void>;
  /** Concept extraction; DEFERRED when every AI provider is out of quota or down. */
  enrich(audioJobId: string, attempt: number): Promise<EnrichStepResult>;
}
