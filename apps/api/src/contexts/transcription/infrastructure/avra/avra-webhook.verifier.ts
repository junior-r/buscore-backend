import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Clock } from '../../../../shared-kernel/application/clock.port';
import type { WebhookVerdict, WebhookVerifier } from '../../application/ports/webhook-verifier.port';
import { avraWebhookSchema } from './avra.schemas';

/**
 * Avra webhook check (~/dev/avra apps/api/src/webhooks/webhook-signature.ts):
 * `X-Avra-Signature: sha256=<hex HMAC-SHA256("<timestamp>.<raw body>", key = hex SHA-256 of the token)>`.
 * Rejects timestamps outside the tolerance (replays).
 */
export class AvraWebhookVerifier implements WebhookVerifier {
  private readonly key?: string;

  constructor(
    uploadToken: string | undefined,
    private readonly toleranceSec: number,
    private readonly clock: Clock,
  ) {
    this.key = uploadToken ? createHash('sha256').update(uploadToken).digest('hex') : undefined;
  }

  verify(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookVerdict {
    if (!this.key) return { ok: false, reason: 'NOT_CONFIGURED' };
    const timestamp = Number(headers['x-avra-timestamp']);
    const signature = headers['x-avra-signature'] ?? '';
    if (!Number.isInteger(timestamp)) return { ok: false, reason: 'MALFORMED' };
    const expected = Buffer.from(`sha256=${createHmac('sha256', this.key).update(`${timestamp}.`).update(rawBody).digest('hex')}`);
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: 'BAD_SIGNATURE' };
    if (Math.abs(this.clock.now().getTime() / 1000 - timestamp) > this.toleranceSec) return { ok: false, reason: 'STALE' };

    let parsed;
    try {
      parsed = avraWebhookSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
    } catch {
      return { ok: false, reason: 'MALFORMED' };
    }
    if (!parsed.success) return { ok: false, reason: 'MALFORMED' };
    return {
      ok: true,
      webhook: {
        deliveryId: parsed.data.deliveryId,
        event: parsed.data.event,
        remoteJobId: parsed.data.job.id,
        payload: parsed.data as unknown as Record<string, unknown>,
      },
    };
  }
}
