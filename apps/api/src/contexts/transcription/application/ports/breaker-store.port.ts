import type { BreakerState } from '../../../../shared-kernel/domain/circuit-breaker';

export const BREAKER_STORE = Symbol('BREAKER_STORE');

/** Shared breaker state (Valkey in production), updated atomically. */
export interface BreakerStore {
  read(): Promise<BreakerState | null>;
  /** Applies `change` atomically (retries on concurrent writers) and returns the new state. */
  update(change: (current: BreakerState | null) => BreakerState): Promise<BreakerState>;
}
