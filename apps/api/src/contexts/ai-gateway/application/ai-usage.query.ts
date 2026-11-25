import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared-kernel/application/clock.port';
import { initialBreaker, type BreakerStatus } from '../../../shared-kernel/domain/circuit-breaker';
import type { ProviderId } from '../domain/provider-id';
import { GATEWAY_STATE, type GatewayState } from './ports/gateway-state.port';
import { ROUTER_SETTINGS, type RouterSettings } from './llm-router';

export const AI_USAGE_HISTORY = Symbol('AI_USAGE_HISTORY');

export interface DailyUsage {
  readonly provider: string;
  readonly day: string;
  readonly requests: number;
  readonly failures: number;
  readonly rateLimited: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly costUsd: number;
}

export interface RecentRun {
  readonly id: string;
  readonly at: Date;
  readonly task: string;
  readonly provider: string;
  readonly modelId: string | null;
  readonly promptId: string;
  readonly promptVersion: string;
  readonly origin: string;
  readonly fallbackFrom: string | null;
  readonly repair: boolean;
  readonly status: string;
  readonly errorClass: string | null;
  readonly latencyMs: number;
}

export interface AiUsageHistory {
  daily(sinceDay: string): Promise<DailyUsage[]>;
  recent(limit: number): Promise<RecentRun[]>;
}

export interface ProviderStatus {
  readonly provider: ProviderId;
  readonly breaker: BreakerStatus;
  readonly breakerReason: string | null;
  readonly blockedUntil: Date | null;
  readonly blockedReason: string | null;
  readonly today: number;
  readonly dailyLimit: number;
  readonly interactiveReserve: number;
  readonly monthCostUsd: number;
}

/** Admin usage view (PROJECT_PROPOSAL §5.11): live ledger state + durable daily history. */
@Injectable()
export class AiUsageQuery {
  constructor(
    @Inject(GATEWAY_STATE) private readonly state: GatewayState,
    @Inject(AI_USAGE_HISTORY) private readonly history: AiUsageHistory,
    @Inject(ROUTER_SETTINGS) private readonly settings: RouterSettings,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(days: number): Promise<{ providers: ProviderStatus[]; daily: DailyUsage[]; recent: RecentRun[] }> {
    const now = this.clock.now();
    const providers = await Promise.all(
      this.settings.enabledProviders.map(async (provider): Promise<ProviderStatus> => {
        const [usage, blocked, breaker] = await Promise.all([this.state.usage(provider, now), this.state.blocked(provider, now), this.state.breaker(provider)]);
        const b = breaker ?? initialBreaker(this.settings.breaker);
        const limits = this.settings.limits[provider];
        return {
          provider,
          breaker: b.status,
          breakerReason: b.reason,
          blockedUntil: blocked?.until ?? null,
          blockedReason: blocked?.reason ?? null,
          today: usage.today,
          dailyLimit: limits?.daily ?? 0,
          interactiveReserve: limits?.interactiveReserve ?? 0,
          monthCostUsd: usage.monthCostUsd,
        };
      }),
    );
    const since = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    return { providers, daily: await this.history.daily(since), recent: await this.history.recent(50) };
  }
}
