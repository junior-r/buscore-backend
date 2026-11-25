import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/config/load-config';
import { PASSWORD_HASHER, type PasswordHasher } from '../src/contexts/identity/application/ports/password-hasher.port';
import { ManageCategories } from '../src/contexts/catalog/application/use-cases/manage-categories.use-case';
import { ManageTopics } from '../src/contexts/catalog/application/use-cases/manage-topics.use-case';
import { AcceptInvite } from '../src/contexts/identity/application/use-cases/accept-invite.use-case';
import { GrantAccess } from '../src/contexts/identity/application/use-cases/grant-access.use-case';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { CreateInvite } from '../src/contexts/identity/application/use-cases/create-invite.use-case';
import { USER_REPOSITORY, type UserRepository } from '../src/contexts/identity/application/ports/user.repository';
import { MediaWorkerClient } from '../src/contexts/ingestion/infrastructure/media-worker.client';
import { PrismaService } from '../src/shared-kernel/infrastructure/prisma/prisma.service';
import { uuidv7 } from '../src/shared-kernel/infrastructure/uuid-v7';

/**
 * DEVELOPMENT ONLY. Makes the local database ready for front-end QA, idempotently:
 * - an OWNER and a STUDENT with known passwords;
 * - a demo category + topic, with the student granted STUDY on it (uploads go to that topic);
 * - passwords are random on first run and kept in DEV_CREDENTIALS_FILE (git-ignored, 0600);
 * - on later runs, existing accounts get those passwords again (so QA never gets locked out).
 * Refuses to run unless NODE_ENV=development and the database host is local.
 */

interface DevCredentials {
  owner: { email: string; password: string };
  student: { email: string; password: string };
  demo?: { categoryId: string; topicId: string; sessionId: string };
}

async function main(): Promise<void> {
  // CLI process: no queue workers, outbox relay or repeatable jobs here.
  const { config } = loadConfig({ ...process.env, WORKERS_ENABLED: 'false' });
  const dbHost = config.secrets.databaseUrl ? new URL(config.secrets.databaseUrl).hostname : '';
  if (config.env.NODE_ENV !== 'development' || !['127.0.0.1', 'localhost'].includes(dbHost)) {
    throw new Error('dev-seed runs only with NODE_ENV=development against a local database');
  }
  const file = process.env['DEV_CREDENTIALS_FILE'];
  if (!file) throw new Error('Set DEV_CREDENTIALS_FILE');

  const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), { logger: ['error'] });
  try {
    const prisma = app.get(PrismaService).client;
    const users = app.get<UserRepository>(USER_REPOSITORY);
    const hasher = app.get<PasswordHasher>(PASSWORD_HASHER);

    const existingOwner = await prisma.user.findFirst({ where: { roles: { some: { role: { key: 'OWNER' } } } } });
    const creds = loadOrCreate(file, existingOwner?.email ?? 'owner@buscore.dev');
    creds.owner.email = existingOwner?.email ?? creds.owner.email;

    if (!existingOwner) {
      await app.get(BootstrapOwner).execute({ email: creds.owner.email, displayName: 'Dev Owner', password: creds.owner.password });
    }
    const ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: creds.owner.email } })).id;

    const owner = await users.findActivePrincipal(ownerId);
    if (!owner) throw new Error('Owner account is not ACTIVE');

    // Demo catalog: "Demo QA" → topic "Clases de prueba".
    let category = await prisma.category.findFirst({ where: { parentId: null, slug: 'demo-qa' }, select: { id: true } });
    category ??= await app.get(ManageCategories).create(owner, { name: 'Demo QA', description: 'Categoría de prueba para QA local' });
    let topic = await prisma.topic.findFirst({ where: { categoryId: category.id, slug: 'clases-de-prueba' }, select: { id: true } });
    topic ??= await app.get(ManageTopics).create(owner, category.id, { name: 'Clases de prueba' });

    if (!(await users.emailExists(creds.student.email))) {
      const invite = await app.get(CreateInvite).execute(owner, { email: creds.student.email, roleKey: 'STUDENT', grants: [] });
      await app.get(AcceptInvite).execute({ token: invite.token, displayName: 'Dev Student', password: creds.student.password });
    }
    const studentId = (await prisma.user.findUniqueOrThrow({ where: { email: creds.student.email } })).id;
    await app.get(GrantAccess).execute(owner, {
      userId: studentId,
      grants: [{ scopeType: 'CATEGORY', categoryId: category.id, level: 'STUDY', expiresAt: null }],
    });

    // Known passwords again on every run; accounts stay ACTIVE.
    for (const account of [creds.owner, creds.student]) {
      await prisma.user.update({
        where: { email: account.email },
        data: { passwordHash: await hasher.hash(account.password), status: 'ACTIVE' },
      });
    }
    const demoSessionId = await ensureDemoSession(prisma, ownerId, topic.id, config);
    writeFileSync(file, `${JSON.stringify({ ...creds, demo: { categoryId: category.id, topicId: topic.id, sessionId: demoSessionId } }, null, 2)}\n`, { mode: 0o600 });
    console.log(`dev accounts ready: ${creds.owner.email} (OWNER), ${creds.student.email} (STUDENT). Passwords: ${file}`);
    console.log(`demo topic for uploads: ${topic.id}`);
  } finally {
    await app.close();
  }
}

