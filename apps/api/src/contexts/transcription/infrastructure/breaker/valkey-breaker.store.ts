import type Redis from 'ioredis';
import type { BreakerStore } from '../../application/ports/breaker-store.port';
import type { BreakerState } from '../../../../shared-kernel/domain/circuit-breaker';

/** Breaker state as JSON in one Valkey key, shared by all API replicas. WATCH/MULTI = atomic. */
export class ValkeyBreakerStore implements BreakerStore {
  constructor(
    private readonly redis: Redis,
    private readonly key: string,
  ) {}

  async read(): Promise<BreakerState | null> {
    const raw = await this.redis.get(this.key);
    return raw ? (JSON.parse(raw) as BreakerState) : null;
  }

  async update(change: (current: BreakerState | null) => BreakerState): Promise<BreakerState> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await this.redis.watch(this.key);
      const raw = await this.redis.get(this.key);
      const next = change(raw ? (JSON.parse(raw) as BreakerState) : null);
      const result = await this.redis.multi().set(this.key, JSON.stringify(next)).exec();
      if (result !== null) return next; // null: another writer changed the key; retry
    }
    throw new Error('breaker store: too much contention');
  }
}
