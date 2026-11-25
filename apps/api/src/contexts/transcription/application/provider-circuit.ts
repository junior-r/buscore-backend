import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared-kernel/application/clock.port';
import {
  finishProbe,
  forceOpen,
  initialBreaker,
  probeDue,
  recordFailure,
  recordSuccess,
  startProbe,
  type BreakerSettings,
  type BreakerState,
} from '../../../shared-kernel/domain/circuit-breaker';
import { BREAKER_STORE, type BreakerStore } from './ports/breaker-store.port';

export const BREAKER_SETTINGS = Symbol('BREAKER_SETTINGS');

export interface ProbeOutcome {
  readonly probed: boolean;
  readonly state: BreakerState;
}

/** Application service around the pure breaker rules and the shared store. */
@Injectable()
export class ProviderCircuit {
  private readonly log = new Logger('ProviderCircuit');

  constructor(
    @Inject(BREAKER_STORE) private readonly store: BreakerStore,
    @Inject(BREAKER_SETTINGS) private readonly cfg: BreakerSettings,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async state(): Promise<BreakerState> {
    return (await this.store.read()) ?? initialBreaker(this.cfg);
  }

  async isClosed(): Promise<boolean> {
    return (await this.state()).status === 'CLOSED';
  }

  async recordFailure(reason: string): Promise<void> {
    const next = await this.store.update((s) => recordFailure(s ?? initialBreaker(this.cfg), this.now(), reason, this.cfg));
    if (next.status === 'OPEN' && next.openedAt === this.now()) this.log.warn(`transcription provider breaker OPEN: ${reason}`);
  }

  async recordSuccess(): Promise<void> {
    if ((await this.state()).failures === 0) return; // no write on the happy path
    await this.store.update((s) => recordSuccess(s ?? initialBreaker(this.cfg)));
  }

  async forceOpen(reason: string): Promise<void> {
    await this.store.update((s) => forceOpen(s ?? initialBreaker(this.cfg), this.now(), reason, this.cfg));
    this.log.error(`transcription provider breaker forced OPEN: ${reason} (admin action needed)`);
  }

  /** Probes when due. OPEN → HALF_OPEN → CLOSED/OPEN; CLOSED is re-checked every few minutes. */
  async probe(check: () => Promise<boolean>): Promise<ProbeOutcome> {
    const before = await this.state();
    if (!probeDue(before, this.now(), this.cfg)) return { probed: false, state: before };
    await this.store.update((s) => startProbe(s ?? initialBreaker(this.cfg)));
    let ok = false;
    try {
      ok = await check();
    } catch {
      ok = false;
    }
    const after = await this.store.update((s) => finishProbe(s ?? initialBreaker(this.cfg), ok, this.now(), this.cfg));
    if (before.status !== 'CLOSED' && after.status === 'CLOSED') this.log.log('transcription provider recovered: breaker CLOSED');
    return { probed: true, state: after };
  }

  private now(): number {
    return this.clock.now().getTime();
  }
}