/** Spanish lecture text for QA of the transcript view and search (60 s, 12 segments). */
const DEMO_SEGMENTS = [
  'Buenas, hoy seguimos con el regulador de voltaje de la CPU, el famoso VRM.',
  'Cada fase tiene dos MOSFET: el del lado alto y el del lado bajo.',
  'El controlador PWM decide cuánto tiempo conduce cada MOSFET.',
  'Cuando el lado alto conmuta, la corriente carga la bobina de salida.',
  'Ojo con el tiempo muerto: ahí conduce el díodo de cuerpo del lado bajo.',
  'Si medimos en el nodo de conmutación vamos a ver una onda cuadrada.',
  'En la salida, después de la bobina y los capacitores, tenemos el VCORE.',
  'En esta placa el VCORE ronda 1.2 voltios en reposo.',
  'Un MOSFET en corto del lado alto pone doce voltios directo en la CPU.',
  'Por eso siempre medimos resistencia a tierra antes de energizar.',
  'Si la línea de doce voltios da menos de diez ohmios, sospechen del MOSFET.',
  'La próxima clase vemos la secuencia de encendido y la señal PWRGOOD.',
];

/**
 * DEV ONLY: one processed class session (audio prepared by the real media-worker + transcript),
 * so the web transcript view, player and search can be tested without uploading. Idempotent.
 */
async function ensureDemoSession(prisma: PrismaService['client'], ownerId: string, topicId: string, config: ReturnType<typeof loadConfig>['config']): Promise<string> {
  const title = 'Demo: fases del VRM y MOSFETs';
  const existing = await prisma.classSession.findFirst({ where: { topicId, title }, select: { id: true } });
  if (existing) return existing.id;

  const uploadDir = process.env['DEV_UPLOAD_DIR'];
  if (!uploadDir) throw new Error('Set DEV_UPLOAD_DIR (scripts/dev/up.sh does)');
  const jobId = uuidv7();
  // 60 s tone with a slow wobble, so the waveform has shape.
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*(180+60*sin(t/4))*t)*(0.55+0.45*sin(t*1.3))':s=44100:d=60", '-f', 'mp3', join(uploadDir, jobId)]);
  const media = await new MediaWorkerClient(config.env.MEDIA_WORKER_URL, config.secrets.internalToken).prepare({ uploadId: jobId, audioJobId: jobId });

  const sessionId = uuidv7();
  const assetId = uuidv7();
  const transcriptId = uuidv7();
  await prisma.$transaction(async (tx) => {
    await tx.classSession.create({ data: { id: sessionId, topicId, ownerId, title, status: 'PROCESSING', durationSec: media.durationSec, heldOn: new Date('2026-11-20') } });
    await tx.audioAsset.create({
      data: {
        id: assetId,
        sessionId,
        ownerId,
        originalPath: jobId,
        mimeType: 'audio/mpeg',
        originalFilename: 'demo-vrm.mp3',
        sizeBytes: BigInt(media.transcription.sizeBytes),
        sha256: media.sha256,
        durationSec: media.durationSec,
        transcriptionPath: media.transcription.path,
        transcriptionSize: BigInt(media.transcription.sizeBytes),
        playbackPath: media.playback.path,
        peaksPath: media.peaks.path,
        source: 'WEB_UPLOAD',
      },
    });
    await tx.audioJob.create({
      data: {
        id: jobId,
        assetId,
        ownerId,
        clientUploadId: randomUUID(),
        state: 'TRANSCRIPT_RECEIVED',
        stateReason: 'Demo data (dev seed)',
        events: { create: [{ id: uuidv7(), fromState: null, toState: 'TRANSCRIPT_RECEIVED', reason: 'Demo data (dev seed)' }] },
      },
    });
    await tx.transcript.create({
      data: {
        id: transcriptId,
        audioJobId: jobId,
        sessionId,
        attempt: 0,
        provider: 'demo',
        remoteJobId: 'demo',
        language: 'es',
        model: 'demo',
        durationSec: 60,
        text: DEMO_SEGMENTS.join(' '),
        segments: { create: DEMO_SEGMENTS.map((text, idx) => ({ idx, startMs: idx * 5000, endMs: idx * 5000 + 4800, speaker: 'Profesor', text })) },
      },
    });
    await tx.classSession.update({ where: { id: sessionId }, data: { currentTranscriptId: transcriptId } });
  });
  console.log(`demo session ready: ${sessionId}`);
  return sessionId;
}

function loadOrCreate(file: string, ownerEmail: string): DevCredentials {
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as DevCredentials;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const password = () => randomBytes(12).toString('base64url');
  return {
    owner: { email: ownerEmail, password: password() },
    student: { email: 'student@buscore.dev', password: password() },
  };
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
