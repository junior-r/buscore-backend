import 'reflect-metadata';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { freshDatabase } from './support/test-database';

const OWNER = { email: 'owner@example.test', password: 'owner-password-1234' };
const GOOD = 'good-token';

describe('Turnstile on web sign-in (integration)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  const siteverify = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const token = new URLSearchParams(init?.body as URLSearchParams).get('response');
    if (token === 'cf-down') throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ success: token === GOOD }), { status: 200 });
  });

  beforeAll(async () => {
    // Stub Cloudflare before the app builds the verifier (it captures fetch).
    vi.stubGlobal('fetch', siteverify);
    const dir = mkdtempSync(join(tmpdir(), 'buscore-turnstile-'));
    writeFileSync(join(dir, 'turnstile.txt'), 'placeholder-secret\n');
    const { config } = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: await freshDatabase(),
      AUTH_RATE_LIMIT_PER_MIN: '100',
      TURNSTILE_SITE_KEY: '0x-site-placeholder',
      TURNSTILE_SECRET_FILE: join(dir, 'turnstile.txt'),
    });
    app = await createApp(config, { logger: false });
    await app.init();
    http = request(app.getHttpServer());
    await app.get(BootstrapOwner).execute({ email: OWNER.email, displayName: 'Owner', password: OWNER.password });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.close();
  });

  it('publishes the site key', async () => {
    expect((await http.get('/api/v1/auth/config').expect(200)).body).toEqual({ turnstileSiteKey: '0x-site-placeholder' });
  });

  it('web sign-in needs a valid token; Cloudflare errors fail closed', async () => {
    for (const captchaToken of [undefined, 'bad', 'cf-down']) {
      const res = await http.post('/api/v1/auth/sign-in').send({ ...OWNER, captchaToken }).expect(400);
      expect(JSON.parse(res.text)).toMatchObject({ code: 'CAPTCHA_FAILED' });
    }
    await http.post('/api/v1/auth/sign-in').send({ ...OWNER, captchaToken: GOOD }).expect(200);
  });

  it('the Android app (client: mobile) signs in without a widget', async () => {
    const calls = siteverify.mock.calls.length;
    await http.post('/api/v1/auth/sign-in').send({ ...OWNER, client: 'mobile' }).expect(200);
    expect(siteverify.mock.calls.length).toBe(calls);
  });

  it('invite acceptance is challenged before the token is even looked up', async () => {
    const res = await http.post('/api/v1/auth/invites/not-a-real-token-but-long-enough-0000000000/accept').send({ displayName: 'X', password: 'student-password-1234' });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text)).toMatchObject({ code: 'CAPTCHA_FAILED' });
  });
});
