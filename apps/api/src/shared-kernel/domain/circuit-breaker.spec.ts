import { describe, expect, it } from 'vitest';
import { finishProbe, forceOpen, initialBreaker, probeDue, recordFailure, recordSuccess, startProbe, type BreakerSettings } from './circuit-breaker';

const cfg: BreakerSettings = {
  failureThreshold: 5,
  failureWindowMs: 60_000,
  baseCooldownMs: 30_000,
  maxCooldownMs: 600_000,
  closedProbeEveryMs: 300_000,
};

describe('circuit breaker', () => {
  it('opens after 5 failures within 60 s, not when they are spread out', () => {
    let s = initialBreaker(cfg);
    for (let i = 0; i < 4; i += 1) s = recordFailure(s, i * 1000, 'down', cfg);
    expect(s.status).toBe('CLOSED');
    expect(recordFailure(s, 70_000, 'down', cfg)).toMatchObject({ status: 'CLOSED', failures: 1 });
    expect(recordFailure(s, 5_000, 'down', cfg)).toMatchObject({ status: 'OPEN', reason: 'down', openedAt: 5_000 });
  });

  it('a success resets the failure count', () => {
    const s = recordFailure(recordFailure(initialBreaker(cfg), 0, 'x', cfg), 1, 'x', cfg);
    expect(recordSuccess(s).failures).toBe(0);
  });

  it('probes after the cooldown; failures double it up to the max; success closes', () => {
    let s = forceOpen(initialBreaker(cfg), 0, 'API_TOKEN_INVALID', cfg);
    expect(probeDue(s, 29_999, cfg)).toBe(false);
    expect(probeDue(s, 30_000, cfg)).toBe(true);
    s = startProbe(s);
    expect(s.status).toBe('HALF_OPEN');
    s = finishProbe(s, false, 30_000, cfg);
    expect(s).toMatchObject({ status: 'OPEN', cooldownMs: 60_000, reason: 'API_TOKEN_INVALID' });
    for (let i = 0; i < 10; i += 1) s = finishProbe(startProbe(s), false, 0, cfg);
    expect(s.cooldownMs).toBe(600_000);
    s = finishProbe(startProbe(s), true, 1_000_000, cfg);
    expect(s).toMatchObject({ status: 'CLOSED', failures: 0, cooldownMs: 30_000, reason: null, lastProbeOk: true });
  });

  it('while CLOSED, probes at most every 5 minutes', () => {
    const s = finishProbe(initialBreaker(cfg), true, 0, cfg);
    expect(probeDue(s, 299_999, cfg)).toBe(false);
    expect(probeDue(s, 300_000, cfg)).toBe(true);
  });
});
