import type Redis from 'ioredis';
import type { BreakerState } from '../../../shared-kernel/domain/circuit-breaker';
import type { GatewayState, ProviderBlock } from '../application/ports/gateway-state.port';
import type { ProviderId } from '../domain/provider-id';
import type { QuotaUsage } from '../domain/quota-policy';

const day = (d: Date) => d.toISOString().slice(0, 10);
const month = (d: Date) => d.toISOString().slice(0, 7);
const minute = (d: Date) => Math.floor(d.getTime() / 60_000);

/**
 * Quota ledgers, blocks and breakers in Valkey (PROJECT_PROPOSAL §5.11), shared by all replicas:
 *   <prefix>:llm:<provider>:day:<YYYY-MM-DD>   requests today (UTC), expires after 2 days
 *   <prefix>:llm:<provider>:min:<epoch-minute> requests this minute, expires after 2 minutes
 *   <prefix>:llm:<provider>:cost:<YYYY-MM>     notional cost this month (claude-cli guard)
 *   <prefix>:llm:<provider>:blocked            {until, reason} with a TTL until `until`
 *   <prefix>:llm:<provider>:breaker            BreakerState JSON (WATCH/MULTI updates)
 */
export class ValkeyGatewayState implements GatewayState {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
  ) {}

  private key(provider: ProviderId, ...parts: (string | number)[]): string {
    return [this.prefix, 'llm', provider, ...parts].join(':');
  }

  async usage(provider: ProviderId, now: Date): Promise<QuotaUsage> {
    const [today, thisMinute, cost] = await this.redis.mget(this.key(provider, 'day', day(now)), this.key(provider, 'min', minute(now)), this.key(provider, 'cost', month(now)));
    return { today: Number(today ?? 0), thisMinute: Number(thisMinute ?? 0), monthCostUsd: Number(cost ?? 0) };
  }

  async countRequest(provider: ProviderId, now: Date): Promise<void> {
    const dayKey = this.key(provider, 'day', day(now));
    const minKey = this.key(provider, 'min', minute(now));
    await this.redis.multi().incr(dayKey).expire(dayKey, 2 * 86_400).incr(minKey).expire(minKey, 120).exec();
  }

  async addCost(provider: ProviderId, usd: number, now: Date): Promise<void> {
    const key = this.key(provider, 'cost', month(now));
    await this.redis.multi().incrbyfloat(key, usd).expire(key, 40 * 86_400).exec();
  }

  async block(provider: ProviderId, block: ProviderBlock): Promise<void> {
    const ttl = block.until.getTime() - Date.now();
    if (ttl <= 0) return;
    await this.redis.set(this.key(provider, 'blocked'), JSON.stringify({ until: block.until.toISOString(), reason: block.reason }), 'PX', ttl);
  }

  async blocked(provider: ProviderId, now: Date): Promise<ProviderBlock | null> {
    const raw = await this.redis.get(this.key(provider, 'blocked'));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { until: string; reason: string };
    const until = new Date(parsed.until);
    return until > now ? { until, reason: parsed.reason } : null;
  }

  async breaker(provider: ProviderId): Promise<BreakerState | null> {
    const raw = await this.redis.get(this.key(provider, 'breaker'));
    return raw ? (JSON.parse(raw) as BreakerState) : null;
  }

  async updateBreaker(provider: ProviderId, change: (current: BreakerState | null) => BreakerState): Promise<BreakerState> {
    const key = this.key(provider, 'breaker');
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await this.redis.watch(key);
      const raw = await this.redis.get(key);
      const next = change(raw ? (JSON.parse(raw) as BreakerState) : null);
      const result = await this.redis.multi().set(key, JSON.stringify(next)).exec();
      if (result !== null) return next; // null: another writer changed the key; retry
    }
    throw new Error('gateway state: too much contention on the breaker');
  }
}
