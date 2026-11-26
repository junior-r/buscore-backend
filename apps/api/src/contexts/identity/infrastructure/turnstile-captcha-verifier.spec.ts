import { describe, expect, it, vi } from 'vitest';
import { TurnstileCaptchaVerifier } from './turnstile-captcha-verifier';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('TurnstileCaptchaVerifier', () => {
  it('is disabled without a secret: no site key, every request passes, Cloudflare never called', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const v = new TurnstileCaptchaVerifier(undefined, '0x4AAA-site', fetchImpl);
    expect(v.siteKey).toBeNull();
    await expect(v.verify(undefined, undefined)).resolves.toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends secret, token and ip; accepts success', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json(200, { success: true }));
    const v = new TurnstileCaptchaVerifier('secret', 'site', fetchImpl);
    expect(v.siteKey).toBe('site');
    await expect(v.verify('tok', '203.0.113.9')).resolves.toBe(true);
    const body = fetchImpl.mock.calls[0]![1]!.body as URLSearchParams;
    expect(Object.fromEntries(body)).toEqual({ secret: 'secret', response: 'tok', remoteip: '203.0.113.9' });
  });

  it('fails closed: missing/oversized token, rejection, http error, bad json, network error', async () => {
    const cases: Array<[string | undefined, () => Promise<Response>]> = [
      [undefined, () => Promise.resolve(json(200, { success: true }))],
      ['x'.repeat(2049), () => Promise.resolve(json(200, { success: true }))],
      ['tok', () => Promise.resolve(json(200, { success: false, 'error-codes': ['invalid-input-response'] }))],
      ['tok', () => Promise.resolve(json(500, {}))],
      ['tok', () => Promise.resolve(json(200, { nope: 1 }))],
      ['tok', () => Promise.reject(new TypeError('fetch failed'))],
    ];
    for (const [token, answer] of cases) {
      const v = new TurnstileCaptchaVerifier('secret', 'site', vi.fn<typeof fetch>().mockImplementation(answer));
      await expect(v.verify(token, undefined)).resolves.toBe(false);
    }
  });
});
