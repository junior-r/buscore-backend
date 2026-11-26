import type { ZodType } from 'zod';
import type { ImageInput } from './llm-provider.port';
import type { ProviderId } from '../../domain/provider-id';
import type { RequestOrigin, TaskClass } from '../../domain/task-class';

export const STRUCTURED_GENERATOR = Symbol('STRUCTURED_GENERATOR');
export const TEXT_GENERATOR = Symbol('TEXT_GENERATOR');

/** Who asks and under which constraints (PROJECT_PROPOSAL §5.1). */
export interface GenerationContext {
  readonly task: TaskClass;
  /** OWNER / SYSTEM (pipeline on the owner's content) / MEMBER (classmates). */
  readonly origin: RequestOrigin;
  readonly originUserId?: string;
  /** `categories.external_ai_allowed` for the content; false = no external provider. */
  readonly externalAiAllowed: boolean;
  /** Batch: minutes; interactive: seconds. */
  readonly deadline: Date;
}

export interface StructuredRequest<T> {
  /** From the prompt registry (`prompts/<id>/<version>.md`). */
  readonly promptId: string;
  readonly promptVersion: string;
  /** Values for the prompt's `{{placeholders}}`. */
  readonly input: Readonly<Record<string, string>>;
  readonly schema: ZodType<T>;
  /** Name sent to providers that need one (OpenRouter `json_schema.name`). */
  readonly schemaName: string;
  /** Vision tasks only (VISION / VISION_QUICK). Never logged or stored by the gateway. */
  readonly images?: readonly ImageInput[];
}

export interface GenerationAttempt {
  readonly provider: ProviderId;
  readonly outcome: 'SUCCEEDED' | 'SKIPPED' | 'FAILED' | 'INVALID_OUTPUT';
  readonly detail: string;
}

export interface GenerationResult<T> {
  readonly value: T;
  readonly provider: ProviderId;
  readonly modelId: string | null;
  readonly aiRunId: string;
  readonly attempts: readonly GenerationAttempt[];
}

/**
 * Nothing could answer. `retryAt` is when a provider becomes usable again (quota reset, breaker
 * cooldown); null when no provider is allowed at all for this request (policy), so waiting is
 * pointless. Batch callers defer to `retryAt`; interactive callers degrade (excerpts, no answer).
 */
export class AiUnavailable extends Error {
  constructor(
    readonly retryAt: Date | null,
    readonly attempts: readonly GenerationAttempt[],
  ) {
    super(retryAt ? `no AI provider available until ${retryAt.toISOString()}` : 'no AI provider is allowed for this request');
    this.name = 'AiUnavailable';
  }
}

/** Schema-validated JSON from the best available provider (claude-cli or OpenRouter :free). */
export interface StructuredGenerator {
  generate<T>(request: StructuredRequest<T>, ctx: GenerationContext): Promise<GenerationResult<T>>;
}

export interface TextRequest {
  readonly promptId: string;
  readonly promptVersion: string;
  readonly input: Readonly<Record<string, string>>;
}

export type TextEvent = { readonly type: 'delta'; readonly text: string } | { readonly type: 'done'; readonly provider: ProviderId; readonly modelId: string | null; readonly aiRunId: string };

/** Free text, streamed when the provider streams (OpenRouter); one delta otherwise (CLI). */
export interface TextGenerator {
  stream(request: TextRequest, ctx: GenerationContext): AsyncIterable<TextEvent>;
}
