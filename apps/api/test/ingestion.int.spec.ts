import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { PrismaService } from '../src/shared-kernel/infrastructure/prisma/prisma.service';
import { FakeAvra } from './support/fake-avra';
import { FakeMediaWorker } from './support/fake-media-worker';
import { FakeMlWorker } from './support/fake-ml-worker';
import { freshDatabase, TEST_VALKEY_URL } from './support/test-database';

const AVRA_TOKEN = 'avra_test_token_not_real';
const INTERNAL = 'internal-test-token-0123456789';
const OWNER = { email: 'owner@example.test', password: 'owner-password-1234' };
const STUDENT = { email: 'student@example.test', password: 'student-password-1234' };

type Agent = ReturnType<typeof request>;

/**
 * Phase 1 pipeline against real Postgres + Valkey/BullMQ, a fake Avra and a fake media-worker:
 * catalog, tusd hooks, AudioJob state machine, persist-before-send tus submission, signed
 * webhooks + inbox, circuit breaker, resume sweeper, provider failures, idempotency keys.
 */
describe('Catalog + ingestion + Avra adapter (integration)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buscore-it-'));
  const mediaDir = join(dir, 'media');
  const prefix = `it_${randomUUID().slice(0, 8)}`;
  const avra = new FakeAvra(AVRA_TOKEN);
  const media = new FakeMediaWorker(mediaDir, INTERNAL);
  const ml = new FakeMlWorker(INTERNAL);
  let app: INestApplication;
  let http: Agent;
  let prisma: PrismaService['client'];
  let ownerToken: string;
  let topicId: string;
  let categoryId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const signIn = async (who: { email: string; password: string }) =>
    (await http.post('/api/v1/auth/sign-in').send({ ...who, client: 'mobile' }).expect(200)).body.accessToken as string;

  /** What tusd sends to the hook endpoint. */
  const hook = (type: string, upload: Record<string, unknown>, headers: Record<string, string[]> = {}) =>
    http.post(`/internal/hooks/tusd?token=${INTERNAL}`).send({ Type: type, Event: { Upload: upload, HTTPRequest: { Header: headers } } });

  const startUpload = async (token: string, overrides: Record<string, string> = {}) => {
    const res = await hook(
      'pre-create',
      {
        ID: null,
        Size: 3_000_000,
        SizeIsDeferred: false,
        MetaData: { clientUploadId: randomUUID(), topicId, filename: 'clase-vrm.m4a', filetype: 'audio/mp4', title: 'Clase VRM', ...overrides },
      },
      { Authorization: [`Bearer ${token}`] },
    ).expect(200);
    return res.body as { ChangeFileInfo?: { ID: string }; RejectUpload?: boolean; HTTPResponse?: { StatusCode: number; Body: string } };
  };

  /** pre-create + post-finish; `before` runs in between (to arm a failure for this job). */
  const upload = async (before?: (id: string) => void) => {
    const created = await startUpload(ownerToken);
    const id = created.ChangeFileInfo!.ID;
    before?.(id);
    await hook('post-finish', { ID: id, Size: 3_000_000 }).expect(200);
    return id;
  };

  const eventually = async (check: () => Promise<boolean>, what: string, timeoutMs = 15_000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const breaker = async () => (await http.get('/api/v1/admin/transcription-provider').set(auth(ownerToken)).expect(200)).body.breaker.status as string;

  const job = async (id: string) => (await http.get(`/api/v1/audio-jobs/${id}`).set(auth(ownerToken)).expect(200)).body;

  /** After the transcript the pipeline goes on by itself (indexing, enrichment). */
  const AFTER_TRANSCRIPT = ['TRANSCRIPT_RECEIVED', 'INDEXING', 'ENRICHING', 'COMPLETED', 'COMPLETED_PARTIAL'];
  const waitFor = async (id: string, state: string, timeoutMs = 20_000) => {
    const until = Date.now() + timeoutMs;
    let last = '';
    while (Date.now() < until) {
      last = (await job(id)).state;
      if (last === state || (state === 'TRANSCRIPT_RECEIVED' && AFTER_TRANSCRIPT.includes(last))) return job(id);
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`job ${id} stayed ${last}, expected ${state}`);
  };

  beforeAll(async () => {
    await avra.start();
    await media.start();
    await ml.start();
    writeFileSync(join(dir, 'avra_token'), AVRA_TOKEN);
    writeFileSync(join(dir, 'internal_token'), INTERNAL);
    const { config } = loadConfig({
      NODE_ENV: 'test',
      WORKERS_ENABLED: 'true',
      DATABASE_URL: await freshDatabase(),
      VALKEY_URL: TEST_VALKEY_URL,
      QUEUE_PREFIX: prefix,
      AVRA_BASE_URL: avra.baseUrl,
      AVRA_TUS_URL: `${avra.baseUrl}/files/`,
      AVRA_UPLOAD_TOKEN_FILE: join(dir, 'avra_token'),
      INTERNAL_TOKEN_FILE: join(dir, 'internal_token'),
      MEDIA_WORKER_URL: media.baseUrl,
      ML_WORKER_URL: ml.baseUrl,
      // Phase 3 steps run after the transcript (indexing on the fake ml-worker); concept
      // extraction is covered by knowledge.int.spec.ts.
      ENRICHMENT_ENABLED: 'false',
      MEDIA_DIR: mediaDir,
      AVRA_TUS_CHUNK_MB: '1',
      AVRA_MAX_ATTEMPTS: '3',
      OUTBOX_POLL_MS: '50',
      PROVIDER_PROBE_INTERVAL_MS: '200',
      PROVIDER_CLOSED_PROBE_MS: '200',
      BREAKER_FAILURE_THRESHOLD: '2',
      BREAKER_COOLDOWN_MS: '300',
      BREAKER_MAX_COOLDOWN_MS: '600',
      REMOTE_POLL_AFTER_MS: '2000',
      REMOTE_PROGRESS_POLL_MS: '200',
      QUEUE_RECHECK_MS: '200',
      AUTH_RATE_LIMIT_PER_MIN: '1000',
    });
    app = await createApp(config, { logger: false });
    await app.listen(0, '127.0.0.1');
    avra.webhookUrl = `${await app.getUrl()}/api/webhooks/avra`.replace('[::1]', '127.0.0.1');
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService).client;
    await app.get(BootstrapOwner).execute({ email: OWNER.email, displayName: 'Owner', password: OWNER.password });
    ownerToken = await signIn(OWNER);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await avra.stop();
    await media.stop();
    await ml.stop();
    const redis = new Redis(TEST_VALKEY_URL);
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('catalog', () => {
    it('builds a category tree with topics; slugs are unique per parent; moves rewrite the subtree', async () => {
      const root = (await http.post('/api/v1/categories').set(auth(ownerToken)).send({ name: 'Placas Madre' }).expect(201)).body;
      const power = (await http.post('/api/v1/categories').set(auth(ownerToken)).send({ name: 'Etapas de Potencia', parentId: root.id }).expect(201)).body;
      const vrm = (await http.post('/api/v1/categories').set(auth(ownerToken)).send({ name: 'VRM', parentId: power.id }).expect(201)).body;
      expect(power.slug).toBe('etapas-de-potencia');
      expect(vrm.ancestorIds).toEqual([root.id, power.id, vrm.id]);

      const dup = await http.post('/api/v1/categories').set(auth(ownerToken)).send({ name: 'VRM', parentId: power.id }).expect(409);
      expect(JSON.parse(dup.text)).toMatchObject({ code: 'SLUG_TAKEN' });
      const cycle = await http.patch(`/api/v1/categories/${root.id}`).set(auth(ownerToken)).send({ parentId: vrm.id }).expect(422);
      expect(JSON.parse(cycle.text)).toMatchObject({ code: 'INVALID_MOVE' });

      // Move "Etapas de Potencia" to the root: its child follows.
      await http.patch(`/api/v1/categories/${power.id}`).set(auth(ownerToken)).send({ parentId: null }).expect(200);
      const list = (await http.get('/api/v1/categories').set(auth(ownerToken)).expect(200)).body.items as { id: string; ancestorIds: string[] }[];
      expect(list.find((c) => c.id === vrm.id)?.ancestorIds).toEqual([power.id, vrm.id]);

      const topic = (await http.post(`/api/v1/categories/${vrm.id}/topics`).set(auth(ownerToken)).send({ name: 'Fases y MOSFETs' }).expect(201)).body;
      topicId = topic.id;
      categoryId = vrm.id;
      const notEmpty = await http.delete(`/api/v1/categories/${power.id}`).set(auth(ownerToken)).expect(409);
      expect(JSON.parse(notEmpty.text)).toMatchObject({ code: 'CATEGORY_NOT_EMPTY' });
      await http.delete(`/api/v1/categories/${root.id}`).set(auth(ownerToken)).expect(204);
    });

    it('a student sees only the granted subtree and cannot write or upload there', async () => {
      const other = (await http.post('/api/v1/categories').set(auth(ownerToken)).send({ name: 'Audio' }).expect(201)).body;
      const invite = await http
        .post('/api/v1/admin/invites')
        .set(auth(ownerToken))
        .send({ email: STUDENT.email, roleKey: 'STUDENT', grants: [{ scopeType: 'CATEGORY', categoryId, level: 'STUDY' }] })
        .expect(201);
      const token = String(invite.body.acceptUrl).split('/invite/')[1];
      await http.post(`/api/v1/auth/invites/${token}/accept`).send({ displayName: 'Ana', password: STUDENT.password }).expect(201);
      const student = await signIn(STUDENT);

      const visible = ((await http.get('/api/v1/categories').set(auth(student)).expect(200)).body.items as { id: string }[]).map((c) => c.id);
      expect(visible).toEqual([categoryId]);
      expect(visible).not.toContain(other.id);
      await http.get(`/api/v1/categories/${other.id}/topics`).set(auth(student)).expect(404);
      expect((await http.get(`/api/v1/categories/${categoryId}/topics`).set(auth(student)).expect(200)).body.items).toHaveLength(1);
      await http.post(`/api/v1/categories/${categoryId}/topics`).set(auth(student)).send({ name: 'x' }).expect(403);

      const denied = await startUpload(student);
      expect(denied.RejectUpload).toBe(true);
      expect(denied.HTTPResponse?.StatusCode).toBe(403);
    });
  });

  describe('tusd hooks', () => {
    it('needs the internal token and a signed-in user; validates metadata; clientUploadId is idempotent', async () => {
      await http.post('/internal/hooks/tusd').send({ Type: 'pre-create', Event: { Upload: {} } }).expect(401);
      await http.post('/api/internal/hooks/tusd').send({}).expect(404); // not under /api: the tunnel cannot reach it

      const anonymous = (await hook('pre-create', { Size: 10, MetaData: {} }).expect(200)).body;
      expect(anonymous.HTTPResponse.StatusCode).toBe(401);
      const bad = await startUpload(ownerToken, { topicId: 'not-a-uuid' });
      expect(bad.HTTPResponse?.StatusCode).toBe(400);
      const notAudio = await startUpload(ownerToken, { filetype: 'application/pdf' });
      expect(notAudio.HTTPResponse?.StatusCode).toBe(415);

      const clientUploadId = randomUUID();
      const first = await startUpload(ownerToken, { clientUploadId });
      expect(first.ChangeFileInfo?.ID).toMatch(/^[0-9a-f-]{36}$/);
      const again = await startUpload(ownerToken, { clientUploadId });
      expect(again.HTTPResponse?.StatusCode).toBe(409);
      expect(JSON.parse(again.HTTPResponse!.Body)).toMatchObject({ code: 'UPLOAD_EXISTS', audioJobId: first.ChangeFileInfo!.ID, uploadUrl: `/files/${first.ChangeFileInfo!.ID}` });

      await hook('post-terminate', { ID: first.ChangeFileInfo!.ID }).expect(200);
      expect((await job(first.ChangeFileInfo!.ID)).state).toBe('CANCELLED');
    });
  });

  describe('pipeline', () => {
    // Each test starts with Avra up and the breaker CLOSED (a previous outage may still be healing).
    beforeEach(async () => {
      avra.reset();
      await eventually(async () => (await breaker()) === 'CLOSED', 'breaker CLOSED');
    });

    it('FIFO: a later upload that is prepared first still waits for the older one; progress is exposed', async () => {
      const first = await upload((id) => media.slow.set(id, 1500)); // a long file: slow to prepare
      const second = await upload();
      // The second one is ready long before the first, but must not jump the queue.
      await eventually(async () => (await job(second)).state === 'READY_FOR_TRANSCRIPTION', 'second ready');
      const waiting = (await http.get(`/api/v1/sessions/${(await job(second)).sessionId}`).set(auth(ownerToken)).expect(200)).body.latestJob;
      expect(waiting).toMatchObject({ state: 'READY_FOR_TRANSCRIPTION', queueAhead: 1, progress: 0.1, stageProgress: null });
      expect(avra.creationsFor(second)).toHaveLength(0);

      await waitFor(first, 'TRANSCRIPT_RECEIVED');
      await waitFor(second, 'TRANSCRIPT_RECEIVED');
      const order = [...avra.jobs.values()].map((j) => j.title).filter((t) => t.includes(first) || t.includes(second));
      expect(order.map((t) => (t.includes(first) ? 'first' : 'second'))).toEqual(['first', 'second']);
      const done = (await http.get(`/api/v1/sessions/${(await job(second)).sessionId}`).set(auth(ownerToken)).expect(200)).body.latestJob;
      expect(done.queueAhead).toBeNull();
      expect(done.progress).toBeGreaterThanOrEqual(0.8);
    });

    it('happy path: upload → prepare → tus to Avra in chunks → webhook → transcript stored', async () => {
      const id = await upload();
      const done = await waitFor(id, 'COMPLETED_PARTIAL');
      expect(done.sessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(done.events.map((e: { toState: string }) => e.toState)).toEqual([
        'UPLOADING',
        'UPLOADED',
        'PREPARING',
        'READY_FOR_TRANSCRIPTION',
        'SUBMITTING',
        'TRANSCRIBING_REMOTE',
        'TRANSCRIPT_RECEIVED',
        // Phase 3: chunks + embeddings, then enrichment (disabled here → partial, still searchable).
        'INDEXING',
        'ENRICHING',
        'COMPLETED_PARTIAL',
      ]);
      expect(await prisma.transcriptChunk.count({ where: { transcript: { audioJobId: id } } })).toBeGreaterThan(0);
      const [remote] = avra.transcriptionsFor(id);
      expect(avra.creationsFor(id)).toHaveLength(1);
      expect(remote?.received).toBe(2_500_000); // 3 PATCH chunks of ≤ 1 MB

      const transcript = await prisma.transcript.findFirstOrThrow({ where: { audioJobId: id }, include: { segments: { orderBy: { idx: 'asc' } } } });
      expect(transcript.segments.map((s) => [s.startMs, s.endMs, s.speaker])).toEqual([
        [0, 1500, 'Profesor'],
        [1500, 3000, 'Profesor'],
      ]);
      const asset = await prisma.audioAsset.findFirstOrThrow({ where: { jobs: { some: { id } } } });
      expect(asset.currentTranscriptId).toBe(transcript.id);
      await eventually(async () => (await prisma.outboxEvent.count({ where: { aggregateId: id, publishedAt: null } })) === 0, 'outbox published');
    });

    it('webhooks: duplicate deliveries are stored once; bad signatures and stale timestamps are refused', async () => {
      const [remote] = [...avra.jobs.values()].filter((j) => j.status === 'DONE');
      const deliveryId = randomUUID();
      expect(await avra.sendWebhook(remote!, 'job.done', deliveryId)).toBe(200);
      expect(await avra.sendWebhook(remote!, 'job.done', deliveryId)).toBe(200);
      expect(await prisma.inboxMessage.count({ where: { messageId: deliveryId } })).toBe(1);
      expect(await avra.sendWebhook(remote!, 'job.done', randomUUID(), Math.floor(Date.now() / 1000) - 3600)).toBe(401);

      const forged = await http
        .post('/api/webhooks/avra')
        .set({ 'x-avra-timestamp': String(Math.floor(Date.now() / 1000)), 'x-avra-signature': `sha256=${'0'.repeat(64)}`, 'content-type': 'application/json' })
        .send('{"event":"job.done","deliveryId":"x","job":{"id":"y","status":"DONE"}}')
        .expect(401);
      expect(JSON.parse(forged.text)).toMatchObject({ code: 'INVALID_SIGNATURE' });
    });

    it('Avra down → WAITING_TRANSCRIPTION_API + breaker OPEN → Avra back → resumes automatically, exactly one transcription', async () => {
      avra.down = true;
      const id = await upload();
      const waiting = await waitFor(id, 'WAITING_TRANSCRIPTION_API');
      const parkedEvent = (waiting.events as { toState: string; reason: string | null }[]).find((e) => e.toState === 'WAITING_TRANSCRIPTION_API');
      expect(parkedEvent?.reason).toMatch(/did not respond/i);

      // Repeated failures (sweeper retries) open the breaker; the admin view shows it.
      await eventually(async () => ['OPEN', 'HALF_OPEN'].includes(await breaker()), 'breaker OPEN');
      expect(['WAITING_TRANSCRIPTION_API', 'SUBMITTING']).toContain((await job(id)).state);
      expect(avra.creationsFor(id)).toHaveLength(0);

      avra.down = false;
      await waitFor(id, 'TRANSCRIPT_RECEIVED');
      expect(avra.transcriptionsFor(id)).toHaveLength(1);
      expect(await breaker()).toBe('CLOSED');
    });

    it('outage in the middle of the tus upload: resumes from the server offset (persist-before-send, no second Avra job)', async () => {
      avra.goDownAfterChunks(1); // first chunk lands, then Avra goes down
      const id = await upload();
      await waitFor(id, 'WAITING_TRANSCRIPTION_API');
      const parked = await prisma.audioJob.findUniqueOrThrow({ where: { id } });
      expect(parked.remoteUploadUrl).toBeTruthy(); // persisted before the first byte
      expect(avra.creationsFor(id)[0]?.received).toBe(1024 * 1024);

      avra.down = false;
      await waitFor(id, 'TRANSCRIPT_RECEIVED');
      expect(avra.creationsFor(id)).toHaveLength(1);
      expect(avra.transcriptionsFor(id)).toHaveLength(1);
      expect((await prisma.audioJob.findUniqueOrThrow({ where: { id } })).remoteJobId).toBe(parked.remoteJobId);
    });

    it('Avra transcription fails → new attempt → transcript; invalid media → FAILED_PERMANENT → admin retry with Idempotency-Key', async () => {
      const id = await upload((created) => avra.failTranscriptionOf.add(created));
      const done = await waitFor(id, 'TRANSCRIPT_RECEIVED');
      expect(done.attempt).toBe(1);
      expect(avra.creationsFor(id)).toHaveLength(2);

      const created = await startUpload(ownerToken);
      const bad = created.ChangeFileInfo!.ID;
      media.invalid.add(bad);
      await hook('post-finish', { ID: bad }).expect(200);
      const failed = await waitFor(bad, 'FAILED_PERMANENT');
      expect(failed.lastErrorCode).toBe('INVALID_MEDIA');

      media.invalid.delete(bad);
      const key = randomUUID();
      const retried = await http.post(`/api/v1/audio-jobs/${bad}/retry`).set(auth(ownerToken)).set('Idempotency-Key', key).expect(200);
      expect(retried.body).toMatchObject({ state: 'UPLOADED', attempt: 1 }); // never prepared → prepare again
      const replay = await http.post(`/api/v1/audio-jobs/${bad}/retry`).set(auth(ownerToken)).set('Idempotency-Key', key).expect(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(retried.body);
      const reused = await http.post('/api/v1/categories').set(auth(ownerToken)).set('Idempotency-Key', key).send({ name: 'Otra' }).expect(422);
      expect(JSON.parse(reused.text)).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
      await waitFor(bad, 'TRANSCRIPT_RECEIVED');
    });

    it('a student cannot see or retry the owner’s jobs', async () => {
      const student = await signIn(STUDENT);
      const [mine] = (await http.get('/api/v1/audio-jobs').set(auth(ownerToken)).expect(200)).body.items as { id: string }[];
      const res = await http.post(`/api/v1/audio-jobs/${mine!.id}/retry`).set(auth(student)).expect(403);
      expect(JSON.parse(res.text)).toMatchObject({ code: 'FORBIDDEN' });
      expect((await http.get('/api/v1/audio-jobs').set(auth(student)).expect(200)).body.items).toEqual([]);
    });
  });

  it('multi-audio classes: append by sessionId, global timeline, class audio, reorder and remove', async () => {
    const created = await http.post('/api/v1/sessions').set(auth(ownerToken)).send({ topicId, title: 'Clase en partes' }).expect(201);
    const sessionId = created.body.id as string;
    expect(created.body.status).toBe('DRAFT');
    expect(created.body.assets).toEqual([]);

    const ids: string[] = [];
    for (const name of ['parte-1.m4a', 'parte-2.m4a']) {
      const started = await startUpload(ownerToken, { sessionId, filename: name });
      const id = started.ChangeFileInfo!.ID;
      await hook('post-finish', { ID: id, Size: 3_000_000 }).expect(200);
      ids.push(id);
    }
    for (const id of ids) await waitFor(id, 'TRANSCRIPT_RECEIVED');

    const detail = (await http.get(`/api/v1/sessions/${sessionId}`).set(auth(ownerToken)).expect(200)).body;
    expect(detail.assets.map((a: { originalFilename: string; position: number; offsetMs: number }) => [a.originalFilename, a.position, a.offsetMs])).toEqual([
      ['parte-1.m4a', 0, 0],
      ['parte-2.m4a', 1, 3000],
    ]);
    expect(detail.durationSec).toBe(6);
    const transcript = (await http.get(`/api/v1/sessions/${sessionId}/transcript`).set(auth(ownerToken)).expect(200)).body;
    expect(transcript.segments.map((g: { idx: number; startMs: number }) => [g.idx, g.startMs])).toEqual([
      [0, 0],
      [1, 1500],
      [2, 3000],
      [3, 4500],
    ]);

    // Both parts prepared → the class audio is concatenated in order.
    await eventually(async () => media.concats.some((c) => c.sessionId === sessionId && c.inputs.length === 2), 'class audio concat');
    await eventually(async () => (await prisma.classSession.findUniqueOrThrow({ where: { id: sessionId } })).playbackPath?.startsWith(`sessions/${sessionId}/`) === true, 'class audio applied');

    const [first, second] = detail.assets.map((a: { id: string }) => a.id) as [string, string];
    const reordered = (
      await http.put(`/api/v1/sessions/${sessionId}/assets/order`).set(auth(ownerToken)).send({ assetIds: [second, first], version: detail.timelineVersion }).expect(200)
    ).body;
    expect(reordered.assets.map((a: { id: string; offsetMs: number }) => [a.id, a.offsetMs])).toEqual([
      [second, 0],
      [first, 3000],
    ]);
    const stale = await http.put(`/api/v1/sessions/${sessionId}/assets/order`).set(auth(ownerToken)).send({ assetIds: [first, second], version: detail.timelineVersion }).expect(409);
    expect(stale.body.code).toBe('TIMELINE_CONFLICT');
    await http.put(`/api/v1/sessions/${sessionId}/assets/order`).set(auth(ownerToken)).send({ assetIds: [first], version: reordered.timelineVersion }).expect(422);
    await eventually(async () => media.concats.filter((c) => c.sessionId === sessionId).at(-1)?.inputs[0]?.startsWith(ids[1]!) === true, 'rebuilt in the new order');

    await http.delete(`/api/v1/sessions/${sessionId}/assets/${second}`).set(auth(ownerToken)).expect(204);
    const after = (await http.get(`/api/v1/sessions/${sessionId}`).set(auth(ownerToken)).expect(200)).body;
    expect(after.assets.map((a: { id: string; position: number; offsetMs: number }) => [a.id, a.position, a.offsetMs])).toEqual([[first, 0, 0]]);
  });
});
