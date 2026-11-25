export const WEBHOOK_VERIFIER = Symbol('WEBHOOK_VERIFIER');

export interface VerifiedWebhook {
  readonly deliveryId: string;
  readonly event: string;
  readonly remoteJobId: string;
  readonly payload: Record<string, unknown>;
}

export type WebhookVerdict =
  | { readonly ok: true; readonly webhook: VerifiedWebhook }
  | { readonly ok: false; readonly reason: 'NOT_CONFIGURED' | 'BAD_SIGNATURE' | 'STALE' | 'MALFORMED' };

export interface WebhookVerifier {
  verify(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookVerdict;
}
