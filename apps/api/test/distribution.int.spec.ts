import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { PrismaService } from '../src/shared-kernel/infrastructure/prisma/prisma.service';
import { freshDatabase } from './support/test-database';

const PIN = 'c0e78c188387ef346b7c94329c35e62e6be33e0e96cc52f4625836a3f599c6a1';
const OTHER_CERT = 'f'.repeat(64);
const PACKAGE = 'dev.juniorz.buscore';
const OWNER = { email: 'owner@example.test', password: 'owner-password-1234' };
const ANA = { email: 'ana@example.test', password: 'ana-password-12345' }; // STUDENT: apk:download
const GUEST = { email: 'guest@example.test', password: 'guest-password-1234' }; // no apk:download
const INTERNAL = 'internal-test-token-0123456789';
const APK_MIME = 'application/vnd.android.package-archive';

type Agent = ReturnType<typeof request>;
interface FakeApk {
  packageName: string;
  versionCode: number;
  certs: string[];
}

/**
 * Stand-in for the media-worker's /v1/apk/inspect: answers by the file's SHA-256 (the real
 * signature verification is tested in Go against a signed fixture APK).
 */
function fakeInspector(apkDir: string, known: Map<string, FakeApk>) {
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const { file } = JSON.parse(body) as { file: string };
      const bytes = readFileSync(join(apkDir, file));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const apk = known.get(sha256);
      res.setHeader('content-type', 'application/json');
      if (req.headers['x-internal-token'] !== INTERNAL) return void res.writeHead(401).end('{}');
      if (!apk) return void res.writeHead(422).end(JSON.stringify({ title: 'signature verification failed', code: 'INVALID_APK' }));
      res.end(JSON.stringify({ ...apk, versionName: `0.${apk.versionCode}.0`, minSdk: 29, targetSdk: 37, signingScheme: 3, signingCertSha256: apk.certs, sha256, sizeBytes: bytes.length }));
    });
  });
  return server;
}

