/**
 * Error classes an LLM provider adapter reports (PROJECT_PROPOSAL §5.11). The router decides what
 * to do from the class only, never from provider-specific messages.
 */
export const LLM_ERROR_CLASSES = [
  'RATE_LIMITED', // short-term limit: block the provider until resetAt (default +60 s), try the next
  'QUOTA_EXHAUSTED', // daily/monthly quota: block until resetAt, try the next
  'UNAVAILABLE', // network, 5xx, overloaded, model unusable: breaker failure, try the next
  'TIMEOUT', // deadline reached: breaker failure, try the next
  'AUTH_FAILED', // bad/expired credential: breaker forced OPEN, admin alert
  'PAYMENT_REQUIRED', // OpenRouter 402 (negative balance): breaker forced OPEN, admin alert
  'INVALID_OUTPUT', // not JSON / failed the schema after the repair attempt
  'CONTEXT_TOO_LONG', // input does not fit this provider: try the next
  'POLICY', // free-first or privacy guard refused (e.g. a paid model answered)
] as const;
export type LlmErrorClass = (typeof LLM_ERROR_CLASSES)[number];

export class LlmError extends Error {
  constructor(
    readonly errorClass: LlmErrorClass,
    message: string,
    /** When the provider may be used again (rate limits, quotas). */
    readonly resetAt: Date | null = null,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

/** Classes that block the provider until `resetAt` instead of counting a breaker failure. */
export const isQuotaClass = (c: LlmErrorClass): boolean => c === 'RATE_LIMITED' || c === 'QUOTA_EXHAUSTED';
/** Classes that cannot heal by retrying: the breaker opens at once and the owner is alerted. */
export const isCredentialClass = (c: LlmErrorClass): boolean => c === 'AUTH_FAILED' || c === 'PAYMENT_REQUIRED';
/** Classes that count as a breaker failure. */
export const isOutageClass = (c: LlmErrorClass): boolean => c === 'UNAVAILABLE' || c === 'TIMEOUT';
