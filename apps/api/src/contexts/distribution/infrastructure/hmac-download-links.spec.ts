import { describe, expect, it } from 'vitest';
import { HmacDownloadLinks } from './hmac-download-links';

const now = new Date('2026-11-23T12:00:00Z');
const grant = { releaseId: '0193c0de-0000-7000-8000-000000000001', userId: '0193c0de-0000-7000-8000-000000000002' };

describe('HmacDownloadLinks', () => {
  const links = new HmacDownloadLinks('secret-for-tests', 300);

  it('round-trips a grant until it expires', () => {
    const { token, expiresAt } = links.sign(grant, now);
    expect(expiresAt.toISOString()).toBe('2026-11-23T12:05:00.000Z');
    expect(links.verify(token, now)).toEqual(grant);
    expect(links.verify(token, new Date(now.getTime() + 300_000))).toBe('EXPIRED');
  });

  it('rejects tampered payloads, other keys and junk', () => {
    const { token } = links.sign(grant, now);
    const [payload, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ r: grant.releaseId, u: 'someone-else', e: 9_999_999_999 })).toString('base64url');
    expect(links.verify(`${forged}.${mac}`, now)).toBe('INVALID');
    expect(new HmacDownloadLinks('other-secret', 300).verify(token, now)).toBe('INVALID');
    expect(links.verify(`${payload}`, now)).toBe('INVALID');
    expect(links.verify('a.b', now)).toBe('INVALID');
  });
});
