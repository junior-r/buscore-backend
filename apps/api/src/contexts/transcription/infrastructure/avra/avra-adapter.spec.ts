import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { errorFromResponse, remoteFailure } from './avra-errors';
import { AvraWebhookVerifier } from './avra-webhook.verifier';

const TOKEN = 'avra_unit_test_token';
const now = new Date('2026-11-22T12:00:00Z');
const clock = { now: () => now };

/** Same algorithm as ~/dev/avra apps/api/src/webhooks/webhook-signature.ts (signWebhook). */
const sign = (timestamp: number, body: string) =>
  `sha256=${createHmac('sha256', createHash('sha256').update(TOKEN).digest('hex')).update(`${timestamp}.${body}`).digest('hex')}`;

const body = JSON.stringify({ event: 'job.done', deliveryId: 'd-1', job: { id: '0193c0de-0000-7000-8000-000000000001', status: 'DONE' }, transcriptUrl: null });
const ts = Math.floor(now.getTime() / 1000);

describe('AvraWebhookVerifier', () => {
  const verifier = new AvraWebhookVerifier(TOKEN, 300, clock);

  it('accepts a correctly signed, fresh delivery', () => {
    const verdict = verifier.verify(Buffer.from(body), { 'x-avra-timestamp': String(ts), 'x-avra-signature': sign(ts, body) });
    expect(verdict).toMatchObject({ ok: true, webhook: { deliveryId: 'd-1', event: 'job.done', remoteJobId: '0193c0de-0000-7000-8000-000000000001' } });
  });

  it('rejects tampered bodies, wrong keys, stale timestamps and missing config', () => {
    const headers = { 'x-avra-timestamp': String(ts), 'x-avra-signature': sign(ts, body) };
    expect(verifier.verify(Buffer.from(body.replace('DONE', 'FAILED')), headers)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(new AvraWebhookVerifier('other', 300, clock).verify(Buffer.from(body), headers)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    const old = ts - 301;
    expect(verifier.verify(Buffer.from(body), { 'x-avra-timestamp': String(old), 'x-avra-signature': sign(old, body) })).toEqual({ ok: false, reason: 'STALE' });
    expect(new AvraWebhookVerifier(undefined, 300, clock).verify(Buffer.from(body), headers)).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
  });
});

describe('Avra error classification (PROJECT_PROPOSAL §6.6)', () => {
  const res = (status: number, code?: string, headers: Record<string, string> = {}) =>
    new Response(code ? JSON.stringify({ statusCode: status, code, message: 'x' }) : '', { status, headers });

  it.each([
    [503, undefined, 'PROVIDER_UNAVAILABLE'],
    [502, undefined, 'PROVIDER_UNAVAILABLE'],
    [429, undefined, 'RATE_LIMITED'],
    [403, 'QUOTA_EXCEEDED', 'PROVIDER_QUOTA'],
    [401, 'API_TOKEN_INVALID', 'PROVIDER_AUTH'],
    [403, 'API_TOKEN_SCOPE', 'PROVIDER_AUTH'],
    [403, 'API_TOKEN_OWNER_INACTIVE', 'PROVIDER_AUTH'],
    [413, 'FILE_TOO_LARGE', 'INPUT_REJECTED'],
    [415, 'UNSUPPORTED_FILE_TYPE', 'INPUT_REJECTED'],
  ])('HTTP %i %s → %s', async (status, code, category) => {
    expect((await errorFromResponse(res(status, code), 'call')).category).toBe(category);
  });

  it('keeps Retry-After for 429', async () => {
    expect((await errorFromResponse(res(429, undefined, { 'retry-after': '30' }), 'call')).retryAfterMs).toBe(30_000);
  });

  it('maps failed job error codes', () => {
    expect(remoteFailure('INVALID_MEDIA')).toBe('INPUT_REJECTED');
    expect(remoteFailure('TRANSCRIPTION_FAILED')).toBe('PROVIDER_JOB_FAILED');
    expect(remoteFailure('CANCELLED')).toBe('PROVIDER_CANCELLED');
    expect(remoteFailure('QUOTA_EXCEEDED')).toBe('PROVIDER_QUOTA');
  });
});
