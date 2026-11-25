import type { BreakerState } from '../../../../shared-kernel/domain/circuit-breaker';
import type { ProviderId } from '../../domain/provider-id';
import type { QuotaUsage } from '../../domain/quota-policy';

export const GATEWAY_STATE = Symbol('GATEWAY_STATE');

export interface ProviderBlock {
  readonly until: Date;
  readonly reason: string;
}

/**
 * Shared per-provider state (Valkey in production): quota ledger counters, rate-limit blocks and
 * the circuit breaker. Shared by every API replica.
 */
export interface GatewayState {
  usage(provider: ProviderId, now: Date): Promise<QuotaUsage>;
  /** Counts one request against the minute and day counters. */
  countRequest(provider: ProviderId, now: Date): Promise<void>;
  addCost(provider: ProviderId, usd: number, now: Date): Promise<void>;
  block(provider: ProviderId, block: ProviderBlock): Promise<void>;
  blocked(provider: ProviderId, now: Date): Promise<ProviderBlock | null>;
  breaker(provider: ProviderId): Promise<BreakerState | null>;
  updateBreaker(provider: ProviderId, change: (current: BreakerState | null) => BreakerState): Promise<BreakerState>;
}

export const AI_RUN_RECORDER = Symbol('AI_RUN_RECORDER');

export interface AiRunRecord {
  readonly id: string;
  readonly task: string;
  readonly provider: ProviderId;
  readonly modelId: string | null;
  readonly promptId: string;
  readonly promptVersion: string;
  readonly inputHash: string;
  readonly origin: string;
  readonly originUserId: string | null;
  readonly fallbackFrom: ProviderId | null;
  readonly attempt: number;
  readonly repair: boolean;
  readonly status: 'SUCCEEDED' | 'INVALID_OUTPUT' | 'FAILED';
  readonly errorClass: string | null;
  readonly latencyMs: number;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  readonly costUsd: number | null;
  readonly rateLimited: boolean;
  readonly at: Date;
}

/** Durable audit: `ai_runs` row + `ai_provider_usage_daily` upsert (metadata only, never text). */
export interface AiRunRecorder {
  record(run: AiRunRecord): Promise<void>;
}

export const PROMPT_REGISTRY = Symbol('PROMPT_REGISTRY');

export interface Prompt {
  readonly id: string;
  readonly version: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly system: string;
  /** User message template with `{{name}}` placeholders. */
  readonly user: string;
  /** SHA-256 of the file: changing a prompt requires a new version file. */
  readonly sha256: string;
}

export interface PromptRegistry {
  get(id: string, version: string): Prompt;
}
