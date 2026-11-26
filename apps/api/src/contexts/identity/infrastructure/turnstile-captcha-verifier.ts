import { Logger } from '@nestjs/common';
import { z } from 'zod';
import type { CaptchaVerifier } from '../application/ports/captcha-verifier.port';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 10_000;
const MAX_TOKEN = 2048;

const siteverifySchema = z.object({ success: z.boolean(), 'error-codes': z.array(z.string()).optional() });

/**
 * Cloudflare Turnstile siteverify. Disabled (always true) while no secret is configured, so local
 * development needs no widget. Network errors, timeouts, non-2xx and malformed answers count as a
 * failure (fail closed).
 */
export class TurnstileCaptchaVerifier implements CaptchaVerifier {
  private readonly logger = new Logger('Turnstile');

  constructor(
    private readonly secret: string | undefined,
    readonly siteKeyValue: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get siteKey(): string | null {
    return this.secret && this.siteKeyValue ? this.siteKeyValue : null;
  }

  async verify(token: string | undefined, remoteIp: string | undefined): Promise<boolean> {
    if (!this.secret) return true;
    if (!token || token.length > MAX_TOKEN) return false;
    const body = new URLSearchParams({ secret: this.secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    try {
      const res = await this.fetchImpl(SITEVERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) return this.reject(`http-${res.status}`);
      const parsed = siteverifySchema.safeParse(await res.json());
      if (!parsed.success) return this.reject('bad-response');
      return parsed.data.success || this.reject(parsed.data['error-codes']?.join(',') || 'unknown');
    } catch {
      return this.reject('network-error');
    }
  }

  private reject(reason: string): false {
    this.logger.warn(`token rejected: ${reason}`);
    return false;
  }
}
