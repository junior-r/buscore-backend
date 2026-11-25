/**
 * Circuit breaker for a remote provider (Avra: PROJECT_PROPOSAL §6.6; LLM providers: §5.11), as pure functions so
 * the rules are unit-tested and the store (Valkey) only persists the state.
 *
 *   CLOSED --N failures in window--> OPEN --cooldown--> HALF_OPEN --probe ok--> CLOSED
 *                                     ^------------- probe fails (cooldown doubles) --'
 */
export type BreakerStatus = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BreakerState {
  readonly status: BreakerStatus;
  readonly failures: number;
  readonly windowStartedAt: number | null;
  readonly openedAt: number | null;
  readonly cooldownMs: number;
  readonly reason: string | null;
  readonly lastProbeAt: number | null;
  readonly lastProbeOk: boolean | null;
}

export interface BreakerSettings {
  readonly failureThreshold: number;
  readonly failureWindowMs: number;
  readonly baseCooldownMs: number;
  readonly maxCooldownMs: number;
  /** While CLOSED, probe at most this often (5 min). */
  readonly closedProbeEveryMs: number;
}

export const initialBreaker = (settings: BreakerSettings): BreakerState => ({
  status: 'CLOSED',
  failures: 0,
  windowStartedAt: null,
  openedAt: null,
  cooldownMs: settings.baseCooldownMs,
  reason: null,
  lastProbeAt: null,
  lastProbeOk: null,
});

const open = (s: BreakerState, now: number, cooldownMs: number, reason: string): BreakerState => ({
  ...s,
  status: 'OPEN',
  openedAt: now,
  cooldownMs,
  reason,
  failures: 0,
  windowStartedAt: null,
});

export function recordFailure(s: BreakerState, now: number, reason: string, cfg: BreakerSettings): BreakerState {
  if (s.status !== 'CLOSED') return s;
  const inWindow = s.windowStartedAt !== null && now - s.windowStartedAt <= cfg.failureWindowMs;
  const failures = inWindow ? s.failures + 1 : 1;
  const windowStartedAt = inWindow ? s.windowStartedAt : now;
  if (failures >= cfg.failureThreshold) return open(s, now, cfg.baseCooldownMs, reason);
  return { ...s, failures, windowStartedAt };
}

export const recordSuccess = (s: BreakerState): BreakerState =>
  s.status === 'CLOSED' ? { ...s, failures: 0, windowStartedAt: null } : s;

/** Configuration problems (bad token) cannot heal by retrying: open at once. */
export const forceOpen = (s: BreakerState, now: number, reason: string, cfg: BreakerSettings): BreakerState =>
  open(s, now, Math.max(s.cooldownMs, cfg.baseCooldownMs), reason);

/** Whether the prober should call the provider now (and move OPEN → HALF_OPEN). */
export function probeDue(s: BreakerState, now: number, cfg: BreakerSettings): boolean {
  if (s.status === 'CLOSED') return s.lastProbeAt === null || now - s.lastProbeAt >= cfg.closedProbeEveryMs;
  if (s.status === 'HALF_OPEN') return true;
  return s.openedAt === null || now - s.openedAt >= s.cooldownMs;
}

export const startProbe = (s: BreakerState): BreakerState => (s.status === 'OPEN' ? { ...s, status: 'HALF_OPEN' } : s);

export function finishProbe(s: BreakerState, ok: boolean, now: number, cfg: BreakerSettings): BreakerState {
  const probed = { ...s, lastProbeAt: now, lastProbeOk: ok };
  if (ok) return { ...initialBreaker(cfg), lastProbeAt: now, lastProbeOk: true };
  if (s.status === 'CLOSED') return recordFailure(probed, now, 'health probe failed', cfg);
  return { ...open(probed, now, Math.min(s.cooldownMs * 2, cfg.maxCooldownMs), s.reason ?? 'health probe failed') };
}
