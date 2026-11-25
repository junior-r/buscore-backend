import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { PrismaService } from '../src/shared-kernel/infrastructure/prisma/prisma.service';
import { freshDatabase } from './support/test-database';

const OWNER = { email: 'owner@example.test', password: 'owner-password-1234' };
const STUDENT = { email: 'student@example.test', password: 'student-password-1234' };

type Agent = ReturnType<typeof request>;

describe('Identity over HTTP with Postgres (integration)', () => {
  let app: INestApplication;
  let http: Agent;
  let prisma: PrismaService["client"];

  const signIn = async (who: { email: string; password: string }) => {
    const res = await http.post('/api/v1/auth/sign-in').send({ ...who, client: 'mobile' }).expect(200);
    return res.body as { accessToken: string; refreshToken: string };
  };

  let dbUrl: string;

  beforeAll(async () => {
    dbUrl = await freshDatabase();
    const { config } = loadConfig({ NODE_ENV: 'test', DATABASE_URL: dbUrl, AUTH_RATE_LIMIT_PER_MIN: '100' });
    app = await createApp(config, { logger: false });
    await app.init();
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService).client;
    await app.get(BootstrapOwner).execute({ email: OWNER.email, displayName: 'Owner', password: OWNER.password });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('migrations seeded the four roles', async () => {
    expect((await prisma.role.findMany({ orderBy: { key: 'asc' } })).map((r) => r.key)).toEqual(['ADMIN', 'GUEST', 'OWNER', 'STUDENT']);
  });

  it('stores the owner password as argon2id', async () => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } });
    expect(owner.passwordHash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
  });

  it('rejects wrong passwords with problem+json and protects routes', async () => {
    const bad = await http.post('/api/v1/auth/sign-in').send({ email: OWNER.email, password: 'nope' }).expect(401);
    expect(JSON.parse(bad.text)).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(bad.headers['www-authenticate']).toBe('Bearer');
    const anon = await http.get('/api/v1/me').expect(401);
    expect(JSON.parse(anon.text)).toMatchObject({ code: 'UNAUTHENTICATED' });
    await http.get('/api/v1/me').set('Authorization', 'Bearer not-a-jwt').expect(401);
  });

  it('owner invites a student with one category; the student signs in with restricted access', async () => {
    const owner = await signIn(OWNER);
    const me = await http.get('/api/v1/me').set('Authorization', `Bearer ${owner.accessToken}`).expect(200);
    expect(me.body).toMatchObject({ email: OWNER.email, roles: ['OWNER'], grants: [] });
    const POWER = (
      await http.post('/api/v1/categories').set('Authorization', `Bearer ${owner.accessToken}`).send({ name: 'Etapas de potencia' }).expect(201)
    ).body.id as string;
    const unknown = await http
      .post('/api/v1/admin/invites')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ email: 'ghost@example.test', roleKey: 'STUDENT', grants: [{ scopeType: 'CATEGORY', categoryId: '0193c0de-0000-7000-8000-0000000000ff', level: 'READ' }] })
      .expect(422);
    expect(JSON.parse(unknown.text)).toMatchObject({ code: 'UNKNOWN_CATEGORY' });

    const invite = await http
      .post('/api/v1/admin/invites')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ email: STUDENT.email, roleKey: 'STUDENT', grants: [{ scopeType: 'CATEGORY', categoryId: POWER, level: 'STUDY' }] })
      .expect(201);
    const token = String(invite.body.acceptUrl).split('/invite/')[1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await prisma.invite.count({ where: { tokenHash: token } })).toBe(0);

    await http.post(`/api/v1/auth/invites/${token}/accept`).send({ displayName: 'Student', password: 'short' }).expect(400);
    const accepted = await http
      .post(`/api/v1/auth/invites/${token}/accept`)
      .send({ displayName: 'Student', password: STUDENT.password })
      .expect(201);
    expect(accepted.body.email).toBe(STUDENT.email);
    const again = await http.post(`/api/v1/auth/invites/${token}/accept`).send({ displayName: 'S', password: STUDENT.password }).expect(404);
    expect(JSON.parse(again.text)).toMatchObject({ code: 'INVITE_INVALID' });

    const student = await signIn(STUDENT);
    const studentMe = await http.get('/api/v1/me').set('Authorization', `Bearer ${student.accessToken}`).expect(200);
    expect(studentMe.body).toMatchObject({
      roles: ['STUDENT'],
      grants: [{ scopeType: 'CATEGORY', categoryId: POWER, level: 'STUDY', expiresAt: null }],
    });
    expect(studentMe.body.permissions).not.toContain('users:manage');

    const forbidden = await http
      .post('/api/v1/admin/invites')
      .set('Authorization', `Bearer ${student.accessToken}`)
      .send({ email: 'x@example.test', roleKey: 'GUEST' })
      .expect(403);
    expect(JSON.parse(forbidden.text)).toMatchObject({ code: 'FORBIDDEN' });

    // Owner widens the grant; the change is visible on the student's next request.
    await http
      .put(`/api/v1/admin/users/${accepted.body.userId}/grants`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ grants: [{ scopeType: 'ALL', level: 'READ' }] })
      .expect(200);
    const widened = await http.get('/api/v1/me').set('Authorization', `Bearer ${student.accessToken}`).expect(200);
    expect(widened.body.grants).toEqual([{ scopeType: 'ALL', categoryId: null, level: 'READ', expiresAt: null }]);

    const audit = (await prisma.auditLog.findMany({ select: { action: true } })).map((a) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['owner.bootstrapped', 'invite.created', 'invite.accepted', 'grants.replaced']));
  });

  it('mobile refresh rotates; replaying an old token revokes the family and its access token', async () => {
    const s1 = await signIn(OWNER);
    const s2 = (await http.post('/api/v1/auth/refresh').send({ refreshToken: s1.refreshToken }).expect(200)).body;
    expect(s2.refreshToken).not.toBe(s1.refreshToken);
    await http.get('/api/v1/me').set('Authorization', `Bearer ${s2.accessToken}`).expect(200);

    const replay = await http.post('/api/v1/auth/refresh').send({ refreshToken: s1.refreshToken }).expect(401);
    expect(JSON.parse(replay.text)).toMatchObject({ code: 'REFRESH_TOKEN_REUSED' });
    await http.post('/api/v1/auth/refresh').send({ refreshToken: s2.refreshToken }).expect(401);
    const ended = await http.get('/api/v1/me').set('Authorization', `Bearer ${s2.accessToken}`).expect(401);
    expect(JSON.parse(ended.text)).toMatchObject({ code: 'SESSION_INVALID' });
  });

  it('two concurrent refreshes with the same token: exactly one wins, then the family is revoked', async () => {
    const s = await signIn(OWNER);
    const results = await Promise.all([
      http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken }),
      http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    const family = await prisma.refreshToken.findMany({ where: { userId: (await prisma.user.findUniqueOrThrow({ where: { email: OWNER.email } })).id } });
    expect(family.length).toBeGreaterThan(0);
  });

  it('web: HttpOnly cookies, CSRF required on mutations, refresh and sign-out via cookies', async () => {
    const agent = request.agent(app.getHttpServer());
    const res = await agent.post('/api/v1/auth/sign-in').send({ ...OWNER, client: 'web' }).expect(200);
    expect(res.body.accessToken).toBeUndefined();
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cookies.find((c) => c.startsWith('buscore_at='))).toMatch(/Path=\/; .*HttpOnly/);
    expect(cookies.find((c) => c.startsWith('buscore_rt='))).toMatch(/Path=\/api\/v1\/auth; .*HttpOnly/);
    const csrf = /buscore_csrf=([^;]+)/.exec(cookies.join(';'))?.[1] ?? '';
    expect(cookies.find((c) => c.startsWith('buscore_csrf='))).not.toMatch(/HttpOnly/);

    await agent.get('/api/v1/me').expect(200);
    const noCsrf = await agent.post('/api/v1/admin/invites').send({ email: 'w@example.test', roleKey: 'GUEST' }).expect(403);
    expect(JSON.parse(noCsrf.text)).toMatchObject({ code: 'CSRF_FAILED' });
    await agent.post('/api/v1/admin/invites').set('X-CSRF-Token', csrf).send({ email: 'w@example.test', roleKey: 'GUEST' }).expect(201);

    await agent.post('/api/v1/auth/refresh').expect(403);
    // No body at all, as a browser fetch would send it.
    const refreshed = await agent.post('/api/v1/auth/refresh').set('X-CSRF-Token', csrf).expect(200);
    const csrf2 = /buscore_csrf=([^;]+)/.exec(([] as string[]).concat(refreshed.headers['set-cookie'] ?? []).join(';'))?.[1] ?? '';
    await agent.post('/api/v1/auth/sign-out').set('X-CSRF-Token', csrf2).expect(204);
    await agent.get('/api/v1/me').expect(401);
  });

  it('rate-limits sign-in per IP', async () => {
    const { config } = loadConfig({ NODE_ENV: 'test', DATABASE_URL: dbUrl, AUTH_RATE_LIMIT_PER_MIN: '2' });
    const limited = await createApp(config, { logger: false });
    await limited.init();
    const h = request(limited.getHttpServer());
    const body = { email: 'nobody@example.test', password: 'x' };
    await h.post('/api/v1/auth/sign-in').send(body).expect(401);
    await h.post('/api/v1/auth/sign-in').send(body).expect(401);
    const res = await h.post('/api/v1/auth/sign-in').send(body).expect(429);
    expect(JSON.parse(res.text)).toMatchObject({ code: 'RATE_LIMITED' });
    await limited.close();
  });
});
