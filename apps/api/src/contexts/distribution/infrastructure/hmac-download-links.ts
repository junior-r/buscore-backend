import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DownloadGrant, DownloadLinks } from '../application/ports/distribution.ports';

/**
 * `<base64url(json {r,u,e})>.<base64url(HMAC-SHA256)>`: binds the release, the user (for the
 * download log) and an expiry. No session needed, so Android's installer and browsers can fetch it.
 */
export class HmacDownloadLinks implements DownloadLinks {
  private readonly key: Buffer;

  constructor(
    secret: string | undefined,
    private readonly ttlSec: number,
  ) {
    this.key = secret ? Buffer.from(secret, 'utf8') : randomBytes(32);
  }

  sign(grant: DownloadGrant, now: Date): { token: string; expiresAt: Date } {
    const expiresAt = new Date(now.getTime() + this.ttlSec * 1000);
    const payload = Buffer.from(JSON.stringify({ r: grant.releaseId, u: grant.userId, e: Math.floor(expiresAt.getTime() / 1000) })).toString('base64url');
    return { token: `${payload}.${this.mac(payload)}`, expiresAt };
  }

  verify(token: string, now: Date): DownloadGrant | 'EXPIRED' | 'INVALID' {
    const [payload, mac] = token.split('.');
    if (!payload || !mac) return 'INVALID';
    const expected = Buffer.from(this.mac(payload));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 'INVALID';
    let data: { r?: unknown; u?: unknown; e?: unknown };
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as typeof data;
    } catch {
      return 'INVALID';
    }
    if (typeof data.r !== 'string' || typeof data.u !== 'string' || typeof data.e !== 'number') return 'INVALID';
    if (data.e * 1000 <= now.getTime()) return 'EXPIRED';
    return { releaseId: data.r, userId: data.u };
  }

  private mac(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }
}
