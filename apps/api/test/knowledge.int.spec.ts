import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap/create-app';
import { loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { BullmqPipeline } from '../src/contexts/ingestion/infrastructure/bullmq-pipeline';
import { uuidv7 } from '../src/shared-kernel/infrastructure/uuid-v7';
import { PrismaService } from '../src/shared-kernel/infrastructure/prisma/prisma.service';
import { FakeAvraLive } from './support/fake-avra-live';
import { FakeLlm } from './support/fake-llm';
import { FakeMlWorker } from './support/fake-ml-worker';
import { freshDatabase, TEST_VALKEY_URL } from './support/test-database';

const INTERNAL = 'internal-test-token-0123456789';
const OPENROUTER_KEY = 'sk-or-test-not-a-real-key';
const OWNER = { email: 'owner@example.test', password: 'owner-password-1234' };
const ANA = { email: 'ana@example.test', password: 'ana-password-12345' }; // STUDY on "Placas" (subtree)
const LUIS = { email: 'luis@example.test', password: 'luis-password-1234' }; // READ on "Audio" only

type Agent = ReturnType<typeof request>;

const VRM_CLASS = [
  'Hoy vemos la fase del VRM y sus MOSFET de potencia.',
  'En el lado alto usamos el IRF3205 que aguanta bastante corriente.',
  'El controlador PWM habilita la fase cuando sube VCORE.',
  'VCORE anda por uno punto dos voltios bajo carga.',
  'Si la bobina se calienta revisa el MOSFET del lado bajo.',
];

/**
 * Phase 3 end to end with real Postgres (pgvector, FTS, trigram) and Valkey/BullMQ, a fake
 * ml-worker (deterministic embeddings) and fake AI providers (llm-cli-bridge + OpenRouter):
 * indexing, concept extraction with grounding, hybrid search with RRF and RBAC, the concept
 * review queue, AI quota exhaustion (enrichment waits and resumes by itself), origin policy
 * (classmates never reach claude-cli) and the free-first guard on answers.
 */
describe('Knowledge, AI gateway and hybrid search (integration)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buscore-it-'));
  const prefix = `it_${randomUUID().slice(0, 8)}`;
  const ml = new FakeMlWorker(INTERNAL);
  const llm = new FakeLlm(INTERNAL, OPENROUTER_KEY);
  const live = new FakeAvraLive('avra_live_test_token');
  let app: INestApplication;
  let http: Agent;
  let prisma: PrismaService['client'];
  let pipeline: BullmqPipeline;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const auth = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const signIn = async (u: { email: string; password: string }) =>
    (await http.post('/api/v1/auth/sign-in').send({ ...u, client: 'mobile' }).expect(200)).body.accessToken as string;

  const eventually = async <T>(check: () => Promise<T | false | null | undefined>, what: string, timeoutMs = 20_000): Promise<T> => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const value = await check();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const jobState = (id: string) => prisma.audioJob.findUniqueOrThrow({ where: { id }, select: { state: true, lastErrorCode: true, stateReason: true } });
  const waitState = (id: string, state: string, timeoutMs?: number) => eventually(async () => (await jobState(id)).state === state, `job ${id} ${state}`, timeoutMs);

  /** A session whose transcript just arrived (TRANSCRIPT_RECEIVED), as ingestion leaves it. */
  const seedSession = async (topicId: string, title: string, segments: string[], ownerId: string) => {
    const sessionId = uuidv7();
    const assetId = uuidv7();
    const jobId = uuidv7();
    const transcriptId = uuidv7();
    await prisma.classSession.create({ data: { id: sessionId, topicId, ownerId, title, status: 'READY' } });
    await prisma.audioAsset.create({ data: { id: assetId, sessionId, ownerId, originalPath: jobId, mimeType: 'audio/mpeg', originalFilename: 'clase.mp3', sizeBytes: 1n, source: 'WEB_UPLOAD' } });
    await prisma.audioJob.create({ data: { id: jobId, assetId, ownerId, clientUploadId: randomUUID(), state: 'TRANSCRIPT_RECEIVED', attempt: 1 } });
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
        segments: { create: segments.map((text, idx) => ({ idx, startMs: idx * 5000, endMs: idx * 5000 + 4800, speaker: idx === 2 ? 'SPEAKER_01' : 'SPEAKER_00', text })) },
      },
    });
    await prisma.audioAsset.updateMany({ where: { sessionId }, data: { currentTranscriptId: transcriptId } });
    return { sessionId, jobId };
  };

  const search = async (who: string, q: string) => (await http.get('/api/v1/search').query({ q }).set(auth(who)).expect(200)).body;

  beforeAll(async () => {
    await ml.start();
    await llm.start();
    await live.start();
    writeFileSync(join(dir, 'avra_live'), 'avra_live_test_token');
    writeFileSync(join(dir, 'internal_token'), INTERNAL);
    writeFileSync(join(dir, 'openrouter_key'), OPENROUTER_KEY);
    const { config } = loadConfig({
      NODE_ENV: 'test',
      WORKERS_ENABLED: 'true',
      DATABASE_URL: await freshDatabase(),
      VALKEY_URL: TEST_VALKEY_URL,
      QUEUE_PREFIX: prefix,
      INTERNAL_TOKEN_FILE: join(dir, 'internal_token'),
      ML_WORKER_URL: ml.baseUrl,
      LLM_CLI_BRIDGE_URL: llm.bridgeUrl,
      OPENROUTER_BASE_URL: llm.openRouterUrl,
      OPENROUTER_API_KEY_FILE: join(dir, 'openrouter_key'),
      // `fake/gone:free` is configured but not in the catalog: it must never be requested.
      OPENROUTER_MODELS: 'fake/strong:free,fake/gone:free,fake/backup:free',
      OPENROUTER_VISION_MODELS: 'fake/eye:free',
      OUTBOX_POLL_MS: '50',
      RECONCILE_INTERVAL_MS: '600000',
      BREAKER_FAILURE_THRESHOLD: '3',
      BREAKER_COOLDOWN_MS: '500',
      LLM_RATE_LIMIT_BACKOFF_MS: '1000',
      // The fake bag-of-words embedding is more diluted than bge-m3.
      SEARCH_MIN_SIMILARITY: '0.2',
      AUTH_RATE_LIMIT_PER_MIN: '1000',
      AVRA_BASE_URL: live.baseUrl,
      AVRA_LIVE_TOKEN_FILE: join(dir, 'avra_live'),
      TTS_DIR: join(dir, 'tts'),
    });
    app = await createApp(config, { logger: false });
    await app.listen(0, '127.0.0.1');
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService).client;
    pipeline = app.get(BullmqPipeline, { strict: false });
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
    ids['ana'] = (await prisma.user.findUniqueOrThrow({ where: { email: ANA.email } })).id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await ml.stop();
    await llm.stop();
    await live.stop();
    const redis = new Redis(TEST_VALKEY_URL);
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('indexes and enriches the owner’s lecture through claude-cli: chunks, embeddings, grounded concepts, ai_runs', async () => {
    const vrm = await seedSession(ids['vrmTopic']!, 'Clase 3: fases del VRM', VRM_CLASS, ids['owner']!);
    const amp = await seedSession(ids['audioTopic']!, 'Clase 1: amplificador clase D', ['El amplificador clase D usa un IRF3205 en el puente H.', 'La salida pasa por un filtro LC.'], ids['owner']!);
    Object.assign(ids, { vrmSession: vrm.sessionId, vrmJob: vrm.jobId, ampSession: amp.sessionId, ampJob: amp.jobId });
    await pipeline.index(vrm.jobId, 1);
    await pipeline.index(amp.jobId, 1);
    await waitState(vrm.jobId, 'COMPLETED');
    await waitState(amp.jobId, 'COMPLETED');

    const events = await prisma.audioJobEvent.findMany({ where: { audioJobId: vrm.jobId }, orderBy: { at: 'asc' } });
    expect(events.map((e) => e.toState).slice(-3)).toEqual(['INDEXING', 'ENRICHING', 'COMPLETED']);

    const chunks = await prisma.$queryRaw<{ terms: string[]; has_vec: boolean; model: string; header: string }[]>`
      SELECT terms, embedding IS NOT NULL AS has_vec, embedding_model AS model, context_header AS header
      FROM transcript_chunks c JOIN transcripts t ON t.id = c.transcript_id WHERE t.audio_job_id = ${vrm.jobId}::uuid ORDER BY segment_from`;
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((c) => c.has_vec && c.model === 'bge-m3@fake')).toBe(true);
    expect(chunks[0]!.header).toBe('[Placas Madre > Etapas de Potencia > VRM > Clase 3: fases del VRM]');
    expect(chunks.flatMap((c) => c.terms)).toEqual(expect.arrayContaining(['IRF3205', 'VCORE', '1.2V']));

    const concepts = await prisma.concept.findMany({ select: { canonicalName: true, status: true, kind: true }, orderBy: { canonicalName: 'asc' } });
    expect(concepts).toEqual(
      expect.arrayContaining([
        { canonicalName: 'VRM phase', status: 'VERIFIED', kind: 'CIRCUIT_STAGE' },
        { canonicalName: 'IRF3205', status: 'VERIFIED', kind: 'COMPONENT' },
        { canonicalName: 'VCORE', status: 'VERIFIED', kind: 'RAIL' },
        // Invented by the "model": its quote is not in the transcript, so it stays hidden.
        { canonicalName: 'Phantom rail', status: 'UNVERIFIED', kind: 'RAIL' },
      ]),
    );
    // IRF3205 appears in both lectures: one concept, mentioned twice (merged by name).
    expect(concepts.filter((c) => c.canonicalName === 'IRF3205')).toHaveLength(1);

    const runs = await prisma.aiRun.findMany({ where: { task: 'ENRICHMENT', promptId: 'concept-extraction' } });
    expect(runs.length).toBeGreaterThanOrEqual(2);
    expect(runs.every((r) => r.provider === 'claude-cli' && r.status === 'SUCCEEDED' && r.origin === 'SYSTEM' && r.promptId === 'concept-extraction')).toBe(true);
    expect(llm.openRouterCalls).toBe(0);
  });

  it('hybrid search: part numbers (exact and fuzzy), phrases and meaning, inside the caller’s scope', async () => {
    const exact = await search('ana', 'IRF3205');
    expect(exact.terms).toEqual(['IRF3205']);
    expect(exact.hits[0]).toMatchObject({ sessionId: ids['vrmSession'], matchedBy: expect.arrayContaining(['term', 'keyword']) });
    expect(exact.hits[0].segment.idx).toBeLessThanOrEqual(1);
    // Ana has no grant on "Audio": the amplifier lecture that also says IRF3205 is invisible.
    expect(exact.hits.some((h: { sessionId: string }) => h.sessionId === ids['ampSession'])).toBe(false);
    expect((await search('owner', 'IRF3205')).hits.some((h: { sessionId: string }) => h.sessionId === ids['ampSession'])).toBe(true);
    // Luis (Audio only) never sees the VRM lecture.
    expect((await search('luis', 'IRF3205')).hits.every((h: { sessionId: string }) => h.sessionId === ids['ampSession'])).toBe(true);

    const fuzzy = await search('ana', 'IRF3250');
    expect(fuzzy.hits[0]).toMatchObject({ sessionId: ids['vrmSession'], matchedBy: expect.arrayContaining(['term']) });

    const phrase = await search('ana', 'fase del VRM');
    expect(phrase.hits[0]).toMatchObject({ sessionId: ids['vrmSession'] });
    expect(phrase.hits[0].matchedBy).toContain('keyword');
    expect(phrase.concepts.map((c: { canonicalName: string }) => c.canonicalName)).toContain('VRM phase');
    expect(phrase.hits[0].snippet).toContain('');

    // English question, Spanish lecture: only the semantic branch understands "enables" = "habilita".
    const meaning = await search('ana', 'what enables VCORE');
    const semantic = meaning.hits.find((h: { matchedBy: string[] }) => h.matchedBy.includes('semantic'));
    expect(semantic).toMatchObject({ sessionId: ids['vrmSession'] });
    expect(semantic.segment.idx).toBeLessThanOrEqual(2);
    expect(meaning.degraded).toEqual([]);
  });

  it('search degrades (no vector branch) instead of failing while the ml-worker is down', async () => {
    ml.down = true;
    try {
      const res = await search('ana', 'IRF3205');
      expect(res.degraded).toEqual(['semantic']);
      expect(res.hits[0]).toMatchObject({ sessionId: ids['vrmSession'] });
    } finally {
      ml.down = false;
    }
  });

  it('concepts: students see grounded ones with cited moments; the owner reviews the rest', async () => {
    const list = (await http.get('/api/v1/concepts').set(auth('ana')).expect(200)).body.items as { id: string; canonicalName: string; status: string }[];
    expect(list.map((c) => c.canonicalName).sort()).toEqual(['IRF3205', 'VCORE', 'VRM phase']);
    expect(list.every((c) => c.status === 'VERIFIED')).toBe(true);

    const phaseId = list.find((c) => c.canonicalName === 'VRM phase')!.id;
    const detail = (await http.get(`/api/v1/concepts/${phaseId}`).set(auth('ana')).expect(200)).body;
    expect(detail.aliases).toContain('fase del VRM');
    expect(detail.mentions[0]).toMatchObject({ sessionId: ids['vrmSession'], startMs: 0, groundingScore: 1 });
    expect(detail.relations).toEqual([expect.objectContaining({ type: 'POWERS', direction: 'OUT', concept: expect.objectContaining({ canonicalName: 'VCORE' }) })]);

    const vcoreId = list.find((c) => c.canonicalName === 'VCORE')!.id;
    const vcore = (await http.get(`/api/v1/concepts/${vcoreId}`).set(auth('ana')).expect(200)).body;
    expect(vcore.measurements).toEqual([expect.objectContaining({ value: 1.2, unit: 'V', startMs: 15_000 })]);

    // Luis only sees concepts of the amplifier lecture.
    const luis = (await http.get('/api/v1/concepts').set(auth('luis')).expect(200)).body.items as { canonicalName: string }[];
    expect(luis.map((c) => c.canonicalName)).toEqual(['IRF3205']);
    await http.get(`/api/v1/concepts/${phaseId}`).set(auth('luis')).expect(404);

    // Review queue: only reviewers; the ungrounded concept waits there.
    await http.get('/api/v1/admin/concepts/review').set(auth('ana')).expect(403);
    const queue = (await http.get('/api/v1/admin/concepts/review').set(auth('owner')).expect(200)).body.items as { id: string; canonicalName: string }[];
    const phantom = queue.find((c) => c.canonicalName === 'Phantom rail')!;
    expect(phantom).toBeDefined();
    await http.post(`/api/v1/admin/concepts/${phantom.id}/review`).set(auth('ana')).send({ action: 'APPROVE' }).expect(403);
    await http.post(`/api/v1/admin/concepts/${phantom.id}/review`).set(auth('owner')).send({ action: 'MERGE', intoId: phaseId }).expect(422); // different kind
    await http.post(`/api/v1/admin/concepts/${phantom.id}/review`).set(auth('owner')).send({ action: 'MERGE', intoId: vcoreId }).expect(204);
    const merged = await prisma.concept.findUniqueOrThrow({ where: { id: phantom.id } });
    expect(merged).toMatchObject({ status: 'MERGED', mergedIntoId: vcoreId });
    const vcoreAfter = (await http.get(`/api/v1/concepts/${vcoreId}`).set(auth('owner')).expect(200)).body;
    expect(vcoreAfter.aliases).toContain('Phantom rail');
    expect((await prisma.auditLog.findMany({ where: { action: 'concept.merge' } })).length).toBe(1);
  });

  it('when every AI provider is out of quota, enrichment waits (no failure) and resumes by itself', async () => {
    const s = await seedSession(ids['vrmTopic']!, 'Clase 5: VCORE sin carga', ['Sin carga VCORE baja y la fase se apaga.', 'El IRF3205 queda frío.'], ids['owner']!);
    llm.bridgeMode = 'quota';
    llm.openRouterMode = 'quota';
    llm.resetAt = new Date(Date.now() + 3_000);
    const before = { bridge: llm.bridgeCalls, openRouter: llm.openRouterCalls };
    await pipeline.index(s.jobId, 1);
    const waiting = await eventually(async () => {
      const j = await jobState(s.jobId);
      return j.state === 'ENRICHING' && j.lastErrorCode === 'AI_QUOTA_WAIT' ? j : null;
    }, 'enrichment deferred');
    expect(waiting.state).toBe('ENRICHING');
    // The transcript is already searchable while enrichment waits.
    expect((await search('owner', 'VCORE sin carga')).hits.some((h: { sessionId: string }) => h.sessionId === s.sessionId)).toBe(true);
    expect(llm.bridgeCalls).toBeGreaterThan(before.bridge);
    expect(llm.openRouterCalls).toBeGreaterThan(before.openRouter);

    // Quotas reset: the delayed step runs again on its own and finishes.
    llm.bridgeMode = 'ok';
    llm.openRouterMode = 'ok';
    await waitState(s.jobId, 'COMPLETED', 20_000);
    expect((await jobState(s.jobId)).lastErrorCode).toBeNull();
    expect(await prisma.audioJobEvent.count({ where: { audioJobId: s.jobId, toState: 'FAILED_PERMANENT' } })).toBe(0);
  });

  it('a classmate’s upload never reaches claude-cli; OpenRouter gets :free models only and data_collection=deny', async () => {
    const s = await seedSession(ids['vrmTopic']!, 'Apuntes de Ana', ['Ana explica la fase del VRM con su propio ejemplo.', 'Mide VCORE con el multímetro.'], ids['ana']!);
    await pipeline.index(s.jobId, 1);
    await waitState(s.jobId, 'COMPLETED');
    // Other lectures' background work (cards) may use the CLI meanwhile; Ana's never does.
    expect(await prisma.aiRun.count({ where: { originUserId: ids['ana'], provider: 'claude-cli' } })).toBe(0);
    const run = await prisma.aiRun.findFirstOrThrow({ where: { originUserId: ids['ana'] } });
    expect(run).toMatchObject({ provider: 'openrouter', origin: 'MEMBER', status: 'SUCCEEDED', modelId: 'fake/strong:free', costUsd: 0 });
    const body = llm.openRouterBodies.at(-1)!;
    expect(body['models']).toEqual(['fake/strong:free', 'fake/backup:free']);
    expect(body['provider']).toEqual({ require_parameters: true, data_collection: 'deny' });
    expect(JSON.stringify(body['messages'])).not.toMatch(/SPEAKER_0|ana@example/);
  });

  it('an answer from a paid model is discarded (free-first), leaving the session partial instead of billed', async () => {
    const s = await seedSession(ids['vrmTopic']!, 'Apuntes de Ana 2', ['La fase del VRM tiene bobina.', 'VCORE sube al encender.'], ids['ana']!);
    llm.openRouterMode = 'paid-model';
    try {
      await pipeline.index(s.jobId, 1);
      await waitState(s.jobId, 'COMPLETED_PARTIAL');
    } finally {
      llm.openRouterMode = 'ok';
    }
    const runs = await prisma.aiRun.findMany({ where: { originUserId: ids['ana'], errorClass: 'POLICY' } });
    expect(runs.length).toBeGreaterThan(0);
  });

  it('diagrams: the owner requests one, claude-cli builds a validated BSG, renderers produce Mermaid/DOT; readers see it, students cannot request', async () => {
    await http.post(`/api/v1/sessions/${ids['vrmSession']}/schematics`).set(auth('ana')).send({ kind: 'POWER_TREE' }).expect(403);
    const bridgeBefore = llm.bridgeCalls;
    const created = (await http.post(`/api/v1/sessions/${ids['vrmSession']}/schematics`).set(auth('owner')).send({ kind: 'POWER_TREE' }).expect(202)).body;
    expect(created.status).toBe('PENDING');
    // Idempotent while pending.
    const again = (await http.post(`/api/v1/sessions/${ids['vrmSession']}/schematics`).set(auth('owner')).send({ kind: 'POWER_TREE' }).expect(202)).body;
    expect([again.id === created.id, again.status === 'READY']).toContain(true);
    const ready = await eventually(async () => {
      const s = (await http.get(`/api/v1/schematics/${created.id}`).set(auth('ana')).expect(200)).body;
      return s.status === 'READY' ? s : null;
    }, 'schematic READY');
    expect(ready.graph.nodes).toHaveLength(3);
    // Node evidence: the quoted VCORE line is grounded and timed, the invented PSU quote is dropped.
    const node = (id: string) => ready.graph.nodes.find((n: { id: string }) => n.id === id);
    expect(node('vcore')).toMatchObject({ evidence: { quote: expect.stringMatching(/vcore/i) }, startMs: expect.any(Number) });
    expect(node('psu12v')).toMatchObject({ evidence: null, startMs: null });
    expect(ready.mermaid).toContain('psu12v ==> vrm_phase');
    expect(ready.dot).toContain('vrm_phase -> vcore');
    expect(llm.bridgeCalls).toBeGreaterThan(bridgeBefore);
    const run = await prisma.aiRun.findFirstOrThrow({ where: { task: 'SCHEMATIC' }, orderBy: { createdAt: 'desc' } });
    expect(run).toMatchObject({ provider: 'claude-cli', origin: 'OWNER', promptId: 'schematic-extraction', status: 'SUCCEEDED' });
    // Readers of the session list it; Luis (no grant on Placas) cannot see it.
    expect((await http.get(`/api/v1/sessions/${ids['vrmSession']}/schematics`).set(auth('ana')).expect(200)).body.items[0].id).toBe(created.id);
    await http.get(`/api/v1/schematics/${created.id}`).set(auth('luis')).expect(404);
  });

  it('study visuals: AI suggestions, then grounded key components with class times; concept map from relations', async () => {
    const session = ids['vrmSession'];
    await http.post(`/api/v1/sessions/${session}/visual-suggestions`).set(auth('ana')).expect(403);
    expect((await http.get(`/api/v1/sessions/${session}/visual-suggestions`).set(auth('ana')).expect(200)).body).toEqual({ run: null });
    await http.post(`/api/v1/sessions/${session}/visual-suggestions`).set(auth('owner')).expect(202);
    const run = await eventually(async () => {
      const r = (await http.get(`/api/v1/sessions/${session}/visual-suggestions`).set(auth('ana')).expect(200)).body.run;
      return r?.status === 'READY' ? r : null;
    }, 'suggestions READY');
    expect(run.items.map((i: { kind: string }) => i.kind)).toEqual(['POWER_TREE', 'KEY_COMPONENTS']);

    const pick = run.items[1];
    const created = (await http.post(`/api/v1/sessions/${session}/schematics`).set(auth('owner')).send({ kind: pick.kind, focus: pick.focus }).expect(202)).body;
    expect(created).toMatchObject({ kind: 'KEY_COMPONENTS', focus: 'la fase del VRM' });
    const ready = await eventually(async () => {
      const s = (await http.get(`/api/v1/schematics/${created.id}`).set(auth('ana')).expect(200)).body;
      return s.status === 'READY' || s.status === 'FAILED' ? s : null;
    }, 'components READY');
    expect(ready.status).toBe('READY');
    expect(ready.graph).toBeNull();
    expect(ready.mindMap).toBeNull();
    expect(ready.components.schema).toBe('components.v1');
    // The invented one is dropped; the grounded one carries its class time.
    expect(ready.components.components.map((c: { name: string }) => c.name)).toEqual(['MOSFET de la fase']);
    expect(typeof ready.components.components[0].startMs).toBe('number');

    const map = (await http.get(`/api/v1/sessions/${session}/concept-map`).set(auth('ana')).expect(200)).body;
    const names = new Map(map.nodes.map((n: { id: string; name: string }) => [n.id, n.name]));
    expect([...names.values()]).toEqual(expect.arrayContaining(['VRM phase', 'VCORE']));
    expect(map.nodes.every((n: { verified: boolean }) => n.verified)).toBe(true);
    expect(map.edges.map((e: { from: string; to: string; type: string }) => [names.get(e.from), names.get(e.to), e.type])).toContainEqual(['VRM phase', 'VCORE', 'POWERS']);
    await http.get(`/api/v1/sessions/${session}/concept-map`).set(auth('luis')).expect(404);
  });

  it('flashcards: built after enrichment from grounded quotes; the FSRS queue respects grants; reviews are idempotent', async () => {
    const cards = await eventually(async () => {
      const rows = await prisma.studyCard.findMany({ where: { sessionId: ids['vrmSession'] } });
      return rows.some((c) => c.origin === 'AI') ? rows : null;
    }, 'cards of the VRM lecture');
    expect(cards.filter((c) => c.origin === 'DETERMINISTIC').map((c) => c.type)).toEqual(expect.arrayContaining(['DEFINITION', 'CLOZE']));
    const ai = cards.filter((c) => c.origin === 'AI');
    expect(ai).toHaveLength(1); // the invented card failed grounding
    expect(ai[0]).toMatchObject({ type: 'QA', front: '¿Qué componentes forman la fase del VRM según la clase?' });
    expect(ai[0]!.quote).toBeTruthy();

    const queue = (await http.get('/api/v1/study/queue').set(auth('ana')).expect(200)).body;
    expect(queue.items.length).toBeGreaterThan(0);
    expect(queue.items.every((c: { source: { sessionId: string } }) => c.source.sessionId !== ids['ampSession'])).toBe(true);
    expect(queue.items[0].state).toBeNull();
    await eventually(async () => (await prisma.studyCard.count({ where: { sessionId: ids['ampSession'] } })) > 0, 'cards of the amplifier lecture');
    // Luis has a READ grant: reading lectures does not include studying them (study:use).
    expect((await http.get('/api/v1/study/queue').set(auth('luis')).expect(200)).body.items).toEqual([]);
    const ampCard = await prisma.studyCard.findFirstOrThrow({ where: { sessionId: ids['ampSession'] } });

    const card = queue.items[0];
    const review = { id: uuidv7(), cardId: card.id, rating: 3, reviewedAt: new Date().toISOString(), durationMs: 4000 };
    const foreign = { id: uuidv7(), cardId: ampCard.id, rating: 3, reviewedAt: new Date().toISOString(), durationMs: null };
    const first = (await http.post('/api/v1/study/reviews').set(auth('ana')).send({ device: 'web', reviews: [review, foreign] }).expect(200)).body;
    expect(first.accepted).toBe(1);
    expect(first.rejected).toEqual([foreign.id]); // Ana has no grant on Audio
    expect(first.states[0]).toMatchObject({ cardId: card.id, state: { state: 'LEARNING', reps: 1 } });
    const again = (await http.post('/api/v1/study/reviews').set(auth('ana')).send({ device: 'android', reviews: [review] }).expect(200)).body;
    expect(again).toMatchObject({ accepted: 0, duplicates: 1 });
    const after = (await http.get('/api/v1/study/queue').set(auth('ana')).expect(200)).body;
    expect(after.reviewedToday).toBe(1);
    expect(after.items.some((c: { id: string }) => c.id === card.id)).toBe(false); // due in 10 min
  });

  it('Q&A: grounded answer citing lecture moments; not covered without an AI call; excerpts only without quota', async () => {
    const r = (await http.post('/api/v1/qa/ask').set(auth('ana')).send({ question: '¿qué tiene la fase del VRM?' }).expect(200)).body;
    expect(r.mode).toBe('ANSWER');
    expect(r.answer).toContain('[1]');
    expect(r.citations[0]).toMatchObject({ n: 1, sessionId: ids['vrmSession'] });
    expect(r.short).not.toContain('[');
    const qaRun = await prisma.aiRun.findFirstOrThrow({ where: { task: 'QA', originUserId: ids['ana'] }, orderBy: { createdAt: 'desc' } });
    expect(qaRun).toMatchObject({ provider: 'openrouter', origin: 'MEMBER', promptId: 'grounded-answer' });

    const calls = llm.openRouterCalls;
    const none = (await http.post('/api/v1/qa/ask').set(auth('ana')).send({ question: 'zzqx wwkj yyfb' }).expect(200)).body;
    expect(none).toMatchObject({ mode: 'NOT_COVERED', answer: null });
    expect(llm.openRouterCalls).toBe(calls);

    llm.openRouterMode = 'quota';
    llm.resetAt = new Date(Date.now() + 1_500);
    try {
      const degraded = (await http.post('/api/v1/qa/ask').set(auth('ana')).send({ question: '¿qué tiene la fase del VRM?' }).expect(200)).body;
      expect(degraded.mode).toBe('EXCERPTS_ONLY');
      expect(degraded.excerpts.length).toBeGreaterThan(0);
      expect(degraded.degradedReason).toBeTruthy();
    } finally {
      llm.openRouterMode = 'ok';
      await new Promise((r) => setTimeout(r, 1_600));
    }
  });

  it('voice: Avra live STT → grounded answer (OpenRouter only) → Piper TTS; STT down → 503 for the device fallback', async () => {
    const clip = Buffer.alloc(4_000, 1);
    const res = await http.post('/api/v1/voice/ask').set(auth('owner')).set('content-type', 'audio/webm').send(clip).expect(200);
    expect(res.body).toMatchObject({ transcript: '¿Qué tiene la fase del VRM?', mode: 'ANSWER' });
    expect(live.received.at(-1)).toMatchObject({ contentType: 'audio/webm', bytes: 4_000, language: 'es' });
    expect(res.body.audioUrl).toMatch(/^\/api\/v1\/voice\/audio\/[0-9a-f]{64}$/);
    const wav = await http.get(res.body.audioUrl).set(auth('owner')).expect(200);
    expect(wav.headers['content-type']).toContain('audio/wav');
    const voiceRun = await prisma.aiRun.findFirstOrThrow({ where: { task: 'VOICE_ANSWER' }, orderBy: { createdAt: 'desc' } });
    expect(voiceRun.provider).toBe('openrouter'); // even for the owner: no CLI for voice

    await http.post('/api/v1/voice/ask').set(auth('owner')).set('content-type', 'text/plain').send('hola').expect(415);
    live.down = true;
    try {
      const down = await http.post('/api/v1/voice/ask').set(auth('owner')).set('content-type', 'audio/ogg').send(clip).expect(503);
      expect(down.body.code).toBe('LIVE_ENGINE_UNAVAILABLE');
    } finally {
      live.down = false;
    }
    const spoken = (await http.post('/api/v1/voice/speak').set(auth('ana')).send({ text: 'El VCORE ronda 1,2 V.' }).expect(200)).body;
    expect(spoken.audioUrl).toMatch(/voice\/audio/);
  });

  it('photos: EXIF stripped; detailed for the owner → claude-cli; students → OpenRouter :free vision; scope and quota respected', async () => {
    // A real JPEG with an EXIF segment (GPS) inserted after APP0.
    const base = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAE0AAQEAAAAAAAAAAAAAAAAAAAAGAQEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCABAAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLASbfwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH/2Q==', 'base64');
    const app0End = 4 + base.readUInt16BE(4);
    const exifBody = Buffer.from('Exif\0\0GPSLatitude=10.5', 'latin1');
    const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exifBody.length + 2]), exifBody]);
    const photo = Buffer.concat([base.subarray(0, app0End), exif, base.subarray(app0End)]);
    const analyze = (who: string, fields: Record<string, string> = {}, file: Buffer = photo) => {
      let r = http.post('/api/v1/photos/analyze').set(auth(who)).attach('photo', file, { filename: 'p.jpg', contentType: 'image/jpeg' });
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r;
    };

    const detailed = await analyze('owner', { depth: 'detailed', note: '¿Qué MOSFET es?', topicId: ids['vrmTopic']! }).expect(200);
    expect(detailed.body).toMatchObject({ provider: 'claude-cli', analysis: { title: 'Fase de VRM con MOSFET', components: [{ designator: 'PQ12' }] } });
    const sent = Buffer.from(llm.bridgeImages.at(-1)![0]!.data, 'base64');
    expect(sent.toString('latin1')).not.toContain('GPS');
    expect(sent.subarray(sent.indexOf(Buffer.from([0xff, 0xda])))).toEqual(base.subarray(base.indexOf(Buffer.from([0xff, 0xda]))));

    const bridgeBefore = llm.bridgeCalls;
    const student = await analyze('ana', { depth: 'detailed' }).expect(200);
    expect(student.body.provider).toBe('openrouter');
    expect(llm.bridgeCalls).toBe(bridgeBefore); // a classmate's photo never reaches the owner's CLI
    const body = llm.openRouterBodies.at(-1)! as { models: string[]; messages: { content: unknown }[] };
    expect(body.models).toEqual(['fake/eye:free']);
    expect(JSON.stringify(body.messages)).toContain('data:image/jpeg;base64,');
    expect((await analyze('owner', { depth: 'quick' }).expect(200)).body.provider).toBe('openrouter');

    expect(JSON.parse((await analyze('ana', { topicId: ids['audioTopic']! }).expect(404)).text)).toMatchObject({ code: 'TOPIC_NOT_FOUND' });
    await analyze('luis').expect(403); // READ grant only: no study:use
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    expect(JSON.parse((await analyze('ana', {}, png).expect(422)).text)).toMatchObject({ code: 'UNSUPPORTED_PHOTO' });
    await analyze('ana', {}, Buffer.concat([photo, Buffer.alloc(5 * 1024 * 1024)])).expect(413);

    llm.openRouterMode = 'quota';
    try {
      const busy = await analyze('ana').expect(503);
      expect(JSON.parse(busy.text)).toMatchObject({ code: 'AI_UNAVAILABLE' });
      expect(Number(busy.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      llm.openRouterMode = 'ok';
    }
    expect(await prisma.aiRun.count({ where: { task: { in: ['VISION', 'VISION_QUICK'] } } })).toBeGreaterThanOrEqual(3);
  });

  it('admin usage view: provider state, daily ledger and latest calls (metadata only)', async () => {
    await http.get('/api/v1/admin/ai/usage').set(auth('ana')).expect(403);
    const usage = (await http.get('/api/v1/admin/ai/usage').set(auth('owner')).expect(200)).body;
    expect(usage.providers.map((p: { provider: string }) => p.provider).sort()).toEqual(['claude-cli', 'openrouter']);
    const openrouter = usage.providers.find((p: { provider: string }) => p.provider === 'openrouter');
    expect(openrouter).toMatchObject({ dailyLimit: 50, interactiveReserve: 15 });
    expect(openrouter.today).toBeGreaterThan(0);
    expect(usage.daily.some((d: { provider: string; requests: number }) => d.provider === 'claude-cli' && d.requests > 0)).toBe(true);
    expect(usage.recent.map((r: { promptId: string }) => r.promptId)).toEqual(expect.arrayContaining(['concept-extraction', 'schematic-extraction']));
    expect(JSON.stringify(usage)).not.toMatch(/fase del VRM|IRF3205/); // no lecture text
  });
});