describe('APK distribution portal (integration)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buscore-apk-'));
  const known = new Map<string, FakeApk>();
  const inspector = fakeInspector(join(dir, 'apks'), known);
  let app: INestApplication;
  let http: Agent;
  let prisma: PrismaService['client'];
  const tokens: Record<string, string> = {};

  /** A fake APK body registered with the fake inspector. */
  const apk = (info: FakeApk) => {
    const body = randomBytes(50_000);
    known.set(createHash('sha256').update(body).digest('hex'), info);
    return body;
  };
  const upload = (body: Buffer, query = 'channel=STABLE&filename=app-release.apk', who = 'owner') =>
    http.post(`/api/v1/admin/apk-releases?${query}`).set('Authorization', `Bearer ${tokens[who]}`).set('Content-Type', APK_MIME).send(body);
  const auth = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

  let v42: Buffer;
  let v42Id: string;

  beforeAll(async () => {
    await new Promise<void>((r) => inspector.listen(0, '127.0.0.1', r));
    const inspectorUrl = `http://127.0.0.1:${(inspector.address() as AddressInfo).port}`;
    const tokenFile = join(dir, 'internal');
    writeFileSync(tokenFile, INTERNAL);
    const { config } = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: await freshDatabase(),
      APK_DIR: join(dir, 'apks'),
      MEDIA_WORKER_URL: inspectorUrl,
      INTERNAL_TOKEN_FILE: tokenFile,
      APK_PACKAGE_NAME: PACKAGE,
      APK_SIGNING_CERT_SHA256: PIN,
      AUTH_RATE_LIMIT_PER_MIN: '1000',
    });
    app = await createApp(config, { logger: false });
    await app.init();
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService).client;
    await app.get(BootstrapOwner).execute({ email: OWNER.email, displayName: 'Owner', password: OWNER.password });
    const signIn = async (u: { email: string; password: string }) =>
      (await http.post('/api/v1/auth/sign-in').send({ ...u, client: 'mobile' }).expect(200)).body.accessToken as string;
    tokens['owner'] = await signIn(OWNER);
    for (const [who, u, roleKey] of [['ana', ANA, 'STUDENT'], ['guest', GUEST, 'GUEST']] as const) {
      const invite = await http.post('/api/v1/admin/invites').set(auth('owner')).send({ email: u.email, roleKey }).expect(201);
      await http.post(`/api/v1/auth/invites/${String(invite.body.acceptUrl).split('/invite/')[1]}/accept`).send({ displayName: who, password: u.password }).expect(201);
      tokens[who] = await signIn(u);
    }
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    inspector.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('publishes a verified APK signed by the pinned key', async () => {
    v42 = apk({ packageName: PACKAGE, versionCode: 42, certs: [PIN] });
    const res = await upload(v42, 'channel=STABLE&filename=buscore-0.42.0.apk').expect(201);
    expect(res.body).toMatchObject({ channel: 'STABLE', versionCode: 42, versionName: '0.42.0', signingCertSha256: PIN, minSupportedVersionCode: 0 });
    expect(res.body.sha256).toBe(createHash('sha256').update(v42).digest('hex'));
    v42Id = res.body.id;
    expect(readdirSync(join(dir, 'apks'))).toEqual([`${v42Id}.apk`]);
  });

  it.each([
    ['another signing key', { packageName: PACKAGE, versionCode: 43, certs: [OTHER_CERT] }, 'UNTRUSTED_SIGNER'],
    ['an extra unpinned signer', { packageName: PACKAGE, versionCode: 43, certs: [PIN, OTHER_CERT] }, 'UNTRUSTED_SIGNER'],
    ['another package', { packageName: 'com.example.evil', versionCode: 43, certs: [PIN] }, 'WRONG_PACKAGE'],
    ['a versionCode not above the published one', { packageName: PACKAGE, versionCode: 42, certs: [PIN] }, 'VERSION_NOT_NEWER'],
  ])('rejects %s, keeps an audit row and deletes the file', async (_label, info, code) => {
    const res = await upload(apk(info)).expect(422);
    expect(JSON.parse(res.text)).toMatchObject({ code });
    expect(readdirSync(join(dir, 'apks'))).toEqual([`${v42Id}.apk`]);
  });

  it('rejects files that do not verify, non-APK content types and non-publishers', async () => {
    expect(JSON.parse((await upload(randomBytes(1000)).expect(422)).text)).toMatchObject({ code: 'INVALID_APK' });
    await http.post('/api/v1/admin/apk-releases').set(auth('owner')).set('Content-Type', 'text/plain').send('x').expect(415);
    await upload(v42, 'channel=STABLE', 'ana').expect(403);

    const admin = (await http.get('/api/v1/admin/apk-releases').set(auth('owner')).expect(200)).body.items as { status: string; rejectionReason: string | null }[];
    expect(admin.filter((r) => r.status === 'REJECTED').map((r) => r.rejectionReason).sort()).toEqual([
      'INVALID_APK',
      'UNTRUSTED_SIGNER',
      'UNTRUSTED_SIGNER',
      'VERSION_NOT_NEWER',
      'WRONG_PACKAGE',
    ]);
    await http.get('/api/v1/admin/apk-releases').set(auth('ana')).expect(403);
  });

  it('students see releases and get update decisions; guests cannot', async () => {
    const list = (await http.get('/api/v1/apk/releases').set(auth('ana')).expect(200)).body.items;
    expect(list.map((r: { versionCode: number }) => r.versionCode)).toEqual([42]);
    await http.get('/api/v1/apk/releases').set(auth('guest')).expect(403);

    const behind = (await http.get('/api/v1/apk/latest?channel=STABLE&versionCode=41').set(auth('ana')).expect(200)).body;
    expect(behind).toMatchObject({ updateAvailable: true, mandatory: false, latest: { versionCode: 42 } });
    expect(behind.download.url).toMatch(/^\/api\/v1\/apk\/download\/[\w-]+\.[\w-]+$/);
    const current = (await http.get('/api/v1/apk/latest?versionCode=42').set(auth('ana')).expect(200)).body;
    expect(current).toMatchObject({ updateAvailable: false, mandatory: false, download: null });

    await http.patch(`/api/v1/admin/apk-releases/${v42Id}`).set(auth('owner')).send({ minSupportedVersionCode: 42, releaseNotes: 'Grabación en segundo plano.\nCorrecciones.' }).expect(200);
    const old = (await http.get('/api/v1/apk/latest?versionCode=40').set(auth('ana')).expect(200)).body;
    expect(old).toMatchObject({ updateAvailable: true, mandatory: true, latest: { releaseNotes: 'Grabación en segundo plano.\nCorrecciones.' } });
    const tooHigh = await http.patch(`/api/v1/admin/apk-releases/${v42Id}`).set(auth('owner')).send({ minSupportedVersionCode: 99 }).expect(422);
    expect(JSON.parse(tooHigh.text)).toMatchObject({ code: 'INVALID_MIN_SUPPORTED' });
  });

  it('serves the APK through a signed link without a session (Range, digest), logs downloads, honours withdrawal', async () => {
    const { url } = (await http.post(`/api/v1/apk/releases/${v42Id}/download-link`).set(auth('ana')).expect(200)).body;
    const full = await http.get(url).buffer(true).parse(binary as never).expect(200);
    expect(full.headers['content-type']).toBe(APK_MIME);
    expect(full.headers['content-disposition']).toBe('attachment; filename="buscore-0.42.0-42.apk"');
    expect(full.headers['repr-digest']).toBe(`sha-256=:${createHash('sha256').update(v42).digest('base64')}:`);
    expect(Buffer.compare(full.body as Buffer, v42)).toBe(0);
    const part = await http.get(url).set('Range', 'bytes=100-199').buffer(true).parse(binary as never).expect(206);
    expect(Buffer.compare(part.body as Buffer, v42.subarray(100, 200))).toBe(0);
    expect(await prisma.apkDownload.count({ where: { releaseId: v42Id } })).toBe(1); // ranged resume is not a new download

    const [payload, mac] = String(url).split('/').pop()!.split('.');
    await http.get(`/api/v1/apk/download/${payload}.${mac!.slice(0, -2)}xx`).expect(404);

    await http.patch(`/api/v1/admin/apk-releases/${v42Id}`).set(auth('owner')).send({ withdraw: true }).expect(200);
    expect(JSON.parse((await http.get(url).expect(404)).text)).toMatchObject({ code: 'APK_RELEASE_NOT_FOUND' });
    expect((await http.get('/api/v1/apk/releases').set(auth('ana')).expect(200)).body.items).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: { in: ['apk.published', 'apk.rejected', 'apk.updated', 'apk.withdrawn'] } } })).toBeGreaterThanOrEqual(8);
  });

  it('CI publishes with a revocable deploy token; only the newest 3 per channel are kept', async () => {
    // Owner only; the token is returned once and stored hashed.
    await http.post('/api/v1/admin/deploy-tokens').set(auth('ana')).send({ name: 'nope' }).expect(403);
    const created = (await http.post('/api/v1/admin/deploy-tokens').set(auth('owner')).send({ name: 'github-actions' }).expect(201)).body;
    expect(created).toMatchObject({ name: 'github-actions', scopes: ['apk:publish'], revokedAt: null });
    expect(created.token).toMatch(/^bcdeploy_[A-Za-z0-9_-]{43}$/);
    expect(created.token.startsWith(created.prefix)).toBe(true);
    const row = await prisma.deployToken.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.tokenHash).toBe(createHash('sha256').update(created.token).digest('hex'));
    const deploy = { Authorization: `Deploy ${created.token}` };
    const ci = (body: Buffer, channel = 'STABLE') =>
      http.post(`/api/v1/admin/apk-releases?channel=${channel}&filename=app-release.apk`).set(deploy).set('Content-Type', APK_MIME).send(body);

    // Accepted only where a route opts in.
    await http.get('/api/v1/apk/releases').set(deploy).expect(401);
    await http.get('/api/v1/admin/apk-releases').set(deploy).expect(401);

    const ids: string[] = [];
    for (const versionCode of [50, 51, 52, 53]) {
      ids.push((await ci(apk({ packageName: PACKAGE, versionCode, certs: [PIN] })).expect(201)).body.id as string);
    }
    const beta = (await ci(apk({ packageName: PACKAGE, versionCode: 60, certs: [PIN] }), 'BETA').expect(201)).body.id as string;

    const stable = (await http.get('/api/v1/apk/releases?channel=STABLE').set(auth('ana')).expect(200)).body.items;
    expect(stable.map((r: { versionCode: number }) => r.versionCode)).toEqual([53, 52, 51]);
    const archived = await prisma.apkRelease.findUniqueOrThrow({ where: { id: ids[0]! } });
    expect(archived).toMatchObject({ status: 'ARCHIVED', filePath: null });
    expect(archived.archivedAt).not.toBeNull();
    // v42 was withdrawn earlier: withdrawn files stay (not part of the retention window).
    expect(readdirSync(join(dir, 'apks')).sort()).toEqual([v42Id, ...ids.slice(1), beta].map((id) => `${id}.apk`).sort());
    expect(await prisma.auditLog.count({ where: { action: 'apk.archived', targetId: ids[0]! } })).toBe(1);
    const published = await prisma.auditLog.findFirstOrThrow({ where: { action: 'apk.published', targetId: ids[3]! } });
    expect(published.metadata).toMatchObject({ via: 'deploy-token' });
    expect((await prisma.deployToken.findUniqueOrThrow({ where: { id: created.id } })).lastUsedAt).not.toBeNull();

    // The list never shows the token; revocation is immediate.
    const list = (await http.get('/api/v1/admin/deploy-tokens').set(auth('owner')).expect(200)).body.items;
    expect(JSON.stringify(list)).not.toContain(created.token);
    await http.delete(`/api/v1/admin/deploy-tokens/${created.id}`).set(auth('owner')).expect(204);
    await http.delete(`/api/v1/admin/deploy-tokens/${created.id}`).set(auth('owner')).expect(204);
    await ci(apk({ packageName: PACKAGE, versionCode: 54, certs: [PIN] })).expect(401);
    await http.post('/api/v1/admin/apk-releases').set({ Authorization: 'Deploy bcdeploy_forged' }).expect(401);
  });
});

function binary(res: NodeJS.ReadableStream, callback: (err: Error | null, body: Buffer) => void) {
  const parts: Buffer[] = [];
  res.on('data', (c: Buffer) => parts.push(c));
  res.on('end', () => callback(null, Buffer.concat(parts)));
}
