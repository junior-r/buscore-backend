import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { JobTransitions } from '../src/contexts/ingestion/application/job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../src/contexts/ingestion/application/ports/audio-job.repository';
import { OutboxRelay } from '../src/platform/outbox/outbox-relay.service';
import { PrismaService } from '../src/shared-kernel/infrastructure/prisma/prisma.service';
import { uuidv7 } from '../src/shared-kernel/infrastructure/uuid-v7';
import { freshDatabase, TEST_VALKEY_URL } from './support/test-database';

const OWNER = { email: 'owner@example.test', password: 'owner-password-1234' };
const ANA = { email: 'ana@example.test', password: 'ana-password-12345' }; // STUDY on "Placas" (subtree)
const LUIS = { email: 'luis@example.test', password: 'luis-password-1234' }; // READ on "Audio" only
const AUDIO_BYTES = 10_000;

type Agent = ReturnType<typeof request>;

/**
 * Session/transcript reads, audio Range streaming, full-text search and SSE, all checked against
 * category grants (a grant covers the category's subtree), with real Postgres and Valkey.
 */
describe('Sessions, transcripts, FTS and SSE (integration)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buscore-it-'));
  const mediaDir = join(dir, 'media');
  const prefix = `it_${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let http: Agent;
  let prisma: PrismaService['client'];
  let baseUrl: string;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let audioBody: Buffer;

  const auth = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const signIn = async (u: { email: string; password: string }) =>
    (await http.post('/api/v1/auth/sign-in').send({ ...u, client: 'mobile' }).expect(200)).body.accessToken as string;

  /** A processed session (as ingestion leaves it), written directly for read-side tests. */
  const seedSession = async (topicId: string, title: string, segments: string[], opts: { audio?: boolean; transcript?: boolean } = {}) => {
    const sessionId = uuidv7();
    const assetId = uuidv7();
    const jobId = uuidv7();
    await prisma.classSession.create({ data: { id: sessionId, topicId, ownerId: ids['owner']!, title, status: 'PROCESSING' } });
    if (opts.audio) {
      mkdirSync(join(mediaDir, jobId), { recursive: true });
      writeFileSync(join(mediaDir, jobId, 'playback.ogg'), audioBody);
      writeFileSync(join(mediaDir, jobId, 'peaks.json'), JSON.stringify({ version: 2, data: [0, 1] }));
    }
    await prisma.audioAsset.create({
      data: {
        id: assetId,
        sessionId,
        ownerId: ids['owner']!,
        originalPath: jobId,
        mimeType: 'audio/mpeg',
        originalFilename: 'clase.mp3',
        sizeBytes: 1n,
        source: 'WEB_UPLOAD',
        ...(opts.audio ? { playbackPath: `${jobId}/playback.ogg`, peaksPath: `${jobId}/peaks.json` } : {}),
      },
    });
    await prisma.audioJob.create({ data: { id: jobId, assetId, ownerId: ids['owner']!, clientUploadId: randomUUID(), state: opts.transcript === false ? 'TRANSCRIBING_REMOTE' : 'TRANSCRIPT_RECEIVED' } });
    if (opts.transcript !== false) {
      // An older attempt that must NOT be searched (only the current transcript counts).
      await prisma.transcript.create({
        data: { id: uuidv7(), audioJobId: jobId, sessionId, attempt: 0, provider: 'avra', remoteJobId: randomUUID(), text: 'obsoleto', segments: { create: [{ idx: 0, startMs: 0, endMs: 1000, text: 'transcripcion obsoleta zumbido' }] } },
      });
      const transcriptId = uuidv7();
      await prisma.transcript.create({
        data: {
          id: transcriptId,
          audioJobId: jobId,
          sessionId,
          attempt: 1,
          provider: 'avra',
          remoteJobId: randomUUID(),
          language: 'es',
          text: segments.join(' '),
          segments: { create: segments.map((text, idx) => ({ idx, startMs: idx * 5000, endMs: idx * 5000 + 4800, speaker: 'Profesor', text })) },
        },
      });
      await prisma.classSession.update({ where: { id: sessionId }, data: { currentTranscriptId: transcriptId } });
    }
    return { sessionId, jobId };
  };

  beforeAll(async () => {
    audioBody = randomBytes(AUDIO_BYTES);
    const { config } = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: await freshDatabase(),
      VALKEY_URL: TEST_VALKEY_URL,
      QUEUE_PREFIX: prefix,
      MEDIA_DIR: mediaDir,
      AUTH_RATE_LIMIT_PER_MIN: '1000',
    });
    app = await createApp(config, { logger: false });
    await app.listen(0, '127.0.0.1');
    baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService).client;
    ids['owner'] = (await app.get(BootstrapOwner).execute({ email: OWNER.email, displayName: 'Owner', password: OWNER.password })).userId;
    tokens['owner'] = await signIn(OWNER);

    const cat = async (name: string, parentId?: string) => (await http.post('/api/v1/categories').set(auth('owner')).send({ name, parentId }).expect(201)).body.id as string;
    const topic = async (categoryId: string, name: string) => (await http.post(`/api/v1/categories/${categoryId}/topics`).set(auth('owner')).send({ name }).expect(201)).body.id as string;
    ids['placas'] = await cat('Placas Madre');
    ids['potencia'] = await cat('Etapas de Potencia', ids['placas']);
    ids['audio'] = await cat('Audio');
    ids['vrmTopic'] = await topic(ids['potencia'], 'VRM');
    ids['audioTopic'] = await topic(ids['audio'], 'Amplificadores');

    for (const [who, u, categoryId, level] of [['ana', ANA, ids['placas'], 'STUDY'], ['luis', LUIS, ids['audio'], 'READ']] as const) {
      const invite = await http.post('/api/v1/admin/invites').set(auth('owner')).send({ email: u.email, roleKey: 'STUDENT', grants: [{ scopeType: 'CATEGORY', categoryId, level }] }).expect(201);
      await http.post(`/api/v1/auth/invites/${String(invite.body.acceptUrl).split('/invite/')[1]}/accept`).send({ displayName: who, password: u.password }).expect(201);
      tokens[who] = await signIn(u);
    }

    const vrm = await seedSession(ids['vrmTopic'], 'Clase 3: fases del VRM', [
      'Hoy vemos la conmutación de los MOSFET de la fase VCORE.',
      'El díodo de cuerpo conduce durante el tiempo muerto.',
      'Medimos 1.2 voltios en la bobina de salida.',
    ], { audio: true });
    ids['vrmSession'] = vrm.sessionId;
    ids['vrmJob'] = vrm.jobId;
    ids['ampSession'] = (await seedSession(ids['audioTopic'], 'Clase 1: amplificador clase D', ['El diodo de protección del amplificador y la conmutación PWM.'], { audio: true })).sessionId;
    ids['pendingSession'] = (await seedSession(ids['vrmTopic'], 'Clase 4: pendiente', [], { transcript: false })).sessionId;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    const redis = new Redis(TEST_VALKEY_URL);
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('sessions and transcripts', () => {
    it('lists only sessions inside the caller’s grants (a grant covers subcategories), with cursor pages', async () => {
      const titles = async (who: string) => ((await http.get('/api/v1/sessions').set(auth(who)).expect(200)).body.items as { title: string }[]).map((s) => s.title).sort();
      expect(await titles('owner')).toHaveLength(3);
      expect(await titles('ana')).toEqual(['Clase 3: fases del VRM', 'Clase 4: pendiente']);
      expect(await titles('luis')).toEqual(['Clase 1: amplificador clase D']);

      const first = (await http.get('/api/v1/sessions?limit=2').set(auth('owner')).expect(200)).body;
      expect(first.items).toHaveLength(2);
      const second = (await http.get(`/api/v1/sessions?limit=2&cursor=${first.nextCursor}`).set(auth('owner')).expect(200)).body;
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      const all = [...first.items, ...second.items].map((s: { id: string }) => s.id);
      expect(new Set(all).size).toBe(3);

      const byTopic = (await http.get(`/api/v1/sessions?topicId=${ids['audioTopic']}`).set(auth('ana')).expect(200)).body.items;
      expect(byTopic).toEqual([]); // filter cannot widen access
    });

    it('detail and transcript need read access; hidden sessions look missing', async () => {
      const detail = (await http.get(`/api/v1/sessions/${ids['vrmSession']}`).set(auth('ana')).expect(200)).body;
      expect(detail).toMatchObject({ transcriptReady: true, hasAudio: true, topic: { name: 'VRM' }, latestJob: { state: 'TRANSCRIPT_RECEIVED' } });
      expect(detail.categoryAncestorIds).toEqual([ids['placas'], ids['potencia']]);

      const transcript = (await http.get(`/api/v1/sessions/${ids['vrmSession']}/transcript`).set(auth('ana')).expect(200)).body;
      expect(transcript.segments.map((s: { startMs: number }) => s.startMs)).toEqual([0, 5000, 10000]);
      expect(transcript.segments[1]).toMatchObject({ speaker: 'Profesor', text: expect.stringContaining('díodo') });

      for (const path of ['', '/transcript', '/audio']) {
        const hidden = await http.get(`/api/v1/sessions/${ids['ampSession']}${path}`).set(auth('ana')).expect(404);
        expect(JSON.parse(hidden.text)).toMatchObject({ code: 'SESSION_NOT_FOUND' });
      }
      await http.get(`/api/v1/sessions/${randomUUID()}`).set(auth('ana')).expect(404);
      const pending = await http.get(`/api/v1/sessions/${ids['pendingSession']}/transcript`).set(auth('ana')).expect(409);
      expect(JSON.parse(pending.text)).toMatchObject({ code: 'TRANSCRIPT_NOT_READY' });
      await http.get(`/api/v1/sessions/${ids['vrmSession']}`).expect(401);
    });

    it('streams audio with Range support, behind the same authorization', async () => {
      const full = await http.get(`/api/v1/sessions/${ids['vrmSession']}/audio`).set(auth('ana')).buffer(true).parse(binary as never).expect(200);
      expect(full.headers['content-type']).toBe('audio/ogg');
      expect(full.headers['accept-ranges']).toBe('bytes');
      expect(full.headers['content-length']).toBe(String(AUDIO_BYTES));
      expect(Buffer.compare(full.body as Buffer, audioBody)).toBe(0);

      const part = await http.get(`/api/v1/sessions/${ids['vrmSession']}/audio`).set(auth('ana')).set('Range', 'bytes=100-199').buffer(true).parse(binary as never).expect(206);
      expect(part.headers['content-range']).toBe(`bytes 100-199/${AUDIO_BYTES}`);
      expect(Buffer.compare(part.body as Buffer, audioBody.subarray(100, 200))).toBe(0);

      const tail = await http.get(`/api/v1/sessions/${ids['vrmSession']}/audio`).set(auth('ana')).set('Range', 'bytes=-10').buffer(true).parse(binary as never).expect(206);
      expect(Buffer.compare(tail.body as Buffer, audioBody.subarray(AUDIO_BYTES - 10))).toBe(0);
      await http.get(`/api/v1/sessions/${ids['vrmSession']}/audio`).set(auth('ana')).set('Range', `bytes=${AUDIO_BYTES}-`).expect(416);

      // Browsers' <audio> sends the session cookie, not a bearer token.
      const agent = request.agent(app.getHttpServer());
      await agent.post('/api/v1/auth/sign-in').send({ ...ANA }).expect(200);
      await agent.get(`/api/v1/sessions/${ids['vrmSession']}/audio`).set('Range', 'bytes=0-9').expect(206);
      await agent.get(`/api/v1/sessions/${ids['vrmSession']}/peaks`).expect(200);
      await http.get(`/api/v1/sessions/${ids['pendingSession']}/audio`).set(auth('ana')).expect(409);
    });
  });

  describe('full-text search', () => {
    const search = async (who: string, q: string) => (await http.get('/api/v1/search').query({ q }).set(auth(who)).expect(200)).body;

    it('is accent-insensitive, stems Spanish words and highlights matches', async () => {
      const { hits } = await search('owner', 'diodo');
      expect(hits.map((h: { sessionTitle: string }) => h.sessionTitle).sort()).toEqual(['Clase 1: amplificador clase D', 'Clase 3: fases del VRM']);
      const vrm = hits.find((h: { sessionId: string }) => h.sessionId === ids['vrmSession']);
      expect(vrm.segment).toMatchObject({ idx: 1, startMs: 5000 });
      expect(vrm.snippet).toContain('díodo');

      // Spanish stemming: "voltio" finds "voltios", "fase" finds "fases" (title) and "fase" (segment).
      expect((await search('owner', 'voltio')).hits.map((h: { segment: { idx: number } }) => h.segment.idx)).toEqual([2]);
      expect((await search('owner', 'fase')).hits.length).toBe(2);
      expect((await search('owner', '"bobina de salida"')).hits).toHaveLength(1);
      expect((await search('owner', 'diodo -amplificador')).hits.map((h: { sessionId: string }) => h.sessionId)).toEqual([ids['vrmSession']]);
    });

    it('searches titles, only current transcripts, and only inside the caller’s grants', async () => {
      const titles = (await search('owner', 'amplificador')).hits.filter((h: { segment: unknown }) => h.segment === null);
      expect(titles).toHaveLength(1);
      expect((await search('owner', 'obsoleta zumbido')).hits).toEqual([]);
      expect((await search('ana', 'diodo')).hits.map((h: { sessionId: string }) => h.sessionId)).toEqual([ids['vrmSession']]);
      expect((await search('luis', 'diodo')).hits.map((h: { sessionId: string }) => h.sessionId)).toEqual([ids['ampSession']]);
      expect((await search('luis', 'VCORE')).hits).toEqual([]);

      const short = await http.get('/api/v1/search').query({ q: ' a ' }).set(auth('ana')).expect(422);
      expect(JSON.parse(short.text)).toMatchObject({ code: 'QUERY_TOO_SHORT' });
    });
  });

  describe('SSE /api/v1/events', () => {
    it('delivers job updates to the owner and to users who can read the category, nobody else', async () => {
      const owner = await openStream(baseUrl, tokens['owner']!);
      const ana = await openStream(baseUrl, tokens['ana']!);
      const luis = await openStream(baseUrl, tokens['luis']!);
      try {
        const repo = app.get<AudioJobRepository>(AUDIO_JOB_REPOSITORY);
        const job = (await repo.findById(ids['vrmJob']!))!;
        await app.get(JobTransitions).move(job, 'INDEXING', 'test transition');
        await app.get(OutboxRelay).drain();

        const expected = { audioJobId: ids['vrmJob'], sessionId: ids['vrmSession'], state: 'INDEXING', previousState: 'TRANSCRIPT_RECEIVED', transcriptReady: true };
        expect(await owner.next('audio-job.updated')).toMatchObject({ data: expected });
        const forAna = await ana.next('audio-job.updated');
        expect(forAna.data).toMatchObject(expected);
        expect(forAna.id).toMatch(/^[0-9a-f-]{36}$/);
        await new Promise((r) => setTimeout(r, 300));
        expect(luis.received('audio-job.updated')).toEqual([]);
      } finally {
        [owner, ana, luis].forEach((s) => s.close());
      }
    });

    it('needs authentication', async () => {
      await http.get('/api/v1/events').expect(401);
    });
  });
});

function binary(res: IncomingMessage, callback: (err: Error | null, body: Buffer) => void) {
  const parts: Buffer[] = [];
  res.on('data', (c: Buffer) => parts.push(c));
  res.on('end', () => callback(null, Buffer.concat(parts)));
}

interface SseEvent {
  id?: string;
  type: string;
  data: Record<string, unknown>;
}

/** Minimal SSE client (bearer auth, like mobile). Resolves once the `ready` event arrived. */
async function openStream(baseUrl: string, token: string) {
  const events: SseEvent[] = [];
  const waiters: (() => void)[] = [];
  let buffer = '';
  let response: IncomingMessage | undefined;
  const req = get(`${baseUrl}/api/v1/events`, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } }, (res) => {
    response = res;
    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event: SseEvent = { type: 'message', data: {} };
        for (const line of block.split('\n')) {
          const [field, ...rest] = line.split(':');
          const value = rest.join(':').trimStart();
          if (field === 'event') event.type = value;
          if (field === 'id') event.id = value;
          if (field === 'data') event.data = value ? (JSON.parse(value) as Record<string, unknown>) : {};
        }
        events.push(event);
        waiters.splice(0).forEach((w) => w());
      }
    });
  });
  const next = (type: string, timeoutMs = 5000): Promise<SseEvent> =>
    new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`no ${type} event within ${timeoutMs} ms`)), timeoutMs);
      const check = () => {
        const found = events.find((e) => e.type === type);
        if (found) {
          clearTimeout(timeout);
          events.splice(events.indexOf(found), 1);
          resolve(found);
        } else waiters.push(check);
      };
      check();
    });
  await next('ready');
  return {
    next,
    received: (type: string) => events.filter((e) => e.type === type),
    close: () => {
      response?.destroy();
      req.destroy();
    },
  };
}
