import type { ProviderId } from '../../domain/provider-id';
import type { TaskClass } from '../../domain/task-class';

export const LLM_PROVIDERS = Symbol('LLM_PROVIDERS');

export interface ProviderMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** One image for vision tasks: already validated, metadata stripped, ≤ 5 MB. */
export interface ImageInput {
  readonly mediaType: 'image/jpeg' | 'image/webp';
  readonly dataBase64: string;
}

export interface ProviderRequest {
  readonly task: TaskClass;
  /** Vision tasks: images that go with the (last) user message. */
  readonly images?: readonly ImageInput[];
  readonly messages: readonly ProviderMessage[];
  /** Strict JSON Schema (structured requests only). */
  readonly jsonSchema?: Record<string, unknown>;
  readonly schemaName?: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
}

export interface ProviderResponse {
  /** Parsed JSON when the provider enforced the schema natively (Claude Code `structured_output`). */
  readonly json?: unknown;
  /** Raw text otherwise (to be parsed and validated by the router). */
  readonly text?: string;
  readonly modelId: string | null;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  /** OpenRouter: real cost (0 on :free). claude-cli: notional estimate, never billed. */
  readonly costUsd: number | null;
}

/**
 * One implementation per provider (PROJECT_PROPOSAL §5.1 SPI). Adapters translate their errors to
 * `LlmError` classes; they never retry across providers (the router does).
 */
export interface LlmProviderAdapter {
  readonly id: ProviderId;
  readonly capabilities: {
    readonly streaming: boolean;
    readonly maxInputTokens: number;
  };
  complete(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse>;
  stream?(request: ProviderRequest, signal: AbortSignal): AsyncIterable<string>;
}
