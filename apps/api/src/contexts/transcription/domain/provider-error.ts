/**
 * Why a provider call failed, in BusCore terms (PROJECT_PROPOSAL §6.6). The adapter maps the
 * provider's HTTP/error codes to these; use cases decide the state transition from them.
 */
export type ProviderErrorCategory =
  | 'PROVIDER_UNAVAILABLE' // network, timeout, 5xx, Cloudflare 52x → wait, breaker failure
  | 'RATE_LIMITED' //        429 → wait, no breaker penalty
  | 'PROVIDER_QUOTA' //      quota exceeded → wait + admin alert
  | 'PROVIDER_AUTH' //       bad/revoked token or scope → wait, breaker forced open, admin alert
  | 'INPUT_REJECTED' //      file too large / unsupported → permanent failure
  | 'UPLOAD_GONE'; //        tus upload purged (HEAD 404/410) → start a new upload

export class TranscriptionProviderError extends Error {
  constructor(
    readonly category: ProviderErrorCategory,
    message: string,
    readonly providerCode?: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'TranscriptionProviderError';
  }

  /** Errors that mean "the provider is down", which count against the circuit breaker. */
  get countsAsOutage(): boolean {
    return this.category === 'PROVIDER_UNAVAILABLE';
  }
}
