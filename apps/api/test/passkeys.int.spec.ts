import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { PrismaService } from '../src/shared-kernel/infrastructure/prisma/prisma.service';
import { SoftwareAuthenticator } from './support/software-authenticator';
import { freshDatabase } from './support/test-database';

const OWNER = { email: 'owner@example.test', password: 'owner-password-1234' };
const BASE = 'https://buscore.example.test';

type Ceremony = { challengeId: string; options: Record<string, unknown> };

describe('Passkeys over HTTP with real WebAuthn verification (integration)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let prisma: PrismaService['client'];
  let bearer: string;

  beforeAll(async () => {
    const { config } = loadConfig({ NODE_ENV: 'test', DATABASE_URL: await freshDatabase(), AUTH_RATE_LIMIT_PER_MIN: '100', PUBLIC_BASE_URL: BASE });
    app = await createApp(config, { logger: false });
    await app.init();
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService).client;
    await app.get(BootstrapOwner).execute({ email: OWNER.email, displayName: 'Owner', password: OWNER.password });
    const res = await http.post('/api/v1/auth/sign-in').send({ ...OWNER, client: 'mobile' }).expect(200);
    bearer = `Bearer ${(res.body as { accessToken: string }).accessToken}`;
  });

  afterAll(async () => {
    await app?.close();
  });

  const register = async (authenticator: SoftwareAuthenticator, expected = 201) => {
    const started = (await http.post('/api/v1/me/passkeys/registration/options').set('Authorization', bearer).send({ password: OWNER.password }).expect(200)).body as Ceremony;
    return http
      .post('/api/v1/me/passkeys/registration')
      .set('Authorization', bearer)
      .send({ challengeId: started.challengeId, response: authenticator.create(started.options), name: 'Windows Hello' })
      .expect(expected);
  };

  const passkeySignIn = async (authenticator: SoftwareAuthenticator, expected = 200) => {
    const started = (await http.post('/api/v1/auth/passkey/options').send({}).expect(200)).body as Ceremony;
    expect(started.options).toMatchObject({ rpId: 'buscore.example.test', userVerification: 'required', allowCredentials: [] });
    return http.post('/api/v1/auth/passkey').send({ challengeId: started.challengeId, response: authenticator.get(started.options), client: 'mobile' }).expect(expected);
  };

  it('asks for the password before a passkey can be added', async () => {
    const res = await http.post('/api/v1/me/passkeys/registration/options').set('Authorization', bearer).send({ password: 'wrong' }).expect(401);
    expect(JSON.parse(res.text)).toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('registers a platform passkey, then signs in with it without an email', async () => {
    const authenticator = new SoftwareAuthenticator('buscore.example.test', BASE);
    const added = await register(authenticator);
    expect(added.body).toMatchObject({ name: 'Windows Hello', synced: false, lastUsedAt: null });

    const session = (await passkeySignIn(authenticator)).body as { accessToken: string };
    const me = await http.get('/api/v1/me').set('Authorization', `Bearer ${session.accessToken}`).expect(200);
    expect(me.body).toMatchObject({ email: OWNER.email });
    const stored = await prisma.passkey.findFirstOrThrow({ where: { name: 'Windows Hello' } });
    expect(stored.counter).toBeGreaterThan(0n);
    expect(stored.lastUsedAt).not.toBeNull();
  });

  it('rejects a replayed challenge, a foreign origin and a passkey without user verification', async () => {
    const authenticator = new SoftwareAuthenticator('buscore.example.test', BASE);
    await register(authenticator);
    const started = (await http.post('/api/v1/auth/passkey/options').send({}).expect(200)).body as Ceremony;
    const response = authenticator.get(started.options);
    await http.post('/api/v1/auth/passkey').send({ challengeId: started.challengeId, response, client: 'mobile' }).expect(200);
    const replay = await http.post('/api/v1/auth/passkey').send({ challengeId: started.challengeId, response, client: 'mobile' }).expect(401);
    expect(JSON.parse(replay.text)).toMatchObject({ code: 'PASSKEY_INVALID' });

    const phishing = new SoftwareAuthenticator('buscore.example.test', 'https://evil.example.test');
    await register(phishing, 401);
    const noUv = new SoftwareAuthenticator('buscore.example.test', BASE, false);
    await register(noUv, 401);
  });

  it('lists and removes passkeys; a removed passkey no longer signs in', async () => {
    const authenticator = new SoftwareAuthenticator('buscore.example.test', BASE);
    const added = (await register(authenticator)).body as { id: string };
    const list = (await http.get('/api/v1/me/passkeys').set('Authorization', bearer).expect(200)).body as { items: { id: string }[] };
    expect(list.items.map((p) => p.id)).toContain(added.id);
    await http.delete(`/api/v1/me/passkeys/${added.id}`).set('Authorization', bearer).expect(204);
    await http.delete(`/api/v1/me/passkeys/${added.id}`).set('Authorization', bearer).expect(404);
    await passkeySignIn(authenticator, 401);
  });

  it('sets the session cookies for web clients', async () => {
    const authenticator = new SoftwareAuthenticator('buscore.example.test', BASE);
    await register(authenticator);
    const started = (await http.post('/api/v1/auth/passkey/options').send({}).expect(200)).body as Ceremony;
    const res = await http.post('/api/v1/auth/passkey').send({ challengeId: started.challengeId, response: authenticator.get(started.options) }).expect(200);
    expect(res.body).not.toHaveProperty('accessToken');
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly/);
  });
});
